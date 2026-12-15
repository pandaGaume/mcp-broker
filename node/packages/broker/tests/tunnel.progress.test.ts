import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "net";
import { WebSocket } from "ws";
import { WsTunnelBuilder } from "../src/index";
import type { WsTunnel } from "../src/ws/ws.tunnel";
import { openSession } from "./streamable.helper";

/**
 * `notifications/progress` through the tunnel.
 *
 * Clients choose their progress tokens, and two clients of one slot commonly
 * choose the same. These cases pin that progress reaches the client whose
 * request it belongs to, with the token that client chose, and nobody else.
 */

interface IFrame {
    jsonrpc: "2.0";
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown> & { _meta?: Record<string, unknown> };
    result?: Record<string, unknown>;
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let tunnel: WsTunnel | null = null;
const sockets: WebSocket[] = [];
const streams: AbortController[] = [];

async function start(): Promise<string> {
    tunnel = new WsTunnelBuilder().withPort(0).withHost("127.0.0.1").build();
    await tunnel.start();
    const server = (tunnel as unknown as { _httpServer: { address(): AddressInfo } })._httpServer;
    return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function open(url: string): Promise<{ ws: WebSocket; frames: IFrame[]; send: (frame: unknown) => void }> {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const frames: IFrame[] = [];
    ws.on("message", (raw: Buffer) => {
        const parsed = JSON.parse(raw.toString()) as IFrame | IFrame[];
        frames.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    });
    await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
    });
    return { ws, frames, send: (frame) => ws.send(JSON.stringify(frame)) };
}

async function until(predicate: () => boolean): Promise<void> {
    for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await delay(10);
    }
    throw new Error("condition not met within 1s");
}

const call = (id: string | number, tag: string, progressToken?: unknown) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "slow", arguments: { tag }, ...(progressToken !== undefined ? { _meta: { progressToken } } : {}) },
});
const progress = (progressToken: unknown, message: string) => ({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: 1, message } });
const progressIn = (frames: IFrame[]) => frames.filter((f) => f.method === "notifications/progress").map((f) => f.params);

/** The call the provider received with this tag: its id and its token. */
async function received(frames: IFrame[], tag: string): Promise<{ id: string | number; token: unknown }> {
    const find = () => frames.find((f) => f.method === "tools/call" && (f.params?.arguments as { tag?: string })?.tag === tag);
    await until(() => find() !== undefined);
    const frame = find()!;
    return { id: frame.id!, token: frame.params?._meta?.progressToken };
}

afterEach(async () => {
    for (const s of streams.splice(0)) s.abort();
    for (const s of sockets.splice(0)) s.terminate();
    await tunnel?.stop();
    tunnel = null;
});

