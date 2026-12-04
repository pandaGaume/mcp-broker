# host-config

**How to put the broker in an MCP host's config file: the two-entry pattern, and why the second entry must not spawn anything.**

## Use this when

You are wiring the broker into Claude Desktop, Claude Code, Cursor, VS Code or any other MCP host, and you want the host to see the broker's slots.

## The ordering problem, in four sentences

An MCP host starts its servers when *it* starts, completes the `initialize` handshake immediately, and marks a server failed if that handshake does not succeed. A broker slot backed by a browser page, or by anything a user opens later, is empty at that moment. Up to broker 1.13 the stdio bridge gated every frame on its target slot being occupied, so a bridge pinned to a real slot failed the handshake and the host gave up, permanently. Since 1.14.0 **a slot with no provider answers `initialize` itself**, lists nothing, and pushes `notifications/tools/list_changed` when its provider attaches, so a provider that appears an hour later still shows up live. This sample pins the bridge to the provider's own slot. Not to `_all`: that aggregate is deprecated since 1.16.0 and disabled by default in 2.0 ([why](../../docs/design/all-deprecation.md), in French).

## Run it

There is nothing to install into a host to check this. `check.mjs` drives both entries the way a host would, against one process:

```bash
cd samples
npm install
node host-config/check.mjs                # uses port 3000
node host-config/check.mjs --port 3210    # if 3000 is busy
```

## What you should see when it works

```
[1] Spawning ENTRY 1: the broker in stdio-bridge mode, pinned to the slot "scene-editor", listening on http://127.0.0.1:3000

[2] initialize over stdio, BEFORE any provider holds "scene-editor"
    ok: server "scene-editor", protocol 2025-06-18
    THIS IS THE WHOLE POINT. Since broker 1.14.0 a slot with no provider answers initialize
    itself; up to 1.13 this handshake failed with 'Provider "scene-editor" not connected'.

[3] tools/list, still with no provider connected
    0 tools: an empty list, not an error. The host stays connected.

[4] Starting a provider on "scene-editor" now, the way a browser tab would
[broker] ws connect path="/provider/scene-editor" role=dedicated-provider slot="scene-editor"
    [scene-editor] published on ws://127.0.0.1:3000/provider/scene-editor

[5] Waiting for notifications/tools/list_changed on the SAME stdio session
    received. The host refreshes its tool list on this notification.
    1 tools now: ping
    tools/call ping -> pong from "scene-editor" at 2026-…
    the provider's own tool names: nothing is prefixed on its own slot.

[6] Reaching ENTRY 2 over HTTP at http://127.0.0.1:3000/_broker/mcp, against that same process
    providers_list -> connected slots: _all, _broker, scene-editor
    broker_diagnose -> no problem

BOTH ENTRIES WORK AGAINST ONE PROCESS.
```

Steps 2 and 3 are the ordering problem solved: a successful handshake with nothing connected. Step 5 is the payoff: the provider arrives late and the host is told.

## The two entries

```json
{
    "mcpServers": {
        "scene-editor": {
            "command": "npx",
            "args": ["-y", "@cyanmycelium/mcp-broker"],
            "env": {
                "MCP_BROKER_CONFIG": "/ABSOLUTE/PATH/TO/samples/host-config/.mcp-broker/config.json",
                "MCP_BROKER_STDIO_PROVIDER": "scene-editor"
            }
        },
        "broker": {
            "type": "http",
            "url": "http://127.0.0.1:3000/_broker/mcp"
        }
    }
}
```

**Entry 1 is the process.** The host spawns it, owns its lifetime, and talks to it over stdin/stdout. Because it is a normal broker it also opens its HTTP/WebSocket listener on the configured port, which is what makes entry 2 possible at all.

**Entry 2 attaches, and must never spawn.** A second `command` entry running `@cyanmycelium/mcp-broker` starts a *second broker*. Two outcomes, both bad:

- Same port: the second process exits 1 with `EADDRINUSE`. The broker's error message names the port and tells you to attach to the running one at `/_broker/mcp` instead. The host shows a failed server.
- Different port: it starts cleanly and is a **completely separate broker**. It shares no slots and no providers. The tools you expected are simply not there, and nothing anywhere reports an error. This is the worse one.

Entry 2 is **optional**, and you can add as many as you have slots: one URL entry per slot, `http://127.0.0.1:3000/<slot>/mcp`. Here it is `_broker`, which is always up: `providers_list` says which slots exist, `broker_diagnose` says what is wrong. Each slot keeps its own identity in the host: its own permission prompts, its own tool namespace, and its provider's own tool names.

