# Positioning

The one description of mcp-broker that every public surface repeats verbatim. Change it here first; `node/scripts/sync-versions.mjs --check` fails when a surface listed below says something else.

## Short

At most 100 characters. Used where space is counted: the GitHub repository description, the `.mcpb` manifest `description`, the MCP registry entry.

<!-- positioning:short -->
One MCP endpoint for agents and their harnesses: web pages, chat rooms, services, tools and devices.
<!-- /positioning:short -->

## Long

One sentence. Used as the npm `description`, the first sentence of the root README, and the website's meta description and hero line.

<!-- positioning:long -->
One MCP endpoint for agents and their harnesses: web pages, chat rooms, services, stdio tools and devices publish into named slots, and any MCP client reaches each one over Streamable HTTP, SSE, WebSocket or stdio, with identity, authorization and audit decided in one place.
<!-- /positioning:long -->

## Three proofs

Say these, in this order, wherever there is room for more than one sentence.

1. **One endpoint for the harness.** Claude Code, Claude Desktop, Codex or your own agent loop reaches every capability through one host and one port, a slot per capability at `/<slot>/mcp`. Providers arrive over WebSocket, as stdio children, as remote servers the broker dials, or as signed `.mcpb` bundles. Protocol 2026-07-28 (stateless, Events) is relayed over Streamable HTTP, so agents can meet in a shared slot, a chat room, each from its own harness, instead of one wrapping the other.
2. **The web page as an MCP server.** A browser tab publishes the tools it alone can run (its DOM, its canvas, its signed-in session) into a slot, and `@cyanmycelium/mcp-core/web` bridges WebMCP in both directions: a page's `document.modelContext` tools served to any MCP client, a server's tools offered to the browser's own agent.
3. **A decision point for what agents do.** OAuth 2.1 resource server, an identity per caller and per provider, authorization declared by the provider and decided by the broker, engineering limits and budgets, audited decisions and results, W3C trace propagation.

The range those three cover is shown by one example kept on purpose: the same slot names and tool schemas published by a C99 client on an ESP32 (7.4 KB of flash) and by an Unreal Engine 5 simulation, so an agent's calls do not change when a real device replaces a simulated one.

And one property that serves all of it: the broker documents and diagnoses itself over MCP, on the reserved `_broker` slot (`broker_guide`, `broker_diagnose`), so an agent can configure and debug it on its own.

## Where each text lives

| Surface | Text | Checked |
|---|---|---|
| `node/packages/broker/package.json` `description` | long | yes |
| `node/packages/broker/mcpb/manifest.json` `description` | short | yes |
| `node/packages/broker/server.json` `description` (MCP registry) | short | yes |
| `README.md`, first sentence after the title | long | yes |
| `docs/index.html` `<meta name="description">`, `.hero-sub` and JSON-LD `description` | long | yes |
| GitHub repository description | short | no, set by hand in the repository settings |
