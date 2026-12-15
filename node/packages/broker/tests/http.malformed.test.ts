import { afterEach, expect, it } from "vitest";
import { connect, type AddressInfo } from "net";
import { WsTunnelBuilder, type WsTunnel } from "../src/index";

/**
 * One request, whatever its path holds, must not stop the broker: `GET /%zz/x`
 * used to, from any page and without a credential.
 */

let tunnel: WsTunnel | null = null;

afterEach(async () => {
    await tunnel?.stop();
    tunnel = null;
});

/** Sends the path as it is written: `fetch` would normalize some of these. */
function get(port: number, path: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
        let answer = "";
        socket.on("data", (chunk) => (answer += chunk.toString()));
        socket.on("end", () => resolve(Number(answer.split(" ")[1])));
        socket.on("error", reject);
    });
}

it("answers a path that is not valid percent-encoding, and goes on", async () => {
    tunnel = new WsTunnelBuilder().withPort(0).withHost("127.0.0.1").build();
    await tunnel.start();
    const { port } = (tunnel as unknown as { _httpServer: { address(): AddressInfo } })._httpServer.address();
    for (const path of ["/%zz/x", "/%zz/mcp", "/%zz/sse", "/a/%zz", "/%", "//", "//?x", "/%00/mcp"]) {
        const status = await get(port, path);
        expect(status, path).toBeGreaterThanOrEqual(400);
        expect(status, path).toBeLessThan(600);
    }
    expect((await fetch(`http://127.0.0.1:${port}/_broker/mcp`, { method: "OPTIONS" })).status).toBeLessThan(500);
});
