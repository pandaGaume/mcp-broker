import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { WsTunnelBuilder } from "../src/index";
import { MAX_FRAME_DEPTH, nestsTooDeep } from "../src/ws/frame.depth";
import type { WsTunnel } from "../src/ws/ws.tunnel";
import { openSession, sessionPost } from "./streamable.helper";

/** Frames too deep to be written again, and slots nobody uses any more. */

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const nest = (levels: number): string => "[".repeat(levels) + "]".repeat(levels);
const deepCall = (id: number): string => `{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":{"arguments":${nest(20000)}}}`;

let tunnel: WsTunnel | undefined;
let http: string;
let ws: string;
const sockets: WebSocket[] = [];
const uncaught: unknown[] = [];
const note = (error: unknown): void => void uncaught.push(error);

async function start(configure: (b: WsTunnelBuilder) => void = () => {}): Promise<void> {
    const builder = new WsTunnelBuilder().withPort(0).withHost("127.0.0.1");
    configure(builder);
    tunnel = builder.build();
    await tunnel.start();
    const { port } = (tunnel as unknown as { _httpServer: { address(): AddressInfo } })._httpServer.address();
    http = `http://127.0.0.1:${port}`;
    ws = `ws://127.0.0.1:${port}`;
}

/** `setup` runs before the socket opens: the broker may speak first. */
async function open(path: string, setup?: (socket: WebSocket) => void): Promise<WebSocket> {
    const socket = new WebSocket(ws + path);
    setup?.(socket);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
    });
    return socket;
}

/** A provider answering each request, with `answer` as the result text. */
async function provide(slot: string, answer: (method: string) => string = () => "{}"): Promise<{ socket: WebSocket; seen: Array<{ method: string; params?: unknown }> }> {
    const seen: Array<{ method: string; params?: unknown }> = [];
    const socket = await open(`/provider/${slot}`, (opening) =>
        opening.on("message", (data) => {
            const frame = JSON.parse(data.toString());
            seen.push(frame);
            if (frame.id !== undefined) opening.send(`{"jsonrpc":"2.0","id":${JSON.stringify(frame.id)},"result":${answer(frame.method)}}`);
        })
    );
    return { socket, seen };
}

const state = (slot: string) => (tunnel as unknown as { _providers: Map<string, { pending: Map<unknown, unknown> }> })._providers.get(slot);

beforeEach(() => {
    process.on("uncaughtException", note);
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    await tunnel?.stop();
    tunnel = undefined;
    process.off("uncaughtException", note);
    vi.restoreAllMocks();
    expect(uncaught.splice(0)).toEqual([]);
});

describe("frames nested too deep", () => {
    it("counts levels, not brackets inside strings", () => {
        expect(nestsTooDeep(nest(MAX_FRAME_DEPTH))).toBe(false);
        expect(nestsTooDeep(nest(MAX_FRAME_DEPTH + 1))).toBe(true);
        expect(nestsTooDeep(JSON.stringify({ text: `\\"${"[".repeat(2000)}` }))).toBe(false);
        expect(nestsTooDeep(`["\\\\",${nest(MAX_FRAME_DEPTH)}]`)).toBe(true);
    });

    it("are refused on Streamable HTTP, and leave nothing to answer later", async () => {
        await start((b) => b.withProviderRequestTimeout(200));
        const { seen } = await provide("page");
        const { sessionId } = await openSession(http, "page");
        const answer = await sessionPost(http, "page", sessionId!, deepCall(7));
        expect(answer.status).toBe(200);
        expect(await answer.json()).toMatchObject({ id: 7, error: { code: -32600 } });
        expect(state("page")!.pending.size).toBe(0);
        expect(seen.map((f) => f.method)).not.toContain("tools/call");
        await fetch(`${http}/page/mcp`, { method: "DELETE", headers: { "mcp-session-id": sessionId! } });
        await delay(600);
        expect((await openSession(http, "page")).response.status).toBe(200);
    });

    it("are refused on WebSocket, with the id of the request", async () => {
        await start();
        await provide("page");
        const client = await open("/page");
        const answer = new Promise<string>((resolve) => client.once("message", (data) => resolve(data.toString())));
        client.send(deepCall(3));
        expect(JSON.parse(await answer)).toMatchObject({ id: 3, error: { code: -32600 } });
    });

    it("give the caller an error when a provider answers one", async () => {
        await start();
        await provide("page", (method) => (method === "tools/list" ? nest(20000) : "{}"));
        const { sessionId } = await openSession(http, "page");
        const answer = await sessionPost(http, "page", sessionId!, '{"jsonrpc":"2.0","id":4,"method":"tools/list"}');
        expect(await answer.json()).toMatchObject({ id: 4, error: { code: -32603 } });
        expect(state("page")!.pending.size).toBe(0);
    });

    it("are dropped on the multiplexed path without closing it", async () => {
        await start();
        const socket = await open("/providers");
        socket.send('{"provider":"many","payload":{"jsonrpc":"2.0","method":"notifications/register"}}');
        socket.on("message", (data) => {
            const { payload } = JSON.parse(data.toString());
            if (payload.id === undefined) return;
            const result = payload.method === "tools/list" ? nest(20000) : "{}";
            socket.send(`{"provider":"many","payload":{"jsonrpc":"2.0","id":${JSON.stringify(payload.id)},"result":${result}}}`);
        });
        await vi.waitFor(() => expect(tunnel!.providerNames).toContain("many"));
        const { sessionId } = await openSession(http, "many");
        const answer = await sessionPost(http, "many", sessionId!, '{"jsonrpc":"2.0","id":5,"method":"tools/list"}');
        expect(await answer.json()).toMatchObject({ id: 5, error: { code: -32603 } });
        expect(socket.readyState).toBe(WebSocket.OPEN);
    });
});

describe("slots nobody uses", () => {
    it("are forgotten after the retention, whoever named them", async () => {
        await start((b) => b.withSlotRetention(100));
        const { socket } = await provide("gone");
        (await open("/only-a-client")).close();
        socket.close();
        await vi.waitFor(() => expect([state("gone"), state("only-a-client")]).toEqual([undefined, undefined]), 3000);
        await provide("gone");
        expect((await openSession(http, "gone")).response.status).toBe(200);
    });

    it("stay while a provider, a session or a client uses them", async () => {
        await start((b) => b.withSlotRetention(100));
        await provide("provider");
        const { sessionId } = await openSession(http, "session");
        await open("/client");
        await delay(500);
        for (const slot of ["provider", "session", "client"]) expect(state(slot)).toBeDefined();
        await fetch(`${http}/session/mcp`, { method: "DELETE", headers: { "mcp-session-id": sessionId! } });
        await vi.waitFor(() => expect(state("session")).toBeUndefined(), 3000);
    });

    it("are kept with a retention of 0", async () => {
        await start((b) => b.withSlotRetention(0));
        (await provide("kept")).socket.close();
        await delay(300);
        expect(state("kept")).toBeDefined();
    });

    it("do not greet a new provider in the name of a client that has left", async () => {
        await start();
        const { sessionId } = await openSession(http, "page");
        await fetch(`${http}/page/mcp`, { method: "DELETE", headers: { "mcp-session-id": sessionId! } });
        const { seen } = await provide("page");
        await delay(200);
        expect(seen).toEqual([]);
    });

    it("still greet it for a client that waits", async () => {
        await start();
        await openSession(http, "page");
        const { seen } = await provide("page");
        await vi.waitFor(() => expect(seen[0]).toMatchObject({ method: "initialize", params: { clientInfo: { name: "broker-tests" } } }));
    });
});