describe("progress on a slot several clients share", () => {
    it("reaches only the client that asked, with its own token, when both chose the same", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const a = await open(`ws://${host}/plant`);
        const b = await open(`ws://${host}/plant`);

        a.send(call(1, "a", 1));
        b.send(call(1, "b", 1));
        const atA = await received(provider.frames, "a");
        const atB = await received(provider.frames, "b");
        expect(atA.token).not.toEqual(atB.token);

        provider.send(progress(atA.token, "for a"));
        provider.send(progress(atB.token, "for b"));
        await until(() => progressIn(a.frames).length > 0 && progressIn(b.frames).length > 0);
        await delay(50);
        expect(progressIn(a.frames)).toEqual([{ progressToken: 1, progress: 1, message: "for a" }]);
        expect(progressIn(b.frames)).toEqual([{ progressToken: 1, progress: 1, message: "for b" }]);
    });

    it("reaches only the Streamable HTTP session that asked", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const listen = async () => {
            // The session is opened before any answer comes: the provider here answers `initialize` by hand.
            const answered = openSession(`http://${host}`, "plant");
            const pending = () => provider.frames.filter((f) => f.method === "initialize");
            const seen = pending().length;
            await until(() => pending().length > seen);
            provider.send({ jsonrpc: "2.0", id: pending()[seen].id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "p", version: "0" } } });
            const { sessionId } = await answered;
            const abort = new AbortController();
            streams.push(abort);
            const response = await fetch(`http://${host}/plant/mcp`, { headers: { accept: "text/event-stream", "mcp-session-id": sessionId! }, signal: abort.signal });
            const frames: IFrame[] = [];
            const read = async (body: ReadableStream<Uint8Array>) => {
                const decoder = new TextDecoder();
                let text = "";
                try {
                    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
                        text += decoder.decode(chunk, { stream: true });
                        const lines = text.split("\n");
                        text = lines.pop()!;
                        for (const line of lines) if (line.startsWith("data: {")) frames.push(JSON.parse(line.slice(6)) as IFrame);
                    }
                } catch {
                    /* aborted at the end of the test */
                }
            };
            void read(response.body!);
            const post = (frame: unknown) =>
                void fetch(`http://${host}/plant/mcp`, {
                    method: "POST",
                    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-session-id": sessionId! },
                    body: JSON.stringify(frame),
                    signal: abort.signal,
                })
                    .then((r) => read(r.body!))
                    .catch(() => undefined);
            return { frames, post };
        };
        const a = await listen();
        const b = await listen();

        a.post(call("x", "a", "tok"));
        b.post(call("x", "b", "tok"));
        const atA = await received(provider.frames, "a");
        await received(provider.frames, "b");
        provider.send(progress(atA.token, "for a"));
        await until(() => progressIn(a.frames).length > 0);
        await delay(50);
        expect(progressIn(a.frames)).toEqual([{ progressToken: "tok", progress: 1, message: "for a" }]);
        expect(progressIn(b.frames)).toEqual([]);
    });

    it("reaches an in-process client with its own token", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const other = await open(`ws://${host}/plant`);
        const client = tunnel!.openInternalClient("plant");
        const frames: IFrame[] = [];
        client.onMessage = (data) => frames.push(JSON.parse(data) as IFrame);

        client.send(JSON.stringify(call(1, "in-process", 5)));
        provider.send(progress((await received(provider.frames, "in-process")).token, "here"));
        await until(() => progressIn(frames).length > 0);
        await delay(50);
        expect(progressIn(frames)).toEqual([{ progressToken: 5, progress: 1, message: "here" }]);
        expect(progressIn(other.frames)).toEqual([]);
        client.close();
    });

    it("is dropped once the request is answered or cancelled, or when the token names no request", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const a = await open(`ws://${host}/plant`);

        a.send(call(1, "answered", 1));
        const answered = await received(provider.frames, "answered");
        provider.send({ jsonrpc: "2.0", id: answered.id, result: { content: [] } });
        provider.send(progress(answered.token, "late"));

        a.send(call(2, "cancelled", 2));
        const cancelled = await received(provider.frames, "cancelled");
        a.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } });
        await until(() => provider.frames.some((f) => f.method === "notifications/cancelled"));
        provider.send(progress(cancelled.token, "late"));

        // The token of a broker that ran before this one, for a request number this one uses too.
        a.send(call(3, "current", 3));
        const current = await received(provider.frames, "current");
        provider.send(progress(String(current.token).replace(/[0-9a-f-]{36}/, "00000000-0000-0000-0000-000000000000"), "from before"));

        await until(() => a.frames.some((f) => f.id === 1));
        await delay(100);
        expect(progressIn(a.frames)).toEqual([]);
    });

    it("goes on after the answer when the answer is a task", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const a = await open(`ws://${host}/plant`);
        const b = await open(`ws://${host}/plant`);

        a.send(call(1, "task", "t"));
        const task = await received(provider.frames, "task");
        provider.send({ jsonrpc: "2.0", id: task.id, result: { task: { taskId: "42", status: "working" } } });
        await until(() => a.frames.some((f) => f.id === 1));
        provider.send(progress(task.token, "working"));
        await until(() => progressIn(a.frames).length > 0);
        await delay(50);
        expect(progressIn(a.frames)).toEqual([{ progressToken: "t", progress: 1, message: "working" }]);
        expect(progressIn(b.frames)).toEqual([]);
    });

    it("leaves a token it did not give, and every other notification, broadcast as before", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const a = await open(`ws://${host}/plant`);
        const b = await open(`ws://${host}/plant`);

        provider.send(progress("made-up", "to all"));
        provider.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        for (const client of [a, b]) {
            await until(() => client.frames.some((f) => f.method === "notifications/tools/list_changed"));
            expect(progressIn(client.frames)).toEqual([{ progressToken: "made-up", progress: 1, message: "to all" }]);
        }
    });

    it("adds no token to a request that carried none", async () => {
        const host = await start();
        const provider = await open(`ws://${host}/provider/plant`);
        const a = await open(`ws://${host}/plant`);
        a.send(call(1, "plain"));
        expect((await received(provider.frames, "plain")).token).toBeUndefined();
    });
});
