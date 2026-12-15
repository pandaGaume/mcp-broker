import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "net";
import { WebSocket } from "ws";
import { WsTunnelBuilder, type AllowedOrigins, type WsTunnel } from "../src/index";

/**
 * Origin validation on every **WebSocket upgrade**: the raw client entrance
 * `/<slot>` and the two provider entrances, `/provider/<slot>` and `/providers`.
 *
 * A browser applies no same-origin policy to a WebSocket, so a page of any site
 * can open one to this machine. These upgrades used to evaluate no origin at
 * all: such a page could drive a slot, or publish one of its own.
 */

const FOREIGN = "https://evil.example";
const CLIENT = "/some-slot";
const PROVIDERS = ["/provider/some-slot", "/providers"];

let tunnel: WsTunnel | null = null;
let port = 0;

async function start(allowed?: AllowedOrigins, change?: (builder: WsTunnelBuilder) => void): Promise<void> {
    const builder = new WsTunnelBuilder().withPort(0).withHost("127.0.0.1");
    if (allowed) builder.withAllowedOrigins(allowed);
    change?.(builder);
    tunnel = builder.build();
    await tunnel.start();
    port = (tunnel as unknown as { _httpServer: { address(): AddressInfo } })._httpServer.address().port;
}

/** Opens an upgrade, optionally posing as a browser. `101` means that it was accepted. */
function upgrade(path: string, origin?: string, options: { protocolVersion?: number; headers?: Record<string, string> } = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { ...(origin ? { origin } : {}), ...options });
        ws.on("open", () => {
            ws.close();
            resolve({ status: 101, body: "" });
        });
        ws.on("unexpected-response", (_req, res) => {
            let body = "";
            res.on("data", (chunk: Buffer) => (body += chunk.toString()));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        });
        ws.on("error", reject);
    });
}

afterEach(async () => {
    await tunnel?.stop();
    tunnel = null;
});

describe("browser origins on WebSocket upgrades", () => {
    it("accepts a peer that sends no Origin, whatever the configuration", async () => {
        await start();
        for (const path of [CLIENT, ...PROVIDERS]) expect((await upgrade(path)).status, path).toBe(101);
    });

    it("refuses a foreign origin on every entrance, with and without a list", async () => {
        for (const allowed of [undefined, ["https://app.example.com"]]) {
            await start(allowed);
            for (const path of [CLIENT, ...PROVIDERS]) {
                const answer = await upgrade(path, FOREIGN);
                expect(answer.status, path).toBe(403);
                expect(answer.body).toContain(FOREIGN);
                expect(answer.body).toContain("MCP_BROKER_ALLOWED_ORIGINS");
            }
            await tunnel?.stop();
        }
    });

    it("accepts a listed origin on every entrance, and compares it exactly", async () => {
        await start(["https://app.example.com"]);
        for (const path of [CLIENT, ...PROVIDERS]) {
            expect((await upgrade(path, "https://app.example.com")).status, path).toBe(101);
            expect((await upgrade(path, "http://app.example.com")).status, path).toBe(403);
            expect((await upgrade(path, "https://app.example.com.evil.example")).status, path).toBe(403);
        }
    });

    it("lets a page served on loopback by this broker publish, not drive another slot", async () => {
        await start();
        for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
            const own = `http://${name}:${port}`;
            for (const path of PROVIDERS) expect((await upgrade(path, own)).status, `${own} ${path}`).toBe(101);
            expect((await upgrade(CLIENT, own)).status, own).toBe(403);
        }
    });

    it("does not take the loopback page of another machine for its own", async () => {
        await start();
        for (const path of PROVIDERS) {
            expect((await upgrade(path, `http://localhost:${port}`, { headers: { host: `192.168.1.20:${port}` } })).status, path).toBe(403);
        }
    });

    it("refuses, and goes on, when the predicate throws or does not answer true", async () => {
        const predicates: AllowedOrigins[] = [(origin) => new URL(origin).hostname === "a.example", (async () => false) as unknown as AllowedOrigins];
        for (const predicate of predicates) {
            await start(predicate);
            for (const path of [CLIENT, ...PROVIDERS]) expect((await upgrade(path, "null")).status, path).toBe(403);
            expect((await fetch(`http://127.0.0.1:${port}/some-slot/sse`, { headers: { origin: "null" } })).status).toBe(403);
            expect((await upgrade(CLIENT)).status).toBe(101);
            await tunnel?.stop();
        }
        await start((origin) => new URL(origin).hostname === "a.example");
        expect((await upgrade(CLIENT, "https://a.example")).status).toBe(101);
    });

    it("answers in plain text, so that no origin is ever read as markup", async () => {
        await start();
        const type = await new Promise((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}${CLIENT}`, { origin: "<b>x</b>" });
            ws.on("unexpected-response", (_req, res) => {
                res.resume();
                resolve(res.headers["content-type"]);
            });
            ws.on("error", reject);
        });
        expect(type).toBe("text/plain; charset=utf-8");
    });

    it("applies on custom provider paths too", async () => {
        await start(undefined, (builder) => builder.withProviderPath("/publish").withProvidersPath("/publish-all"));
        for (const path of ["/publish/some-slot", "/publish-all"]) {
            expect((await upgrade(path, FOREIGN)).status, path).toBe(403);
            expect((await upgrade(path, `http://localhost:${port}`)).status, path).toBe(101);
        }
    });

    it("does not take another port, another scheme or a look-alike for its own page", async () => {
        await start();
        for (const origin of [`http://localhost:${port + 1}`, "http://localhost", `https://localhost:${port}`, `http://localhost.evil.example:${port}`, "null", "file://"]) {
            for (const path of PROVIDERS) expect((await upgrade(path, origin)).status, `${origin} ${path}`).toBe(403);
        }
    });

    it("does not trust an origin because the Host header repeats it (DNS rebinding)", async () => {
        await start();
        const rebound = `http://evil.example:${port}`;
        for (const path of [CLIENT, ...PROVIDERS]) {
            expect((await upgrade(path, rebound, { headers: { host: `evil.example:${port}` } })).status, path).toBe(403);
        }
    });

    it("reads the origin header of protocol version 8 too", async () => {
        await start();
        for (const path of [CLIENT, ...PROVIDERS]) expect((await upgrade(path, FOREIGN, { protocolVersion: 8 })).status, path).toBe(403);
    });

    it("refuses the origin before any provider credential is examined", async () => {
        let asked = 0;
        await start(undefined, (builder) =>
            builder.withProviderAuth({
                authenticate: () => {
                    asked++;
                    return true;
                },
            })
        );
        expect((await upgrade(PROVIDERS[0], FOREIGN)).status).toBe(403);
        expect(asked).toBe(0);
        expect((await upgrade(PROVIDERS[0])).status).toBe(101);
        expect(asked).toBe(1);
    });
});
