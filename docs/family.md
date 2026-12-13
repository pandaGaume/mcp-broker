# MCP Broker family catalogue

Reviewed on **2026-12-08**. This catalogue covers nine complementary projects. The [JSON dictionary](family.json) contains the same entries, indexed by repository name, for agents and other tools.

The capabilities and connection modes below were reviewed against the linked README documentation. They describe documented integration, not runtime compatibility tests, deployment validation, or certification. Each provider needs the configuration, credentials, and policy required by its own documentation.

## Web search and API integration

| Project | Functions | Connection modes | Status and sources |
|---|---|---|---|
| [mcp-web](https://github.com/pandaGaume/mcp-web) | Web search through interchangeable providers, with ranked results, sources, citations, usage, and latency. | CLI over stdio by default; `--broker` uses the broker's `/providers` multiplex WebSocket endpoint; reusable `webSearchSlot` library with an application-supplied transport. | Documented. [README](https://github.com/pandaGaume/mcp-web/blob/main/README.md). |
| [mcp-open-api](https://github.com/pandaGaume/mcp-open-api) | Compile OpenAPI operations into MCP tools, validate a manifest with a human, then publish the signed manifest as API slots. | Library with `DirectTransport` on `/provider/<slot>`; `serve` CLI over multiplex `/providers`; `@cyanmycelium/mcp-open-api/plugin` through the broker's `plugins[]` configuration and loopback transport. | Documented. Publication requires a validated, signed manifest; the plugin needs a broker supporting deployment plugins. [README](https://github.com/pandaGaume/mcp-open-api/blob/main/README.md). |

## Persistent data, secrets, cache, and history

| Project | Functions | Connection modes | Status and sources |
|---|---|---|---|
| [mcp-persistence](https://github.com/pandaGaume/mcp-persistence) | Durable JSON documents, immutable revisions, and streamed binary artifacts. SQLite is the local default; configured PostgreSQL and MySQL document storage is documented. | Provider process connected through `MCP_PERSISTENCE_BROKER_URL`; reusable library; `--dev` embeds a broker. The README does not specify the provider's WebSocket transport variant. | **In development.** The default local store has one writer. Artifact bytes remain in the documented local artifact store. The separate binary-transfer HTTP listener is not an MCP endpoint. [README](https://github.com/pandaGaume/mcp-persistence/blob/main/README.md). |
| [mcp-vault](https://github.com/pandaGaume/mcp-vault) | Store and share keys and configuration through policy-controlled audiences, with end-to-end sealing and an OpenBao KVv2-compatible store. | Compose `VaultBehavior` with `DirectTransport` on `/provider/vault`, then declare its authorization contract to the broker. | Documented library assembly; requires the store and broker policy. [README](https://github.com/pandaGaume/mcp-vault/blob/main/README.md). |
| [mcp-cache](https://github.com/pandaGaume/mcp-cache) | Read, scan, write, and delete values by UNS identifier, with expiry and memory or Redis stores under the `cache.v1` contract. | Compose `CacheBehavior` with `DirectTransport` on `/provider/cache` and an authorization declaration. `CacheSlotStore` provides the remote client form. | Documented. Access is checked per UNS identifier. Redis support is a package in this repository. [README](https://github.com/pandaGaume/mcp-cache/blob/main/README.md). |
| [mcp-history](https://github.com/pandaGaume/mcp-history) | Browse and record series by UNS identifier; read raw, processed, or time-specific values using memory or SQLite stores under the `history.v1` contract. | Compose `HistoryBehavior` with `DirectTransport` on `/provider/history` and an authorization declaration. `HistorySlotStore` provides the remote client form. | Documented. The root README's introductory diagram still calls SQLite planned, but the [SQLite package README](https://github.com/pandaGaume/mcp-history/blob/main/packages/mcp-history-sqlite/README.md) documents its implementation. Other planned backends are not counted here. [Root README](https://github.com/pandaGaume/mcp-history/blob/main/README.md). |

## Shared identity, network discovery, and device access

| Project | Functions | Connection modes | Status and sources |
|---|---|---|---|
| [mcp-uns](https://github.com/pandaGaume/mcp-uns) | Parse and compare Unified Namespace identifiers and paths, build resource checks, and apply broker decisions through a common access guard. | Import the library into an existing provider; pass its `transport.broker` authority to `BrokerAccessGuard`. | **Library, not a standalone slot.** Its `openGuard` helper is for a bench without broker policy enforcement. [README](https://github.com/pandaGaume/mcp-uns/blob/main/README.md). |
| [mcp-network-discovery](https://github.com/pandaGaume/mcp-network-discovery) | Inspect interfaces and neighbors, discover permitted hosts and TCP ports, and obtain DNS, MAC vendor, service, SNMP, LLDP, and local DHCP information. | CLI with outbound `DirectTransport` on `/provider/network-discovery`; library APIs include `runProvider`, `NetworkDiscovery.call`, and `createNetworkServer` with an application-supplied transport. | Documented for Node.js 22 or later on Windows or Linux, using IPv4. Operator profiles bound active operations. The CLI opens no local HTTP server. [README](https://github.com/pandaGaume/mcp-network-discovery/blob/main/README.md). |
| [mcp-modbus](https://github.com/pandaGaume/mcp-modbus) | Portable C++ Modbus TCP/RTU service with read, batch-read, device-test, and endpoint-test operations. | A host application exposes the service through its MCP provider using `libmcpb`. | **Private repository; authorized access required.** [Restricted README](https://github.com/pandaGaume/mcp-modbus/blob/main/README.md). |

## Reading the dictionary

In [family.json](family.json), `role` distinguishes providers, shared libraries, and host services. `integration.modes` records only the modes supported by the cited documentation; `integration.notes` carries setup requirements and documentation limits. `visibility` identifies whether the source is public or requires repository access.
