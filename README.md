[![npm](https://img.shields.io/npm/v/@cyanmycelium/mcp-broker)](https://www.npmjs.com/package/@cyanmycelium/mcp-broker)
[![CI](https://github.com/pandaGaume/mcp-broker/actions/workflows/ci-node.yml/badge.svg)](https://github.com/pandaGaume/mcp-broker/actions/workflows/ci-node.yml)
[![CI (C)](https://github.com/pandaGaume/mcp-broker/actions/workflows/ci-c.yml/badge.svg)](https://github.com/pandaGaume/mcp-broker/actions/workflows/ci-c.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![pandaGaume/mcp-broker MCP server](https://glama.ai/mcp/servers/pandaGaume/mcp-broker/badges/score.svg)](https://glama.ai/mcp/servers/pandaGaume/mcp-broker)

<p align="center">
  <img src="docs/assets/logo.png" alt="mcp-broker" width="160" />
  <img src="docs/assets/mcp-broker-family.png" alt="MCP Broker Family" width="64" height="64" />
</p>

# mcp-broker

One MCP endpoint for agents and their harnesses: web pages, chat rooms, services, stdio tools and devices publish into named slots, and any MCP client reaches each one over Streamable HTTP, SSE, WebSocket or stdio, with identity, authorization and audit decided in one place. MCP is the [Model Context Protocol](https://modelcontextprotocol.io/). The broker registers itself as an MCP server under the reserved slot `_broker`, so an agent can discover what is routable through standard MCP tools, and read the integration guide the broker serves about itself.

> **Working with an AI coding agent?** Point it at **[AGENTS.md](AGENTS.md)** first. It is the single self-contained file: topology table, the transport/path pairing rule, copy-pasteable configurations, the reserved slots, and a symptom-to-fix table. A *running* broker documents itself over MCP through `broker_guide` and `broker_diagnose` on the `_broker` slot, which is better still.

## Why a broker

An agent is worth what it can reach. A harness (Claude Code, Claude Desktop, Codex, or your own agent loop) that talks to ten MCP servers ends up with ten config entries, ten credentials, ten processes to start in the right order, and no single place that decides what the agent may do. What it needs most is often what a harness cannot launch at all: the page a user has open, a service behind a login, the other agents it works with.

`mcp-broker` puts all of them behind one host and one port:

- **A slot per capability.** Each MCP server occupies a named slot, reached at `http://<host>/<slot>/mcp`. Slots are lazy: nothing is declared in advance, and a slot answers `initialize` before its provider arrives, then announces the tools when it does. The harness configures the broker once.
- **Any server in.** Providers connect *outbound* over WebSocket (a browser tab, a container, a phone, a board), run as stdio children of the broker, are remote servers the broker dials, or come as signed `.mcpb` bundles.
- **Agents meet, not nest.** Agents converse in a shared slot, each from its own harness, woken by MCP Events rather than by a request held open.
- **Any client out.** Streamable HTTP, SSE, WebSocket and stdio, with protocol 2026-07-28 (stateless, Events, multi-round-trip requests) relayed over Streamable HTTP. A provider's own slot carries the MCP extensions too: resources and subscriptions, MCP Apps UI, Skills, Events, Tasks.
- **Governed.** The broker is an OAuth 2.1 resource server and a decision point: an identity per caller and per provider, authorization declared by the provider and decided by the broker, limits and budgets, audited decisions and results, W3C traces end to end.
- **Self-describing.** `broker_guide` and `broker_diagnose` on `_broker` let an agent wire, configure and debug the broker without a human reading docs for it.

**Proof it runs something real.** [Mission Control](https://www.youtube.com/watch?v=7XiOW5r4Mns), built for the NVIDIA AI Hackathon 2026, lets Nemotron reason about a CO2 scrubber while a broker and device-side controls govern what it may request. With `--board`, the physical demonstrator publishes its own MCP slot. Code and evidence: [co2-scrubber-governed-agent](https://github.com/pandaGaume/co2-scrubber-governed-agent).

The more something thinks, the less it may touch.

## Connect a harness

```sh
npx @cyanmycelium/mcp-broker
```

The broker listens on `http://localhost:3000`. A harness that speaks Streamable HTTP points straight at the slots it needs, for example in Claude Code's `.mcp.json`:

```json
{
    "mcpServers": {
        "page":   { "type": "http", "url": "http://127.0.0.1:3000/page/mcp" },
        "search": { "type": "http", "url": "http://127.0.0.1:3000/search/mcp" },
        "broker": { "type": "http", "url": "http://127.0.0.1:3000/_broker/mcp" }
    }
}
```

A stdio-only host launches the broker itself with `MCP_BROKER_STDIO_PROVIDER=<slot>`. The `_all` aggregate is deprecated since 1.16.0 ([why](docs/design/all-deprecation.md), in French): one host entry per slot is the way. Both configurations are in [AGENTS.md §4](AGENTS.md#4-copy-pasteable-configurations).

## The web page as an MCP server

The open agentic web needs pages that agents can use as tools, not only read. A browser tab holds things no stdio server can: the DOM, a canvas or a 3D scene, IndexedDB, a WebGPU device, the user's signed-in session. With the broker, the page publishes an MCP server **outbound** into a slot, and every MCP client reaches it like any other server:

```ts
import { DirectTransport } from "@cyanmycelium/mcp-broker-provider";
import { McpServerBuilder } from "@cyanmycelium/mcp-core";

const transport = new DirectTransport("ws://localhost:3000/provider/page", { aggregate: true });
const server = new McpServerBuilder().withName("page").withTransport(transport).register(/* behaviors */).build();
await server.start();
addEventListener("pagehide", () => transport.close());
```

[WebMCP](https://webmachinelearning.github.io/webmcp/) is the browser-native form of the same idea: a page registers tools with the browser's own agent through `document.modelContext`. [`@cyanmycelium/mcp-core/web`](https://github.com/pandaGaume/mcp-core#webmcp-150-experimental) bridges it in both directions:

- `WebMcpAdapter` + `WebMcpBehavior` serve a page's WebMCP tools as an MCP server; published into a slot, they reach Claude Desktop, Claude Code or any MCP client, and stay live as the page registers and drops them;
- `WebMcpExporter` offers an MCP server's tools to the browser's agent, grammars and `isError` results included.

A page written for WebMCP becomes reachable by every MCP agent, and an MCP server becomes usable by the browser's agent, with the broker as the way out of the tab. [`samples/browser-provider/`](samples/browser-provider/) is the end-to-end sample, with the four choices that fail silently marked inline. WebMCP follows a Community Group draft and is experimental.

## Agents in the same room

Agents talk to each other through the broker without one wrapping the other. Each agent stays in its own harness, with its own sandbox, its own login and its own approvals, and joins a shared slot as an ordinary MCP client: a chat room. A message is a tool call, addressed to one agent or to everyone in the room, and its author is the identity the broker authenticated, not a name the agent typed.

The room is a provider like any other; the broker supplies what it needs. Nothing in MCP starts a model turn, so waking the agent a message is addressed to is the hard part: protocol 2026-07-28 and MCP Events cross the broker over Streamable HTTP, so an agent follows the room by subscription instead of polling, and a host that cannot listen falls back to a long-poll. The same policy that governs tools governs who may read and post in which room.

## Governing what agents do

An agent acts with someone's authority, and the broker is where that is checked:

- **Who**: OAuth 2.1 bearer tokens for clients ([docs/authorization.md](docs/authorization.md)), a secret and an identity of its own for each provider, protected slots that only the identities named in the security file may publish or call.
- **What**: providers declare their resources, capabilities and engineering limits; the broker decides, per call, with roles, inherited permissions and explicit deny ([docs/hierarchical-authorization.md](docs/hierarchical-authorization.md)).
- **How much**: budgets and concurrency limits per resource, intersected across provider and operator rules.
- **What happened**: every decision and every reported result is audited, linked to a W3C trace that crosses into the provider ([docs/telemetry.md](docs/telemetry.md)).
- **Who did it, all the way down** (planned for 1.16.0): where the operator grants it, the broker tells a provider who is calling and audits every time it does, so a SCADA journal, a room log or any native record names the actor and joins the broker's audit by `correlationId` and `traceId` ([docs/caller-disclosure.md](docs/caller-disclosure.md)).

All of it is optional: without a security file nothing is enforced, which suits local development, and [HOWTO.md](HOWTO.md) (in French) goes from there to production with OAuth.

## The family

Slots built for this broker, each publishing one capability an agent can use. They are separate repositories; the broker depends on none of them.

The [family catalogue](docs/family.md) describes nine complementary projects, their documented connection modes, and their status. The same directory is available as a [JSON dictionary](docs/family.json).

| package | the slot it gives an agent |
|---|---|
| [mcp-core](https://github.com/pandaGaume/mcp-core) | not a slot: the TypeScript MCP servers and clients the others are built on, and the WebMCP bridge |
| [mcp-web](https://github.com/pandaGaume/mcp-web) | web search, provider-neutral (five adapters, one result contract with sources and citations) |
| [mcp-open-api](https://github.com/pandaGaume/mcp-open-api) | any OpenAPI service as a slot, validated by a human before it is published |
| [mcp-persistence](https://github.com/pandaGaume/mcp-persistence) | durable JSON documents, revisions and binary artifacts |
| [mcp-vault](https://github.com/pandaGaume/mcp-vault) | keys and configuration shared between slots, sealed end to end |
| [mcp-browser-world](https://github.com/pandaGaume/mcp-browser-world) | a live Babylon.js or CesiumJS scene, from the browser |
| [mcp-uns](https://github.com/pandaGaume/mcp-uns), [mcp-scada](https://github.com/pandaGaume/mcp-scada) | industrial equipment behind one contract and one policy |

## One example among others: from simulation to the world

The broker does not care what a provider runs on, and one example shows how far that goes. The same tunnel client exists in C99 ([`c/libmcpb`](c/libmcpb/)), with no allocation and no platform header, and it runs in two places that matter to each other:

- **on the device**, an ESP32 under ESP-IDF ([`c/espressif`](c/espressif/)): one FreeRTOS task, 7.4 KB of flash, one socket for the device's MCP server;
- **in the simulator**, an Unreal Engine 5 plugin ([`c/unreal`](c/unreal/)): one socket for every simulated device the engine hosts, multiplexed, because an engine is one process.

Both publish to the same broker, under the same slot names, with the same tool schemas. An agent that learned to drive the simulated machine drives the real one with the same calls; only the provider that answers changes. **The agent's world is the broker, and the broker does not care whether a slot is a game object, a board on a bench or a browser tab.**

```
          Unreal Engine 5 (simulation)                    ESP32 boards (the world)
          ┌────────────────────────────┐                  ┌──────────┐  ┌──────────┐
          │ McpBroker plugin           │                  │ mcpb_esp │  │ mcpb_esp │
          │ slots: pump-1, pump-2, ... │                  │ pump-1   │  │ pump-2   │
          └─────────────┬──────────────┘                  └────┬─────┘  └────┬─────┘
                        │ one socket, /providers               │ /provider/pump-1 ...
                        └──────────────────┬───────────────────┴──────────────┘
                                           ▼
                                      mcp-broker  ──  /pump-1/mcp  ──▶  the agent
```

The C side is transport only: libmcpb carries JSON-RPC bytes and never interprets them, so the MCP layer stays whatever the host already has. See [`c/README.md`](c/README.md) for why that boundary is where it is.

To run it, an ESP32 with ESP-IDF:

```sh
idf.py -C c/espressif/samples/provider set-target esp32s3
idf.py -C c/espressif/samples/provider menuconfig      # Provider sample: Wi-Fi, broker host and port, slot name
idf.py -C c/espressif/samples/provider flash monitor
```

Unreal Engine 5, publishing two slots on one socket:

```powershell
& "$UE\Engine\Build\BatchFiles\Build.bat" McpBrokerSampleEditor Win64 Development -Project="c\unreal\Sample\McpBrokerSample.uproject"
& "$UE\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "c\unreal\Sample\McpBrokerSample.uproject" -game -nullrhi -McpBrokerHost=127.0.0.1
```

In both cases the broker is this repository's, started from a checkout with `npm start` in `node/packages/broker` after `npm run build` in `node/` (it listens on `0.0.0.0:3000`, so the board reaches it at the PC's address), and `tools/call echo` on `http://<broker>:3000/<slot>/mcp` answers from the device or the engine.

## Providers in other languages

- **TypeScript**, in a browser or in Node: [`node/packages/provider/`](node/packages/provider/), `DirectTransport` for one slot, `MultiplexTransport` for several on one socket.
- **Python**: [`python/`](python/) exposes tools, resources and prompts through `Provider`, over the C99 transport through a native shared library and `ctypes`, with TLS, `Multiplex` groups, subscriptions and bounded execution.
- **C#**: [`dotnet/`](dotnet/), a .NET 8 transport on `ClientWebSocket` and `System.Text.Json`, no NuGet dependencies, dedicated or multiplexed.
- **C99**: [`c/libmcpb`](c/libmcpb/), for firmware and native engines.

A provider's transport and its URL path are a **matched pair**: `DirectTransport` pairs with `ws://<host>/provider/<name>` (plain JSON-RPC frames), `MultiplexTransport` pairs with `ws://<host>/providers` (envelopes). `ws://<host>/providers/<name>` is neither, and is accepted as a *client* connection. See [AGENTS.md](AGENTS.md#3-the-pairing-rule).

## Repository layout

This repo is a multi-implementation reference. Each language lives under its own folder, with its own build, dependencies, and release pipeline.

```
mcp-broker/
├── node/                       ← TypeScript implementation (current)
│   └── packages/               ← npm workspace
│       ├── broker/             ← the broker itself
│       └── provider/           ← tunnel wire contract + publishing a server to a slot
├── c/                          ← the device side, in C99
│   ├── libmcpb/                ← the tunnel client: WebSocket, dedicated and multiplexed endpoints, reconnection, events
│   ├── ports/                  ← the six-function port per platform: host (Linux/macOS/Windows), espressif, unreal
│   ├── espressif/              ← ESP-IDF component and a Wi-Fi sample for the ESP32
│   ├── unreal/                 ← Unreal Engine 5 plugin and a host project
│   ├── samples/                ← the transport-only echo provider the samples share
│   └── tests/                  ← roundtrip against the Node broker, overnight soak
├── python/                     ← Python tools over the libmcpb native transport
├── dotnet/                     ← C# provider transport, dedicated and multiplexed
├── samples/                    ← five runnable Node integrations
├── docs/                       ← protocol, architecture, endpoints, and the website
├── AGENTS.md                   ← start here if you are an AI coding agent
├── CHANGELOG.md
├── .github/workflows/          ← CI + release pipelines per package
└── mcp-broker.code-workspace
```

The two ends of the tunnel share one repository on purpose: a change to the envelope protocol touches the client transport and the broker at once, so it lands in a single commit and neither end can drift ahead of the other.

Open `mcp-broker.code-workspace` in VSCode for a multi-root workspace with the right tooling per folder.

## Implementation status

| Implementation | Status | Package | Tag prefix |
|---|---|---|---|
| [node/packages/broker/](node/packages/broker/) | published | `@cyanmycelium/mcp-broker` on npm, listed in the MCP registry | `node-v*` |
| [node/packages/provider/](node/packages/provider/) | published | `@cyanmycelium/mcp-broker-provider` on npm | `provider-v*` |
| [c/libmcpb/](c/libmcpb/) | 0.4.2, consumed from the repository | none: C99 sources, compiled into the firmware or the engine module | `c-v*` |
| [c/espressif/](c/espressif/) | validated on an Arduino Nano ESP32, built for the S3 in CI | ESP-IDF component `mcpb_esp` | with `c-v*` |
| [c/unreal/](c/unreal/) | built and run on UE 5.7 | plugin `McpBroker` | with `c-v*` |
| [dotnet/](dotnet/) | provider available from checkout; .NET broker planned | `CyanMycelium.Mcp.Broker.Provider`, project reference, no NuGet publication | none for the provider yet |

Each package carries its own `.npmrc` with the matching `tag-version-prefix`, so run `npm version` from inside the package directory rather than from the workspace root: npm ignores per-workspace `.npmrc` files when invoked at the root, and you would get an unprefixed `v*` tag that no release workflow listens to.

Full instructions, environment variables, and programmatic API in [node/packages/broker/README.md](node/packages/broker/README.md).

## Documentation

- [HOWTO.md](HOWTO.md) (in French): local development with `openGuard()`, policy tests with `auth.dev`, production with OAuth, and opt-in LAN discovery through mDNS.

The website, [pandagaume.github.io/mcp-broker](https://pandagaume.github.io/mcp-broker/), publishes every document below as Markdown, indexed for agents in [llms.txt](https://pandagaume.github.io/mcp-broker/llms.txt). [docs/agents/architecture.md](docs/agents/architecture.md) is the map: every layer of the broker, its key rule, its specification and its source.

Start with **[AGENTS.md](AGENTS.md)** if you want one file that covers the decisions, or **[samples/](samples/)** if you would rather run something first: five self-contained integrations that start what they need and prove themselves end to end, indexed for agents in [samples/index.json](samples/index.json). Then, by depth:

- [docs/packages.md](docs/packages.md): the packages, what belongs in each, and why `client` was split into `provider` and `consumer`
- [docs/architecture.md](docs/architecture.md), overview, roles, request flow, the reserved `_broker` and `_all` (deprecated) slots
- [docs/protocol.md](docs/protocol.md), provider WebSocket framing, JSON-RPC envelopes, the aggregate opt-in frame
- [docs/endpoints.md](docs/endpoints.md): every HTTP and WS endpoint exposed by the broker
- [docs/authorization.md](docs/authorization.md): OAuth 2.1 resource server, provider auth, `_all` scope filtering (opt-in)
- [docs/hierarchical-authorization.md](docs/hierarchical-authorization.md): roles, ISA-95-aligned resource paths, inherited permissions, explicit deny, and provider namespaces
- [docs/telemetry.md](docs/telemetry.md), provider trace transport, MCU codec, bounded queue, OTLP export and PDU security
- [docs/caller-disclosure.md](docs/caller-disclosure.md): caller disclosure and the traceability chain, its rules (broker, operator, provider), its audit event (planned for 1.16.0)
- [c/README.md](c/README.md), [c/libmcpb/README.md](c/libmcpb/README.md), [c/espressif/README.md](c/espressif/README.md), [c/unreal/README.md](c/unreal/README.md): the device side, the tunnel client in C, the ESP32 component, the Unreal plugin
- [node/packages/broker/docs/config.md](node/packages/broker/docs/config.md): every config key, default, and env var
- [CHANGELOG.md](CHANGELOG.md)

## Try it on Glama

[mcp-broker on Glama](https://glama.ai/mcp/servers/pandaGaume/mcp-broker): browse the server's tools, check its quality score, and test it online with [MCP Inspector](https://glama.ai/mcp/inspector) before installing.

## License

Apache-2.0. See [LICENSE](LICENSE).
