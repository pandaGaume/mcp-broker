/**
 * Drives `claude_desktop_config.json` the way an MCP host would, and proves the
 * ordering problem is solved.
 *
 * It does, in order:
 *   1. spawns ENTRY 1 exactly as the host does: the broker, in stdio-bridge
 *      mode, pinned to the provider's own slot `scene-editor`;
 *   2. completes `initialize` over stdin/stdout BEFORE that provider exists,
 *      which a slot does itself since broker 1.14.0;
 *   3. lists tools, and finds none, which is not an error;
 *   4. starts the provider on `scene-editor`, late, the way a browser tab would;
 *   5. reads `notifications/tools/list_changed` off the SAME stdio session and
 *      lists again, now finding the provider's tools under their own names;
 *   6. reaches ENTRY 2, the `_broker` slot, over HTTP, against the same single
 *      process, and checks that nothing uses the deprecated `_all`.
 *
 * Run it before pasting the config into a host:
 *
 *   cd samples && node host-config/check.mjs
 *   cd samples && node host-config/check.mjs --port 3210     (if 3000 is busy)
 */
import { spawn } from "node:child_process";
import * as path from "node:path";
import { brokerBinPath, dirOf } from "../lib/broker-bin.mjs";
import { publishProvider } from "../lib/node-provider.mjs";
import { connectMcp, toolText } from "../lib/mcp-http-client.mjs";

const here = dirOf(import.meta.url);
const argv = process.argv.slice(2);
const portIndex = argv.indexOf("--port");
const port = portIndex >= 0 ? argv[portIndex + 1] : "3000";
const base = `http://127.0.0.1:${port}`;
const SLOT = "scene-editor";

const step = (n, text) => console.log(`\n[${n}] ${text}`);

// ---------------------------------------------------------------------------
// A newline-delimited JSON-RPC client over a child process's stdio.
// This is all an MCP host's stdio transport is.
// ---------------------------------------------------------------------------

function stdioClient(child) {
    const pending = new Map();
    const notifications = [];
    const waiters = [];
    let buffer = "";
    let nextId = 1;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
        buffer += chunk;
        let nl;
        while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) continue;

            let frame;
            try {
                frame = JSON.parse(line);
            } catch {
                // A single non-JSON byte on stdout breaks an MCP host outright.
                // The broker redirects console.* to stderr in stdio mode for
                // exactly this reason, so seeing anything here is a real bug.
                console.error(`  !! non-JSON on stdout, an MCP host would fail here: ${line.slice(0, 200)}`);
                continue;
            }

            if (frame.id !== undefined && pending.has(frame.id)) {
                pending.get(frame.id)(frame);
                pending.delete(frame.id);
            } else if (frame.method) {
                notifications.push(frame.method);
                for (const w of waiters.splice(0)) w(frame.method);
            }
        }
    });

    const send = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");

    return {
        notifications,
        notify: (method, params) => send({ jsonrpc: "2.0", method, params }),
        request(method, params, timeoutMs = 15_000) {
            const id = nextId++;
            return new Promise((resolve, reject) => {
                const timer = setTimeout(
                    () =>
                        reject(
                            new Error(
                                `No answer to "${method}" within ${timeoutMs}ms on the stdio bridge. ` +
                                    `If MCP_BROKER_STDIO_PROVIDER names a slot no provider holds, every frame including initialize hangs or errors like this.`
                            )
                        ),
                    timeoutMs
                );
                pending.set(id, (frame) => {
                    clearTimeout(timer);
                    if (frame.error) reject(new Error(`${method} failed: ${frame.error.message} (code ${frame.error.code})`));
                    else resolve(frame.result);
                });
                send({ jsonrpc: "2.0", id, method, params });
            });
        },
        /**
         * Waits for a notification that arrives AFTER `since`, which is a count
         * taken from `notifications.length` before the action you are watching.
         *
         * The `since` mark is not optional bookkeeping: a list_changed sent
         * before the action (at broker startup, for instance) would otherwise
         * match and return instantly, before the provider you are waiting for
         * has been added at all.
         */
        waitForNotification(method, since, timeoutMs = 10_000) {
            if (notifications.indexOf(method, since) >= 0) return Promise.resolve(method);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`No ${method} within ${timeoutMs}ms.`)), timeoutMs);
                waiters.push((got) => {
                    if (got !== method) return;
                    clearTimeout(timer);
                    resolve(got);
                });
            });
        },
    };
}

// ---------------------------------------------------------------------------

