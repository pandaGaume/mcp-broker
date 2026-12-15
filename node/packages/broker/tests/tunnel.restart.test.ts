import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "net";
import { WebSocket } from "ws";
import { MultiplexTransport } from "@cyanmycelium/mcp-broker-provider";
import { WsTunnelBuilder } from "../src/index";
import type { WsTunnel } from "../src/ws/ws.tunnel";

if (typeof globalThis.WebSocket === "undefined") globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;

/**
 * A provider that outlives the broker. A page on a `MultiplexTransport`
 * reconnects on its own after a restart, with tools still running for clients
 * of the previous broker: what they answer must reach nobody on the new one.
 */

interface IFrame {
    id?: string | number;
    method?: string;
    params?: { arguments?: { tag?: string } };
    result?: unknown;
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(predicate: () => boolean, ms = 8_000): Promise<void> {
    for (const end = Date.now() + ms; Date.now() < end; await delay(10)) if (predicate()) return;
    throw new Error(`condition not met within ${ms}ms`);
}

let tunnel: WsTunnel | null = null;
let page: MultiplexTransport | null = null;
const sockets: WebSocket[] = [];

async function start(port: number): Promise<number> {
    tunnel = new WsTunnelBuilder().withPort(port).withHost("127.0.0.1").build();
    await tunnel.start();
    return ((tunnel as unknown as { _httpServer: { address(): AddressInfo } })._httpServer.address() as AddressInfo).port;
}

async function client(port: number): Promise<{ ws: WebSocket; frames: IFrame[] }> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/plant`);
    sockets.push(ws);
    const frames: IFrame[] = [];
    ws.on("message", (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as IFrame));
    await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
    });
    return { ws, frames };
}

const call = (tag: string): string => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow", arguments: { tag } } });
const answer = (id: string | number, text: string): string => JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });

afterEach(async () => {
    page?.close();
    page = null;
    for (const s of sockets.splice(0)) s.terminate();
    await tunnel?.stop();
    tunnel = null;
});

describe("a provider that outlives the broker", () => {
    it("cannot answer a client of the new broker with a result of the previous one", async () => {
        const port = await start(0);
        const received: IFrame[] = [];
        const idOf = (tag: string) => received.find((f) => f.params?.arguments?.tag === tag)?.id;
        page = MultiplexTransport.create("plant", `ws://127.0.0.1:${port}/providers`);
        page.onMessage = (data) => received.push(JSON.parse(data) as IFrame);
        page.connect();
        await until(() => tunnel!.getProviderInfo("plant")?.connected === true);

        const a = await client(port);
        a.ws.send(call("a"));
        await until(() => idOf("a") !== undefined);

        await tunnel!.stop();
        await start(port);
        await until(() => tunnel!.getProviderInfo("plant")?.connected === true);

        // Same first request, on the same slot, of the same shape: the number starts over.
        const b = await client(port);
        b.ws.send(call("b"));
        await until(() => idOf("b") !== undefined);
        expect(idOf("b")).not.toBe(idOf("a"));

        page.send(answer(idOf("a")!, "for a"));
        await delay(100);
        expect(b.frames.filter((f) => f.result)).toEqual([]);

        page.send(answer(idOf("b")!, "for b"));
        await until(() => b.frames.some((f) => f.result));
        expect(b.frames.filter((f) => f.result)).toEqual([{ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "for b" }] } }]);
    }, 20_000);
});