### If your host speaks Streamable HTTP, drop entry 1

A host with an `http` server type (Claude Code's `.mcp.json`, and most current hosts) needs no stdio bridge at all. Run the broker once, on the side, and give the host one URL entry per slot:

```json
{
    "mcpServers": {
        "scene-editor": { "type": "http", "url": "http://127.0.0.1:3000/scene-editor/mcp" },
        "broker": { "type": "http", "url": "http://127.0.0.1:3000/_broker/mcp" }
    }
}
```

No process for the host to spawn, and no start-order problem.

### If your host cannot do URL entries

Some hosts only support `command`. Bridge the URL with a *generic* stdio-to-HTTP proxy, never with a second broker:

```json
"broker": {
    "command": "npx",
    "args": ["-y", "mcp-remote", "http://127.0.0.1:3000/_broker/mcp"]
}
```

`mcp-remote` is a third-party package, not part of this project. The rule that matters is unchanged: entry 2 connects to the listener entry 1 opened.

## Files

| File | What it is |
|---|---|
| `claude_desktop_config.json` | The pattern, with the reasoning in a `_readme` array. Copy the `mcpServers` block. |
| `claude_desktop_config.with-auth.json` | Same, with client OAuth and provider authentication on, and the difference between the two spelled out. |
| `.mcp-broker/config.json` | The broker config entry 1 points at. Runnable as-is. |
| `.mcp-broker/config.auth.json` | The authorization variant. **A template, not runnable**: it references `certs/` and an authorization server that do not exist here. |
| `check.mjs` | Drives both entries end to end. Read it to see exactly what a host does. |

## Two mechanisms called "auth", and they are independent

| | Client authorization | Provider authentication |
|---|---|---|
| Turned on by | `MCP_BROKER_AUTH_ENABLED` / `auth.enabled` | `MCP_BROKER_PROVIDER_SECRET` / `auth.providerSecret` |
| Protects | `/<slot>/mcp`, `/<slot>/sse`, `/<slot>/messages` | the WebSocket provider endpoints |
| Applies to entry 1 | **No.** A stdio bridge is authorized by the host having spawned it; the broker never asks a pipe for a bearer token. | No |
| Applies to entry 2 | Yes, it is on the HTTP surface | No |
| Applies to a provider | No | Yes |

Turning one on does not turn the other on. `auth.providerSecret` in particular is **not** gated by `auth.enabled`: setting it turns provider authentication on even with authorization disabled, which is why the sample config file does not carry it and the host entry sets `MCP_BROKER_PROVIDER_SECRET` instead.

**A browser-hosted provider cannot authenticate.** The broker reads the secret from the `X-Provider-Token` or `Authorization` header of the WebSocket upgrade, and the browser `WebSocket` constructor cannot set request headers. Setting `MCP_BROKER_PROVIDER_SECRET` locks every browser page out of every slot. Use it when all providers are server-side.

## Failure modes

**The host shows the broker as failed, with no output.**
Look at the host's server log; the broker writes every diagnostic to **stderr** in stdio mode, keeping stdout pure JSON-RPC. The most common causes are a wrong `MCP_BROKER_CONFIG` path (hosts do not expand `~` or relatives) and `EADDRINUSE`.

**Tools appear, then vanish, then reappear.**
Normal. A slot reflects its provider: when the provider disconnects the slot lists nothing and `tools/list_changed` is pushed, and the tools come back when it reconnects. A browser tab closing or reloading does this.

**A provider connected but its tools never reach the host.**
It registered another slot name than the one the bridge names (`MCP_BROKER_STDIO_PROVIDER`): names are compared exactly. The broker notes at startup when the bridge names a slot it does not host. Check with `providers_list` on the `_broker` slot, and `broker_diagnose`. If the host still shows nothing after the provider attached, it ignores `tools/list_changed`: reconnect it once the provider is up.

**`initialize` on the bridge fails with `Provider "x" not connected`.**
A broker up to 1.13 with `MCP_BROKER_STDIO_PROVIDER` pinned to a real slot: that is the ordering problem. Upgrade: since 1.14.0 a slot answers `initialize` before its provider connects. Do not set it to `_all`: deprecated since 1.16.0, and the broker warns at start when the bridge targets it.

**Everything works from `check.mjs` but not from a browser page.**
That is not this sample. Browsers add an `Origin` header and the client HTTP surface refuses unlisted origins. See `../browser-provider/`.