async function main() {
    // ── ENTRY 1, spawned exactly as the host config spawns it ───────────────
    // `npx -y @cyanmycelium/mcp-broker` in the real config; here the resolved
    // bin, so the check runs against this repo rather than the registry.
    // stderr is inherited so the broker's own diagnostics stay visible: in
    // stdio mode it moves every console line there, keeping stdout pure
    // JSON-RPC. stdout is piped, because that is the protocol channel.
    step(1, `Spawning ENTRY 1: the broker in stdio-bridge mode, pinned to the slot "${SLOT}", listening on ${base}`);
    const child = spawn(process.execPath, [brokerBinPath()], {
        stdio: ["pipe", "pipe", "inherit"],
        env: {
            ...process.env,
            MCP_BROKER_CONFIG: path.join(here, ".mcp-broker", "config.json"),
            // The provider's own slot. Not "_all": deprecated since 1.16.0.
            MCP_BROKER_STDIO_PROVIDER: SLOT,
            MCP_BROKER_PORT: String(port),
        },
    });
    child.on("error", (err) => {
        console.error(`Could not spawn the broker: ${err.message}`);
        process.exit(1);
    });

    const host = stdioClient(child);

    // ── The ordering problem, in one exchange ───────────────────────────────
    step(2, `initialize over stdio, BEFORE any provider holds "${SLOT}"`);
    const init = await host.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "host-config-check", version: "0" },
    });
    host.notify("notifications/initialized");
    console.log(`    ok: server "${init.serverInfo?.name}", protocol ${init.protocolVersion}`);
    console.log(`    THIS IS THE WHOLE POINT. Since broker 1.14.0 a slot with no provider answers initialize`);
    console.log(`    itself; up to 1.13 this handshake failed with 'Provider "${SLOT}" not connected'.`);

    step(3, "tools/list, still with no provider connected");
    const before = await host.request("tools/list", {});
    console.log(`    ${before.tools.length} tools: an empty list, not an error. The host stays connected.`);

    // ── A provider appears, late ────────────────────────────────────────────
    // Mark the notification stream before doing anything, so the wait below
    // only matches a list_changed sent after the provider attached.
    const mark = host.notifications.length;

    step(4, `Starting a provider on "${SLOT}" now, the way a browser tab would`);
    const provider = await publishProvider({
        brokerUrl: base,
        slot: SLOT,
        log: (line) => console.log(`    ${line}`),
    });

    step(5, "Waiting for notifications/tools/list_changed on the SAME stdio session");
    await host.waitForNotification("notifications/tools/list_changed", mark);
    console.log("    received. The host refreshes its tool list on this notification.");

    const after = await host.request("tools/list", {});
    console.log(`    ${after.tools.length} tools now: ${after.tools.map((t) => t.name).join(", ")}`);
    if (!after.tools.some((t) => t.name === "ping")) throw new Error(`The provider attached but "ping" never reached the bridged slot.`);

    const called = await host.request("tools/call", { name: "ping", arguments: {} });
    console.log(`    tools/call ping -> ${toolText(called)}`);
    console.log("    the provider's own tool names: nothing is prefixed on its own slot.");

    // ── ENTRY 2, same process, no second spawn ──────────────────────────────
    step(6, `Reaching ENTRY 2 over HTTP at ${base}/_broker/mcp, against that same process`);
    const broker = await connectMcp(base, "_broker");
    const listed = JSON.parse(toolText(await broker.callTool("providers_list")));
    const slots = (Array.isArray(listed) ? listed : (listed.providers ?? [])).filter((p) => p.connected).map((p) => p.name);
    console.log(`    providers_list -> connected slots: ${slots.join(", ")}`);
    const report = JSON.parse(toolText(await broker.callTool("broker_diagnose")));
    const problems = (report.problems ?? []).map((p) => p.id);
    console.log(`    broker_diagnose -> ${problems.length ? problems.join(", ") : "no problem"}`);
    if (problems.includes("aggregate-deprecated")) throw new Error(`broker_diagnose reports aggregate-deprecated: something still uses "_all".`);
    await broker.close();

    // ── Done ────────────────────────────────────────────────────────────────
    console.log("\nBOTH ENTRIES WORK AGAINST ONE PROCESS.");
    console.log("Now copy claude_desktop_config.json into your host, replacing /ABSOLUTE/PATH/TO.");

    // Release the slot BEFORE killing the broker. The other order works too, but
    // the provider then reports a 1006 abnormal close, which is noise here and
    // is exactly the diagnostic you want to stay meaningful.
    provider.close();
    setTimeout(() => {
        child.kill("SIGINT");
        setTimeout(() => process.exit(0), 500);
    }, 250);
}

main().catch((err) => {
    console.error(`\nFAILED: ${err.message}`);
    if (/EADDRINUSE|Cannot start/i.test(err.message)) {
        console.error(`  Something already holds port ${port}. Re-run with --port 3210.`);
    }
    process.exit(1);
});
