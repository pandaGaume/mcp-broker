# Changelog

All notable changes to this repository are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the packages follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Packages are versioned and released independently:

| package | folder | tag series |
|---|---|---|
| `@cyanmycelium/mcp-broker` | `node/packages/broker` | `node-v*` |
| `@cyanmycelium/mcp-broker-provider` | `node/packages/provider` | `provider-v*` |

Entries below are grouped per release and marked **broker** or **provider** when
only one package is affected. `@cyanmycelium/mcp-core` ships from its own
repository; the changes it needed for this release are listed under
[Coordinated releases](#coordinated-releases).

---

## [Unreleased]

### Added

- **broker** Development authorization, `auth.dev` in the security file: static
  bearer tokens, one per caller, read from the environment variables the file
  names and bound to user, group, service or client subjects, in front of the
  same hierarchical policy as OAuth (roles, assignments, denies, `-32001`).
  A bench or a demo can now show a real policy deny without an authorization
  server. Tokens are accepted from loopback clients only (`IResolvedAuth.loopbackOnly`,
  refused with `401` before the token is read), so a broker bound to every
  interface for its LAN providers authenticates no remote client with one. Fails
  closed on a token in clear, an unset, short or shared token, a duplicate id,
  `auth.dev` in `config.json`, or `auth.dev` next to OAuth. Library:
  `WsTunnelBuilder.withDevAuth()`, `buildDevAuth`, `DevTokenValidator`,
  `resolveDevCallers`, `isLoopbackRequest`.
- **broker** (1.8.1) `auth.dev.networks`: where else than loopback a development token
  may come from. `"lan"` stands for every private and link-local range
  (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`,
  `fc00::/7`, `fe80::/10`), so a tablet or a second screen on a bench's network
  connects without its address being known in advance; CIDR networks narrow it.
  A network that would accept everyone (`0.0.0.0/0`, `::/0`) or does not parse
  stops the broker. Absent, loopback only, as in 1.8.0. Library:
  `IDevAuthOptions.networks`, `IResolvedAuth.clientNetworks`, `DevClientFilter`,
  `resolveDevNetworks`, `DEV_LAN_NETWORKS`.
- **broker** Optional bounded provider telemetry pipeline. The broker consumes
  `broker/telemetry` without broadcasting it to MCP clients, validates
  compact W3C-correlated spans, enriches them with the provider slot, queues
  them outside the control path, and exports OTLP/HTTP JSON in bounded batches.
  `WsTunnelBuilder.withTelemetry()` accepts a custom sink,
  `withOtlpHttpTelemetry()` supplies the built-in exporter, and
  `getTelemetryStats()` exposes accepted, exported and dropped counts. The CLI
  supports a `telemetry` config block plus
  `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`.
- **broker**, **provider**, **libmcpb** W3C version 00 trace context propagation
  through `params._meta.traceparent`, with allocation-free C parse and format
  helpers and TypeScript read, write and child-context helpers. Caller
  references and authorization audit events link the trace id while keeping
  their correlation id distinct.
- **provider** `transport.broker.span(span)` validates and emits one complete
  `broker/telemetry` notification.
- **broker** `startTestBroker({ telemetry: true })` captures exported spans in
  memory as `broker.spans`; `broker_diagnose` now reports telemetry counters,
  exporter failures and queue-full drops.
- **libmcpb** Allocation-free `mcpb_telemetry_encode()` wraps a caller-owned,
  pre-serialized span for dedicated or multiplexed provider transport. The
  complete wire, MCU, OTLP, backpressure and PDU security contract is in
  `docs/telemetry.md`.
- **broker** Providers can declare an authorization domain and have the broker
  decide for them. `broker/authorization/declare` (namespace, capabilities,
  resources with their native id and path, protected slots to confirm) is
  accepted only from a provider with its own identity, and refused whole when
  it would grant anything. Toward a declaring provider each request carries an
  opaque caller reference in `params._meta["io.cyanmycelium/caller"]`, valid on
  that slot while the request is pending; `broker/authorize` resolves it to
  the subjects the broker derived itself and returns one audited decision per
  check (`decisionId`, `effect`, `reason`, `policies`). The key is stripped from
  every client frame on every slot; calls through `_all` carry the caller of
  `_all`. New reasons: `undeclared-resource`, `undeclared-capability`,
  `no-policy`.
- **broker** Declared engineering limits are enforced through the decision.
  A resource's `limits` (`minValue`, `maxValue`, `allowedValues`,
  `destinations`; any other key, a wrong type, or `minValue > maxValue` refuses
  the declaration) come back with every allow on it: `effect:
  "allow-with-constraints"`, `obligations: { constraints }`, and `allowed:
  false`, so a provider reading `allowed` alone refuses rather than ignores
  them. The decision audit event carries `phase`, `effect` and `obligations`.
- **broker**, **provider** `broker/audit/result`: a provider reports the
  outcome of a decision (`decisionId`, `result`, `nativeStatus?`,
  `errorCode?`), and the broker writes it next to the decision in its audit
  (`phase: "result"`). Only the provider the decision was given to can report
  it, once; anything else is counted as unmatched. A declaration may list
  `resultsRequired` capabilities: their allowed decisions still unreported after
  `withAuthorizationResultTimeout()` (60 s) are reported by `broker_diagnose` as
  `decision-result-overdue`. `transport.broker.reportResult()` on the
  transports, `reportResult()` on the loopback handle, and `results` counters in
  `getAuthorityInfo()`.
- **broker** The caller reference's `correlationId` is the client's
  `X-Correlation-Id` when a Streamable HTTP or SSE client sent a usable one
  (`[A-Za-z0-9._:-]{1,128}`), so its logs and the broker audit share a key;
  otherwise the broker generates one, as before. Concurrent requests on one
  session each keep their own.
- **broker** Protected slots (`authorization.protectedSlots`): only the
  declarer's client identity may call one, only the configured principal may
  publish it, it never joins `_all`, and it is closed from startup.
- **broker** A security file (`securityFile`, `MCP_BROKER_SECURITY_FILE`)
  holding `auth`, a `providers` table and `authorization`, apart from the
  topology. Fails closed, never holds a secret in clear (`secretEnv`), refuses
  `auth` in both files. Its hash starts every `policyVersion`, shown by
  `broker_info`.
- **broker** `ProviderTableAuthenticator` and `WsTunnelBuilder.withProviderPrincipals()`:
  one secret and identity per provider. `withProtectedSlots()`,
  `withSecurityVersion()`, `withAuthorizeBatchLimit()`.
- **broker** `registerLoopbackProvider(name, transport, { principal })` returns
  a handle with `declare()` and `authorize()`.
- **broker** `broker_diagnose` reports an unconfirmed protected slot and domain
  capabilities no declaration covers.
- **broker** `@cyanmycelium/mcp-broker/testing`: `startTestBroker()` starts a
  real broker for tests in one call, with callers whose token is their name
  (`TestTokenValidator`), provider identities with generated secrets, a policy
  and protected slots. See `docs/testing.md`.
- **provider** `secret` (sent as `X-Provider-Token`) and `headers` options on
  `DirectTransport` and `MultiplexTransport`, for Node 22+. Until now a
  provider using these transports could not authenticate at all.
- **provider** `transport.broker.declare()` / `.authorize()` on
  `DirectTransport` and `MultiplexTransport`, `callerReferenceOf()`,
  `BrokerRequestError`, and `brokerRequestTimeoutMs` (off by default).

### Fixed

- **broker** A budget reservation on a resource with declared engineering
  limits is accepted: an `allow-with-constraints` decision reserves like an
  `allow`, and the grant carries `effect` and `obligations.constraints` for the
  provider to apply. 1.6.0 refused every constrained allow, so the physical
  resources could not be budgeted at all.
- **broker** A stuck call no longer locks a concurrency limit for good on a
  CLI broker. A rule may say `onTimeout: "release"` (right for reads) to free
  its slot at the request deadline; the default `"hold"` keeps it. The new
  `_broker` tool `broker_limits_release({ slot, requestId })`, behind
  `broker.limits.admin` and audited with the operator's identity, releases a
  held call; `broker_diagnose` reports calls held over a minute
  (`limits-calls-held`). Both tools are exempt from admission, so the way out
  stays open while a rule is saturated.
- **broker** A crashed broker restarts under a supervisor: with
  `staleLock: "pid-check"` (default) a lock whose process is gone from this
  host is taken over and logged; any doubt still refuses. Changing the rules
  no longer refuses startup: `onRulesChange: "migrate"` (default) keeps the
  counters of rules that still exist and drops those of removed ones.
- **broker** `rate` counters are no longer written to disk: a call that only
  moves them is admitted without a synchronous write. Reservations, `calls`
  quotas and held concurrency still are.
- **broker** Config loading fails closed. A config file that is designated
  (`MCP_BROKER_CONFIG`, or the path given to `loadBrokerConfig()`) but missing,
  or a config file that cannot be read, is not valid JSON, or is not a JSON
  object, now stops the CLI with exit code 1 and a message naming the file;
  `loadBrokerConfig()` throws the new `BrokerConfigError`. It used to log the
  error and start with an empty config, that is with authentication and
  authorization switched off. Finding no config file at all is unchanged.
- **broker** A request opened by a provider (a frame with both `id` and
  `method`: `sampling/createMessage`, `roots/list`, `elicitation/create`, ...)
  is answered at once with `-32601`, on the socket, envelope, loopback or
  upstream it came from, with its id unchanged. It used to be taken for a
  response, dropped, and left the provider waiting until its own timeout.
  `ping` is answered `{}`, the broker being the next hop. A response with an
  unknown id is still dropped and logged once per slot.

### Changed

- **provider** `IBudgetReservation` gains `effect` and `obligations`.
- **broker**, **provider** Require `@cyanmycelium/mcp-core` `^1.4.1`. The
  provider's peer range is unchanged. 1.4.1 fixes the Streamable HTTP endpoint
  behind every `/<slot>/mcp`: one GET stream per session, and a POST whose
  connection breaks is settled instead of left pending.
- **docs** One canonical description in `docs/positioning.md`, repeated by the
  npm `description`, the `.mcpb` manifest, the README and the website. npm and
  `.mcpb` `homepage` (and `documentation`) point to the website. The broker's
  `version` lifecycle script runs `node/scripts/sync-versions.mjs --write`, so a
  release rewrites the `.mcpb` manifest version and the website badges; the
  `ci-docs` workflow fails a pull request whose README, website or metadata
  contradict the package version, `MCPB_VERSION_STRING` or the canonical text.
  The two design briefs moved to `docs/design/` with a "not the reference"
  banner; the `consumer` package is marked planned; HOWTO.md is marked French.
- **docs** The website is readable by agents that cannot reach GitHub.
  `docs/agents/architecture.md` maps every layer to its specification and its
  source. `docs/guide/` holds the six `broker_guide` pages, generated from
  `broker.guides.ts`. `node/scripts/build-site.mjs --stage` mirrors the
  repository documents (AGENTS.md, the broker docs, `c/`, `python/`, `samples/`)
  at their paths with relative links rewritten, and writes `llms.txt`,
  `llms-full.txt`, `sitemap.xml` and `robots.txt`; the homepage gains a
  canonical URL, JSON-LD and links for agents. `npm run docs:sync` and
  `npm run docs:check` from `node/`.
- **broker** Listed in the official MCP registry as
  `io.github.pandaGaume/mcp-broker` (title "CyanMycelium MCP Broker"), from
  `node/packages/broker/server.json`: the npm package over stdio, bridged to
  `_all`. `package.json` gains `mcpName`; `release-node` publishes with GitHub
  OIDC after npm; `sync-versions.mjs` keeps the entry's versions, description,
  name and package in step with the package.

### Coordinated releases

- `@cyanmycelium/mcp-core` 1.4.0: every runtime operation of an adapter or a
  behavior (`readResourceAsync`, `executeToolAsync`, `getPromptAsync`,
  `completeAsync`) receives the request it serves as an optional last
  argument, `IMcpRequestContext` (`requestId`, `method`, `params._meta`
  frozen). This is how a provider reads the broker's caller reference
  (`request?.meta`). Adapters written without it are unchanged.

## [1.18.0] - 2026-12-16

Broker 1.18.0: browser origins are checked on WebSocket upgrades too. A page that
publishes from another origin than the broker's own loopback address now needs a
setting, see Security. The provider package remains at 0.6.0.

### Security

- **broker** Every WebSocket upgrade now checks `Origin`. A browser applies no
  same-origin policy to a WebSocket, so any page the operator's browser loaded
  could open `ws://<host>/<slot>` and drive a slot, or publish one through
  `/provider/<slot>` and `/providers`. A foreign origin is refused at the
  handshake with HTTP `403`, before any credential is examined. Clients follow
  `allowedOrigins`, as on the HTTP endpoints; a peer that sends no `Origin` is
  unchanged. A page this broker serves on loopback still publishes without
  configuration. **What may need a setting:** a page that publishes from another
  origin (a dev server on its own port, a reverse proxy, a mapped container port,
  a LAN address, a webview), a page that opens a raw client WebSocket, and a
  client that is not a browser but sends an `Origin` (Python's `websocket-client`
  does by default) must now have their origin in `allowedOrigins`. Never list
  `null`. A predicate given to `withAllowedOrigins` that throws, or answers
  anything but `true`, refuses instead of stopping the process.
- **broker** A request whose path is not valid percent-encoding (`GET /%zz/x`)
  stopped the process. It needed no credential, and a page of any site could
  send it. It is now a `404`, and a failure while handling one request answers
  `500` without touching the others.

### Added

- **deploy** [`deploy/cloudflare`](deploy/cloudflare/README.md): one broker in a
  single Cloudflare Container, behind a Worker that checks signed tickets for
  pages, agents and operations, and adds the provider secret a browser cannot
  send. `npm run check` drives a deployed broker with many pages and agents,
  through a silence and through a restart.

### Fixed

- **broker** The Docker image starts again. It stopped at once with
  `Cannot find package 're2js'`: npm installs that dependency beside the broker
  package, a folder the runtime stage did not copy.
- **broker** `notifications/progress` reaches only the client whose request it
  belongs to, over every transport. In a session (Streamable HTTP, WebSocket,
  SSE, stdio, in process) it was broadcast to every client of the slot with the
  token its sender chose, so two agents on one page using the same
  `progressToken` took each other's progress for their own. The provider now
  receives a token of the broker's (a string) naming the request, as stateless
  requests already did, and the client gets its own back. Progress of a settled
  request is dropped, unless it was answered with a task. Batch items and tokens
  the broker did not give are still broadcast.
- **broker** An answer a provider sends late, after the broker restarted, no
  longer reaches another client. Request ids started over at `brk-1` with each
  broker, so a page that reconnected and finished a call of the previous broker
  could answer a request of the new one that had the same number. Ids are now
  `brk-<epoch>-<n>`, the epoch drawn at random by each broker, as they already
  were with execution limits on. A provider must echo the id verbatim, as
  before; one that stores it needs room for about 50 characters.

## [1.17.1] - 2026-12-15

Broker 1.17.1: a security correction, upgrading is recommended. One request could
stop the process in 1.17.0; earlier versions were not tested. The provider
package remains at 0.6.0.

### Security

- **broker** One request could stop the broker process. A frame nesting
  thousands of lists or objects was parsed and registered as pending, then
  failed to serialize; at the request deadline (60 s by default), the
  broker answered it a second time on an HTTP response already sent, an uncaught
  `ERR_HTTP_HEADERS_SENT`. Any client able to open a session could do it, and
  a provider could cause a similar failure on `/providers`. Frames nested beyond
  512 levels are now refused on every transport, with `-32600` for a request
  and `-32603` for the caller of a provider that answers one. A request is also
  serialized before it is registered.

### Fixed

- **broker** Slots nobody uses are forgotten after `slotRetentionMs`
  (`MCP_BROKER_SLOT_RETENTION_MS`, `withSlotRetention()`, 10 minutes by default,
  `0` to keep the former behavior). A slot was created by the first client or
  provider that named it and stayed until the broker stopped. A slot with a
  provider, a configured upstream, a client, a session, a subscription or a pending
  request is never forgotten. An HTTP session its client abandoned without
  `DELETE` still counts as a client. `providers_list` stops listing a
  forgotten slot.
- **broker** A provider that takes a slot after all its earlier clients have
  left is no longer greeted with the last `initialize` of one of them.

## [1.17.0] - 2026-12-13

Broker 1.17.0: opt-in broker self-observability, OTLP receipt accounting,
Events delivery authorization and read-only bootstrap tool metadata. The
provider package remains at 0.6.0 and is versioned independently.

### Added

- **broker** Observe the broker's own request lifecycle through the existing
  bounded OTLP/HTTP JSON pipeline. Enable `telemetry.brokerRequests`, or pass
  `brokerRequests` to `withOtlpHttpTelemetry()` / `withTelemetry()`. Spans
  distinguish replies, JSON-RPC/tool errors, authorization and admission
  refusals, cancellation, timeout, disconnect and unavailable providers.
  Long-lived Events/listen streams have separate counters. `_broker` and
  `opentelemetry` are excluded; operators can exclude their own observation
  and storage slots to prevent feedback.
- **broker** Export bounded process and broker-state metrics without an SDK
  dependency: RSS, heap, cumulative CPU time, uptime, event-loop delay,
  providers, clients, sessions, pending calls and request/export counters.
  Configure `telemetry.runtimeMetrics` or `withBrokerRuntimeTelemetry()`.
  Metrics have a separate endpoint and headers, including
  `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` and
  `OTEL_EXPORTER_OTLP_METRICS_HEADERS`; `OTEL_EXPORTER_OTLP_HEADERS` is the
  explicit common fallback. There is one runtime export in flight and no
  retry backlog. Broker request traces and runtime metrics share their default
  service identity when both are enabled.
- **broker** An accepted provider audit-result report can emit a distinct
  `mcp.broker.audit.result` observation, labelled `provider-reported` and
  correlated by known decision/trace identifiers. This records the
  authenticated provider's declaration, not independently verified business
  success. Invalid, duplicate and wrong-provider reports create no such
  observation; arguments, subject ids and native payload text are not copied.
- **broker** `broker_diagnose` exposes separate `requestTelemetry`,
  `runtimeTelemetry` and trace-export `telemetry` snapshots. See
  [telemetry](docs/telemetry.md) for configuration, exclusions, sampling and
  acknowledgement semantics.

### Security

- **broker** Require `mcp.events.read` when delivering the five
  `notifications/events/*` methods, as well as when opening the stream.
  Revoking the slot grant now prevents further delivery on an already-open
  Events stream. This fixes the missing notification classification; it does
  not add a policy hot-reload API or grant access to any caller.

### Fixed

- **broker** The built-in OTLP/HTTP JSON exporters validate bounded JSON
  acknowledgements and partial-success counts. `exported` counts spans
  accepted by the receiver; `rejectedByExporter` counts explicit rejections.
  Missing, malformed or non-JSON responses no longer count as acceptance.
  Export errors omit the collector response body. Local discard after a
  failed exchange remains distinct from known remote rejection.
- **broker** Export deadlines do not let an uncooperative fetch or response
  reader accumulate additional in-flight operations. Instrumentation stays
  outside the MCP control path. Existing custom exporters remain compatible:
  a legacy `void` return accepts its batch locally; an exporter can instead
  return validated `{ accepted, rejected }` counts. Neither local queue
  admission nor collector receipt establishes application execution success.
- **broker** Mark only `broker_info`, `providers_list`, `provider_status`,
  `broker_guide` and `broker_diagnose` with `annotations.readOnlyHint: true`,
  so hosts can recognize bootstrap introspection as reads. Administrative
  declaration withdrawal and limit release remain unmarked. These hints do
  not replace broker authorization or change the tools' behavior.

### Documentation and discovery

- Add a reviewed MCP family catalogue and JSON capability dictionary, with
  source links and explicit documentation/visibility limits. It is not a
  runtime registry or a compatibility certification.
- Add Cline installation guidance and agent-plugin/Cursor MCP metadata, plus
  links to the Mission Control proof and Glama listing. These files do not
  install a package or publish a release by themselves.

## [provider 0.6.0] - 2026-12-07

Provider 0.6.0: reading the caller broker 1.16.0 discloses. The broker is
unchanged at 1.16.0; its development dependency on the provider moves to
`^0.6.0`, for its tests.

### Added

- **provider** `callerSubjectOf(meta)`, next to `callerReferenceOf()`: reads the
  caller the broker disclosed under an operator rule (broker 1.16.0,
  `authorization.callerDisclosure`) out of a request's `params._meta`, as
  `{ ids, disclosure, correlationId, traceId? }`. `undefined` when nothing was
  disclosed; empty `ids` when the broker attests an anonymous caller. A
  malformed value is refused whole. Exported with its type, `ICallerSubject`.

## [1.16.0] - 2026-12-05

Broker 1.16.0: caller disclosure under operator rules, and the `_all`
aggregate deprecated. The provider is unchanged at 0.5.0.

### Added

- **broker** Caller disclosure, `authorization.callerDisclosure` in the security
  file (`WsTunnelBuilder.withCallerDisclosure()`, `startTestBroker({
  callerDisclosure })`). An operator rule names a provider identity and its
  slots, or a declared upstream; each client request relayed there carries the
  caller's subject ids in `params._meta["io.cyanmycelium/caller"].subject`
  (`user`, `service`, `client` by default, `group` only when listed) and the
  rule's id in `disclosure`, with or without a declared domain. Every
  disclosure writes a `phase: "disclosure"` audit event, whatever
  `audit.logAllowed` says. Requests the broker makes for itself or for several
  clients (handshake replay, shared subscriptions, `_all`'s own listings) carry
  no subject. `broker_info` and `broker://authority` list the rules with their
  counters; `broker_diagnose` adds `disclosure-withheld`,
  `disclosure-provider-absent` and `disclosure-without-client-auth`. Invalid
  rules stop the start. Contract and rules: `docs/caller-disclosure.md`.
- **broker** `IInternalClient.send(message, principal, origin)`: `origin:
  "broker"` marks a request an embedder makes for itself, never disclosed.

### Deprecated

- **broker** The `_all` aggregate. It keeps working in 1.x; 2.0 disables it by
  default, and a later major removes it. Clients connect to each provider's own
  slot, one host entry per slot (`/<slot>/mcp`), and follow which slots exist
  through `_broker` (`providers_list`, or `resources/subscribe` on
  `broker://providers`). Signals: `_all`'s `initialize` result carries
  `instructions` announcing the deprecation, the first client request on `_all`
  is logged once, the CLI warns at start when `MCP_BROKER_STDIO_PROVIDER` is
  `_all`, and `broker_diagnose` reports `aggregate-deprecated` while the bridge
  targets `_all` or a client is on it. The `aggregate` opt-in (transport option,
  config key, registration frame) is deprecated with it. The membership rules
  `aggregate-empty` and `aggregate-missing-live-slots` now only run while `_all`
  is in use, and `stdio-bridge-target-unreachable` no longer recommends `_all`:
  it is an `info` while the bridged slot waits for its provider. Why:
  [docs/design/all-deprecation.md](docs/design/all-deprecation.md) (in French).

## [1.15.0] - 2026-11-24

Broker 1.15.0: protocol 2026-07-28 (stateless) is relayed over Streamable HTTP,
with the MCP Events extension. The provider is unchanged at 0.5.0.

### Added

- **broker** Protocol 2026-07-28 (stateless) over Streamable HTTP. A
  `POST /<slot>/mcp` without `Mcp-Session-Id` whose request carries its
  revision in `params._meta` is relayed as one stateless request; sessions
  opened by `initialize` keep working at the same URL. On the first such
  request after a provider attaches, the broker probes it with a
  `server/discover` of its own (5 s). A provider that speaks the revision
  (mcp-core 1.6 or later) gets each request as it is, and its tagged
  notifications come back to the request's response: MRTR,
  `subscriptions/listen` and the Events extension (`events/list`,
  `events/poll`, `events/stream`) cross the broker. A handshake-only provider
  is relayed in a session the broker opens with it: the stateless `_meta` is
  removed, the answer is completed (`resultType`, `ttlMs: 0`,
  `cacheScope: "private"`, `serverInfo`, `-32602` for a resource not found),
  and the broker answers `server/discover` and `subscriptions/listen` itself,
  the listen's resource updates going through the shared subscription
  registry. Whatever the provider speaks, a request carrying `logLevel` gets
  the provider's `notifications/message` at that level or above on its
  response (a log names no request, so every such request pending on the slot
  gets it; a handshake-only provider's own session level is a floor), and its
  `notifications/progress` come back on its response only: the provider
  receives a `progressToken` of the broker's naming the request, and the
  client gets its own back. A slot with no provider answers discovery, the lists and the
  listen, and announces `list_changed` when the provider attaches. Methods the
  revision removed answer `-32601` (HTTP 404). Listens and event streams have
  no request deadline, are withdrawn at the provider when the client closes
  them, and are answered when the broker stops. `server/discover` and
  `subscriptions/listen` need no capability; `events/list`, `events/poll` and
  `events/stream` need `mcp.events.read`.

### Changed

- **broker** A dual-era client over Streamable HTTP (Claude Code 2.1.292 and
  later, mcp-core `protocol: "auto"`) now stays on protocol 2026-07-28 instead
  of falling back to `initialize`. `server/discover` is still answered
  `-32601` on the session transports (stdio bridge, WebSocket, SSE, an
  `initialize` session), where hosts keep falling back.

## [1.14.0] - 2026-11-17

Broker 1.14.0: connection by slot is the primary path, `_all` is frozen, unknown
request methods are refused by default, and the broker runs on mcp-core 1.6.0.
The provider is unchanged (0.5.0).
It also carries the 1.13.0 changes below, which were never published on their own.

### Added

- **broker** MCP Apps (`io.modelcontextprotocol/ui`) through `_all`: tools lose
  `_meta.ui`, and app-only tools (`visibility` without `"model"`) are left
  out. `_all` serves no resources, so the `ui://` view a tool points at could
  never be read through it. A tool keeps its full UI on its own slot.
- **broker** Machine clients, as the MCP extension
  `io.modelcontextprotocol/oauth-client-credentials` describes them, are
  documented and tested: a `client_credentials` token is validated like any
  other and authorized through its `client:<client_id>` subject
  (`subjectMapping.clientClaim` for servers that use `azp`). No code change was
  needed.

### Fixed

- **broker** The MCP Skills extension methods (`io.modelcontextprotocol/skills`)
  are authorized. `skills/list`, `skills/get` and `resources/directory/read`
  were unclassified, and an unclassified method is never refused, so a
  provider implementing the extension let any caller enumerate its skills and
  list its directories with authorization on. They now need
  `mcp.resources.read` like the file reads they lead to, and
  `broker.providers.read` on `_broker`.

### Changed

- **broker** Connection by slot is the primary path, and `_all` is frozen. A
  slot with no provider now answers `initialize` itself (the client's
  revision, `listChanged` capabilities, the slot's name as the server's), lists
  nothing, answers `ping`; when the provider attaches, the broker handshakes it
  with the last client `initialize` and sends `tools`, `prompts` and
  `resources` `list_changed` to the slot's clients. A stdio host pinned to a real
  slot therefore no longer fails at startup; `MCP_BROKER_STDIO_PROVIDER=_all` is
  no longer required. Calls still fail until the provider is there. `_all` keeps
  tools and prompts and takes no MCP extension.
- **broker** `server/discover`, the probe of protocol 2026-07-28 hosts (Claude
  Code 2.1.292 and later), is answered `-32601` on every slot, so they fall back
  to `initialize` until the broker relays stateless requests.
- **broker** **Breaking for deployments with authorization on:** an unknown
  request method is refused by default. A request the broker does not classify
  (a provider's own method, an MCP extension such as `tasks/get`) used to need
  no capability at all, so every new method was open until someone added it to
  the table. It now needs `mcp.unclassified-method`, which nothing grants
  unless the operator writes it. Classify such a method with
  `auth.methodCapabilities` (`{ "acme/calibrate": "acme.calibrate" }`);
  built-in methods cannot be reclassified. `initialize`, `server/discover`
  (the probe hosts on protocol 2026-07-28 send first), `ping`,
  `resources/unsubscribe`, responses and unknown notifications stay free.
  `logging/setLevel`, unclassified until now, needs `mcp.logging.configure`.
- **broker** The capability classifier is now the `RequiredCapabilityResolver`
  (`resolve()` instead of `classify()`, `IRequiredCapabilityResolver`,
  `IRequiredCapability`), and `IPolicyAuthorization.capabilityClassifier` is
  `capabilityResolver`. `ConfiguredCapabilityClassifier`,
  `ICapabilityClassifier` and `authorizationWithEngine({ capabilityClassifier })`
  still work, deprecated, until the next major version.

### Coordinated releases

- `@cyanmycelium/mcp-core` 1.6.0 (extensions, protocol 2026-07-28 beside the
  handshake revisions, MCP Apps, Events): the broker depends on `^1.6.0`. The
  provider's peer range is unchanged; only its development dependency moves.
  The broker's Streamable HTTP endpoint passes `statelessProtocolVersions: []`:
  its relay assumes a session opened by `initialize`, so a session-less
  2026-07-28 POST is refused as before, and a dual-era client (mcp-core
  `protocol: "auto"`, Claude Code) falls back to `initialize`, until the broker
  relays stateless requests.

## [1.13.0] - 2026-11-15

Broker 1.13.0 and provider 0.5.0: UNS domains (E7, E8 of the mcp-scada broker evolution brief).

The broker 1.13.0 was never published to npm: its changes first ship in 1.14.0.
The provider 0.5.0 was published.

### Added

- **broker** One domain, one owner per subtree. A domain is a capability
  vocabulary, not a place: several identities may now declare it, each on its
  own UNS subtree (a historian per site, `/production/site1` and
  `/production/site2`). A subtree that contains, or lies inside, another
  identity's is refused, naming that owner (`namespace "<n>" overlaps "<m>",
  owned by provider "<id>"`), since one resource would have two decision
  makers. Every owner of a domain declares the same `capabilities` and
  `resultsRequired` (`capability vocabulary differs from the domain's`
  otherwise), so a role holds on the whole domain. `broker/authorize` stays
  bounded to the asking provider's subtree.
- **broker** `authorization.domains` in the security file
  (`{ "<domain>": [{ "owner", "namespace" }] }`, `withDomains()`, and
  `domains` in `startTestBroker`): fixes a domain's owners from startup, so no
  provider can race for it. A listed domain may only be declared by its listed
  identities, each on its subtree or below; overlapping subtrees of two owners,
  an owner missing from the providers table, or no provider authentication
  stop the broker at start. Unlisted domains keep first come, first served. It
  only restricts, and grants no caller anything.
- **broker** `broker://domains` on `_broker`: each domain, its vocabulary and,
  for every subtree, its owner, slot, `declared`, `configured` and `connected`.
  A reader sees only the subtrees the policy grants it one of the domain's
  capabilities on, or all of them with `broker.authorization.admin`.
  `broker_info` and `broker://authority` carry the unfiltered `domains` list.
- **broker** Withdrawing an authorization declaration. A provider sends
  `broker/authorization/withdraw`, with no parameter, to drop the declaration it
  made on its own slot: at a clean shutdown, or before another identity takes
  the domain over. It frees every subtree the slot owned, including domains it
  replaced earlier (`domains` in the answer); caller references of the slot are dropped; `policyVersion`
  moves on. Idempotent (`withdrawn: false`). An operator withdraws the
  declarations of a provider that is gone with `broker_declaration_withdraw({
  principal, slot? })` on `_broker`, which needs `broker.authorization.admin`.
  Both are written to the authorization audit stream (`phase: "withdraw"`,
  `withdrawnBy`, the provider's or the operator's subjects). A disconnection
  still withdraws nothing, so a network cut cannot hand a domain over;
  `broker_diagnose` reports a declaring provider offline past
  `withDeclarationOfflineThreshold()` (5 min by default) as
  `declaration-owner-offline`, with the withdrawal as the fix. Protected slots
  stay closed in every case: they belong to the security file. Library:
  `BROKER_WITHDRAW_METHOD`, `ILoopbackProviderHandle.withdraw()`,
  `WsTunnel.withdrawDeclarations()`.
- **provider** `BrokerClient.withdraw()` (`transport.broker.withdraw()`) sends
  `broker/authorization/withdraw` and resolves with `IDeclarationWithdrawn`.

### Changed

- **broker** A declaration that collides with another owner of its domain is
  refused with `namespace "<n>" overlaps "<m>", owned by provider "<id>"`
  instead of `a domain has one owner`, which only an overlap now produces.
- **broker** Development dependency on `@cyanmycelium/mcp-broker-provider`
  `^0.5.0`. Publish the provider first.

## [1.12.0] - 2026-11-15

### Added

- **broker** `notifications/cancelled` is translated. The broker renumbers
  every request, so a client's `requestId` named an id the provider never saw
  and a cancellation did nothing. It is now matched against the requests that
  same client has pending on the slot and rewritten to the broker id; the
  pending entry is settled at once (no answer, no timeout error) and its caller
  reference released. On `_all`, the routed call is withdrawn from the
  provider under the aggregate session's own id. Execution limits treat a
  cancellation like a deadline: rules with `onTimeout: "release"` free their
  slot, the others wait for a late answer or an operator (audit action
  `cancel`). A late answer to a cancelled request is dropped without the
  unmatched-id warning.

### Security

- **broker** A cancellation that matches none of the sender's own pending
  requests is dropped instead of relayed. Broker ids are sequential, so
  relaying it as is would have let one client cancel another client's call on
  a shared slot once providers honor `notifications/cancelled` (mcp-core 1.5.0
  does).

### Changed

- The broker and the provider move to `@cyanmycelium/mcp-core` 1.5.0. The
  broker's own `_broker` slot now honors cancellation too.

### Coordinated releases

- `@cyanmycelium/mcp-core` 1.5.0: `notifications/cancelled` on both ends.
  `McpClient` calls take `{ signal }`, and a server aborts
  `IMcpRequestContext.signal` and sends no answer for a cancelled request.
  Through the broker this needs the translation above.

## [1.11.0] - 2026-11-06

### Added

- **broker** Opt-in IPv4 mDNS/DNS-SD discovery on explicitly selected interfaces,
  configured with `mdns` or `WsTunnelBuilder.withMdns()`. The private
  `_mcp-broker._tcp.local.` convention publishes only an introspection entry
  point, protocol metadata and an optional configured proxy origin. Effective
  paths and proxy prefixes are respected; no provider inventory, credentials
  or software version is announced. Normal activation requires client auth
  and HTTPS; insecure development announcements require a separate explicit
  option. Announcement failures close the new listener, and shutdown withdraws
  the service. Includes unit tests and an explicitly enabled real-LAN test
  covering the legacy unicast query used by mcp-network-discovery.
- **broker** Repository `HOWTO.md`: openGuard development, auth.dev policy
  testing, production OAuth configuration, and the discovery trust boundary.

### Security

- **broker** Require `re2js` 2.8.7 or later to fix the quadratic-time lookbehind
  matching denial of service reported as GHSA-gg6h-894w-4m9c.

## [broker 1.7.0] - 2026-10-05

### Added

- **broker** Declarations are scoped to `(provider identity, slot)`. One identity can publish several governed domains without replacing sibling declarations. Limits, budgets, result promises and caller references use the originating slot. Domain ownership remains reserved for the broker's lifetime. Authority snapshots and authorization audits include slot and domain.
- **broker** Engineering limits by resource path pattern, with named segments and full-segment RE2 `where` expressions. Every applicable concrete, provider and operator rule is intersected for authorization and budget reservations; impossible intersections deny with `empty-limits`.
- **broker** `authorization.resourceLimits` in the security file and `withResourceLimits()` for embedded deployments. Audit `limitSources`, live `broker://authority` and `broker_info.authority` snapshots, and bounded diagnostics for empty intersections and invalid RE2 declarations.
- **provider** Declaration types accept `{ resourcePattern, where?, limits? }` alongside concrete resources. Test brokers accept `policy.resourceLimits`; a benchmark measures 1,000 indexed and overlapping patterns.

### Changed

- **broker** Configured origin expressions and embedded `RegExp` origin rules use `re2js`. Unsupported backreferences, lookarounds or flags now refuse startup, rather than evaluating with V8 or ignoring an invalid configuration.


## [1.4.0] - 2026-09-30

### Added

- **broker** `resources/subscribe` and `resources/unsubscribe`, on every slot
  except `_all` and over every client transport. The broker owns the reference
  count: N clients on one URI cost the provider one upstream subscribe, and the
  last one leaving sends one unsubscribe. Operations on one URI are serialized.
  Subscriptions are released on WebSocket close, SSE close, `DELETE`, stdio
  close, in-process client (`openInternalClient()`) close and broker stop, and restored when a provider reconnects (after a
  replayed `initialize`), each subscriber then getting one update.
- **broker** `_broker` emits `notifications/resources/updated` on
  `broker://providers` and `broker://providers/<name>` when a slot appears, a
  provider attaches or detaches, or a slot joins or leaves `_all`
  (`IBrokerContext.onProvidersChanged`). Counters never notify.
- **broker** `resourceSubscriptions` config key (`maxSubscriptionsPerClient`,
  `maxSubscriptionsPerSlot`, `maxResourceUriLength`), the matching
  `MCP_BROKER_MAX_*` env vars and `WsTunnelBuilder.withResourceSubscriptionLimits()`.
  `provider_status` reports `resourceSubscriptionCount`.
- **broker** `ResourceSubscriptionRegistry` is exported for embedders.

### Changed

- **broker** `notifications/resources/updated` from a provider is no longer
  broadcast to the slot: only sessions subscribed to that exact URI receive it,
  after a per-recipient policy check. One without a usable `params.uri` is
  dropped and logged.
- **broker** Authorization classifies `resources/subscribe` and
  `resources/templates/list` as `mcp.resources.read` (`broker.providers.read`
  on `_broker`). `resources/templates/list` was unclassified and so never
  checked. `resources/unsubscribe` stays unclassified on purpose.
- **broker, provider** `@cyanmycelium/mcp-core` `^1.3.0`.

### Fixed

- **broker** `broker://providers` and `broker://info` served the snapshot cached
  at their first read forever. Reads are live now.

### Coordinated releases

- `@cyanmycelium/mcp-core` 1.3.0: `resources/subscribe`, `resources/unsubscribe`,
  `prompts/list`, `prompts/get`, `completion/complete` and `logging/setLevel`
  in `McpServer`, all in the spec since `2024-11-05` and all answered `-32601`
  until now; behaviors report changes through `onResourceUpdated`,
  `onResourcesListChanged` and `onPromptsChanged`, and `McpBehavior` finally
  forwards its adapter's change events; a spec-coverage test fails on any spec
  method left unanswered without a declared reason.

## [1.3.4] - 2026-09-21

### Changed

- **broker, provider** `@cyanmycelium/mcp-core` `^1.2.1`: a grammar carries a
  `phrases` section (keyed sentences with `{holes}`, filled by
  `grammar.phrase`), `loadGrammarDirectory({ referenceLocale })` checks that
  every locale of a slot carries the same phrases (keys and holes; only
  directories that have phrases are asked for the reference file, 1.2.1),
  and a server hands each session the phrases of its wording as the resource
  `grammar://phrases`. Nothing changes on the wire for the broker's own tools;
  a slot behind the tunnel may now give a page or a voice its sentences in
  the language the session announced. The provider's peer range
  (`>=0.7.0 <2.0.0`) is unchanged.

## [1.3.3] - 2026-09-21

### Changed

- **broker, provider** `@cyanmycelium/mcp-core` `^1.1.0`: a grammar can carry
  the server's own words (`server.description`, `server.instructions`, used
  when the initializer sets none), the `initialize` result names the matched
  wording in `_meta.grammar`, and `loadGrammarDirectory` (`mcp-core/node`)
  reads a directory of `<agent>/<locale>.json` files composed over
  `default/<locale>`, checked against the surface they describe;
  `withWordingRule` on the server builder keeps every tool's and resource's
  words in one place. Nothing changes on the wire for the broker's own tools;
  a slot behind the tunnel may now describe itself from files only. The
  provider's peer range (`>=0.7.0 <2.0.0`) is unchanged.

## [1.3.2] - 2026-09-14

### Added

- **broker** `providers_list` and `provider_status` entries carry the
  provider's side, not only the slot's callers: `aggregate` (in `_all` right
  now), `connectedSince` (ISO-8601, when the provider now serving the slot
  attached; `null` while nothing serves it) and `connectedForMs`. The three
  counts were being read as "the board is connected but everything is zero":
  they count the slot's callers, and the descriptions now say so in every
  grammar. Same fields on `IBrokerProviderInfo` for the library.
- **docs** How to run the broker of a checkout, from `node/packages/broker`
  with `npm start` and a local `.mcp-broker/config.json`, referenced from
  the C folder, the ESP-IDF README and the root quick start: the samples,
  the roundtrip and the soak target that broker.

- **c** A new `c/` folder, the device side of the tunnel in C99. `libmcpb`
  (moved from the CyanMycelium repository, now 0.2.0) gains the `_all` opt-in
  (`aggregate`, sending `notifications/register` as the first frame after
  every connection) and link events that carry the peer's refusal: the
  WebSocket close code and reason (a broker `1008` names the mismatch or the
  policy), and the HTTP status of a refused handshake. A host port for Linux,
  macOS and Windows, a transport-only sample provider (`host-provider`), and a
  roundtrip test that drives the Node broker: own slot, `_all`, broker kill
  and restart. Not published anywhere; consumed from the repository. See
  [`c/README.md`](c/README.md).
- **c** `c/espressif/`: the ESP-IDF component `mcpb_esp` (libmcpb on esp-tls
  and lwip, TLS through the certificate bundle, one FreeRTOS task, link
  events on the default `esp_event` loop, an outbox for messages from other
  tasks, sizes in Kconfig) and a Wi-Fi sample project serving the same `echo`
  tool as the host sample. Built for the ESP32-S3 in CI with the official
  IDF 6.0 image; 7.4 KB of flash code and 13 KB of RAM with the defaults.
  Validated on an Arduino Nano ESP32 against the 1.3.0 broker: own slot,
  `_all`, broker kill and restart, slot takeover after a reboot.
- **c** `c/unreal/`: the `McpBroker` Unreal Engine 5 plugin, on the same
  libmcpb compiled from its single copy (one-line wrappers, UBT compiles them
  as C) and a port over `ISocketSubsystem` / `FSocket` (`c/ports/unreal`).
  `UMcpBrokerSubsystem`: one multiplexed socket per game instance for every
  slot the process publishes, a worker thread around libmcpb, handlers and
  link events on the game thread, `Send` from any thread. A host project with
  no content runs two `echo` slots on the engine's Entry map. Built and run
  on UE 5.7 against the broker: both slots served, `_all` per slot. libmcpb
  gains `MCPB_API` (`MCPB_BUILD_DLL` / `MCPB_USE_DLL`) for a build that calls
  it across shared-library boundaries; empty everywhere else.
- **c** `c/unreal`: wss:// from the `McpBroker` plugin. `bTls` stacks the
  TLS port on the socket port, compiled against the OpenSSL the engine ships;
  the engine's root certificates and the project's pinned keys come from the
  SSL module's certificate manager, put on the port's context the way the
  engine's HTTP module does for libcurl; `CaPem` adds a private CA. A refused
  certificate reaches `OnLinkEvent` with the port's own words in `Detail`.
  The TLS port itself now keeps a context's verify callback when it forces
  `SSL_VERIFY_PEER` per connection, which is where that pinning hook lives.
  Run on UE 5.7 against the broker on HTTPS, accepted with the CA and
  refused without.
- **c** libmcpb 0.4.0: TLS for the ports that only move bytes.
  `c/ports/tls-openssl` is a port over another port: OpenSSL driven through
  memory BIOs, so it never sees a socket and stacks on the host port today
  and on the Unreal port next. It verifies the chain against a CA PEM given
  to it (the private CA of a broker on a LAN, the usual case) or the
  platform's store, and the name (DNS or IP literal, SNI for names); there
  is no option to skip either. `MCPB_ERR_TLS` is the new code a port returns
  when the handshake or the certificate is what failed, so a wrong
  certificate no longer reads as `transport failure`. `host-provider --tls
  [--ca FILE]`, a wss:// phase in the roundtrip against the broker on HTTPS
  (accepted through the CA, refused in words without it), 42 checks against
  an in-process OpenSSL server, OpenSSL required in CI. On ESP-IDF, `ca_pem`
  on the port and the component config trusts a private CA instead of the
  bundle, and the sample embeds `main/certs/ca.pem` when told to.
- **c** libmcpb 0.3.0: the multiplexed `/providers` endpoint (`mcpb_mux.h`),
  several slots on one socket with the tunnel envelope, one registration per
  slot at every connection, `aggregate` per slot, and a `SLOT_REFUSED` event
  when the broker refuses one (code and message carried). Opt-in at build
  time (`MCPB_ENABLE_MUX`, CMake `MCPB_MUX`, `make MUX=1`, Kconfig
  `MCPB_ESP_MULTIPLEX`): off, its two files are not compiled and a
  one-provider firmware carries none of it; on Xtensa they weigh 3.4 KB.
  The dedicated path now goes through the same open hook. `host-provider
  --multiplex` and a roundtrip phase cover it against the Node broker; 37
  new checks cover the envelope codec and the slot table.
- **c** libmcpb 0.2.1: the receive path is resumable. A poll timeout that
  fell inside a frame used to forget the bytes already consumed, and the next
  poll parsed a "header" out of the middle of the JSON (`rsv bits set, header
  7B 22`), dropping a healthy link every few minutes on an ESP32 over a weak
  Wi-Fi link with power save on. Found by the `detail` field below, on the
  first evening of soak. The frame in progress now lives in `mcpb_ws_t`; 11
  new checks pause the fake link inside the header, the extended length, the
  payload and a ping.
- **c** `mcpb_event_t.detail`: the library's own account when it is the one
  that refused, with the frame rule that fired and the two header bytes it
  read (`rsv bits set, header C1 02`), an imposed extension, a bad handshake
  (`HTTP 401`). "protocol violation" alone named nothing; one was seen on the
  board and could not be explained without the bytes.

### Fixed

- **c** libmcpb 0.4.1: a provider waiting for its next reconnection attempt
  no longer spins. `mcpb_provider_poll` returned `MCPB_ERR_TIMEOUT` at once
  in that state, whatever its timeout, so every caller's loop ran flat out
  between two attempts (up to 30 s each): on the ESP32 that starved the idle
  task and tripped the task watchdog (`IDLE0 did not reset the watchdog`,
  backtrace in `mcpb_provider_poll`), on a host or in Unreal it burned a
  core while the broker was down. The port gains an optional seventh
  function, `sleep_ms`, and the poll waits through it, bounded by its
  timeout and by the moment the attempt is due; the host, ESP-IDF, Unreal
  and TLS ports fill it in. A port without it keeps the old behaviour and
  `mcpb_port.h` says so. Seven bench checks pin the wait down.
- **broker** Not a leak, measured: `scripts/leak-probe.mjs` drives the soak's
  round in-process under a forced GC and counts the broker's collections.
  Live heap after 2000 rounds: 12.3 MB before and after (21 bytes per
  round), no Map or Set grows; the RSS the soak reports moves with V8's
  heap sizing, up and down, not with the round count.

## [1.3.1] - 2026-09-13

### Fixed

- **broker** `broker_diagnose` on the CLI's own broker skipped the
  `aggregate-empty` and `aggregate-missing-live-slots` checks with "this
  broker context does not implement getAggregateInfo()", and sent the operator
  to call `tools/list` on `_all` by hand. `WsTunnel` now implements the
  accessor (`AggregateServer.providerNames` behind it), so the two rules run
  everywhere the tunnel is the context, the CLI included.

## [1.3.0] - 2026-09-02

The theme of this release is **turning silent failures into named ones**. Nearly
every fix here converts a hang, a dropped frame or a misleading log line into a
message that says what went wrong and what to do about it. The second theme is
first-attempt integration: the broker now documents itself over MCP, and
diagnoses itself.

### Added

- **broker** `broker_guide({ topic? })` and the resources `broker://guide/index`,
  `broker://guide/publish-provider`, `broker://guide/connect-client`,
  `broker://guide/host-config`, `broker://guide/deploy`,
  `broker://guide/troubleshooting`, plus the template `broker://guide/{topic}`,
  on the reserved `_broker` slot. Six Markdown pages derived from the broker's
  own source, with the deployment's *effective* configuration (host, port,
  scheme, all six URL paths) appended to every page. An agent that can reach the
  broker no longer needs a README.
- **broker** `broker_diagnose({ slot? })` on `_broker`: live state plus the
  problems the broker can *prove*, each with `symptom`, `evidence` and an
  actionable `fix`. Twelve rules, including `transport-path-mismatch`, which
  correlates `transport: "ws"` with a climbing `pendingCount` to name the
  provider transport/path mismatch. Checks whose input is unreachable are
  reported in `checksSkipped` rather than guessed. Deliberately tool-only, with
  no backing resource, because a cached diagnosis is stale exactly when it
  matters.
- **broker** `providerHeartbeatIntervalMs` (default `30000`, `0` disables), env
  `MCP_BROKER_PROVIDER_HEARTBEAT_MS`, builder `withProviderHeartbeat()`. A
  ws-level ping/pong sweep on every provider socket. A socket that misses a full
  interval is terminated and its slot freed, which is what stops a half-open
  socket (killed tab, slept laptop, dropped VPN) from holding a slot for the ~2
  hours the OS takes to give up on the TCP connection. An RFC 6455 pong is
  answered by the network stack, so it proves the process is alive, not that the
  page's JS thread is serving; use `providerRequestTimeoutMs` for that.
- **broker** `providerTakeover: "reject" | "liveness" | "always"` (default
  `"liveness"`), env `MCP_BROKER_PROVIDER_TAKEOVER`, builder
  `withProviderTakeover()`. `"always"` is honored only when provider
  authentication is configured *and* the newcomer authenticated as the same
  principal; otherwise the broker logs why and falls back to `"liveness"`,
  because unconditional takeover would be a spoofing primitive.
- **broker** `providerRequestTimeoutMs` (default `60000`, `0` disables), env
  `MCP_BROKER_PROVIDER_REQUEST_TIMEOUT_MS`, builder
  `withProviderRequestTimeout()`. A pending request that expires is failed with
  `-32000 Provider "<name>" did not respond within <ms>ms`, addressed to the
  caller's own id, plus one warn line naming the three usual causes. Previously
  such a request hung forever, which is the ordinary outcome for a throttled
  background browser tab.
- **broker** `MCP_BROKER_PROVIDERS_PATH`, `MCP_BROKER_SSE_PATH` and
  `MCP_BROKER_MESSAGES_PATH`. All six `paths.*` keys now resolve as
  `env ?? config ?? default`, and all six reach the builder.
- **broker** `www.open` accepts a string as well as a boolean: an absolute path
  on this broker (`"/app/index.html"`) or an absolute `http(s)` URL on this
  broker's own origin. New exported pure helper `resolveOpenTarget(raw, baseUrl)`
  and `IOpenTargetResolution`.
- **broker** New exports from the package root: `ProviderTakeoverMode`,
  `providerPublishDecision`, `compileProviderAllowedResources`,
  `IProviderPublishDecision`, `ProviderPublishDenialReason`, the whole guide and
  diagnostics surface (`BROKER_GUIDES`, `brokerGuide`, `brokerGuideIndex`,
  `brokerGuideUri`, `brokerGuideTopicFromUri`, `diagnoseBroker`,
  `IBrokerDiagnosis` and friends), `BROKER_AGGREGATE_NAME`,
  `BROKER_RESERVED_SLOTS`, `isReservedBrokerSlot`, `IBrokerAggregateInfo`,
  `IBrokerSecurityInfo`, and the four behaviors and adapters.
- **broker** `IBrokerContext` gained three optional read-only accessors,
  `getAggregateInfo()`, `getSecurityInfo()` and `getStdioBridgeTarget()`, which
  `broker_diagnose` reads. Optional, so external implementations keep compiling.
- **provider** `aggregate?: boolean` on both transports:
  `new DirectTransport(url, { aggregate: true })` and
  `MultiplexTransport.create(name, url, { aggregate: true })`. This is the SDK
  way into the `_all` aggregate slot, which previously required hand-writing a
  raw control frame the SDK never sent. New exported types
  `IDirectTransportOptions`, `IMultiplexTransportOptions`,
  `ITunnelRegisterOptions`, and `encodeRegisterFrame()` in `/protocol`.
- **provider** Both transports queue outbound frames while the socket is down
  (bounded at 64, drop-oldest) and flush on open, instead of discarding them.
  `DirectTransport` in particular had no queue and assigned its socket only
  inside `onopen`, so everything written between `connect()` and open was lost.
- **provider** URL guards: `DirectTransport` warns when pointed at `/providers`,
  `MultiplexTransport` warns when pointed at `/provider/<name>`. Both fire
  before a socket opens, name the correct class and print a paste-ready
  corrected URL, and both say to ignore the warning if paths were reconfigured.
- **docs** New root [`AGENTS.md`](AGENTS.md): the single file an AI coding agent
  reads first. Topology table, the transport/path pairing rule, three
  copy-pasteable configurations, the reserved slots, a symptom-to-fix table, and
  an explicit anti-goals section.
- **docs** `_broker` and `_all` are now documented in the published broker
  README, which previously named none of the introspection tools and linked to
  files npm does not ship. `mcpServers`, `mcpbBundles` and the `aggregate` flag
  on `stdioUpstreams` are documented for the first time.
- **docs** New root [`samples/`](samples/) directory: five runnable integrations
  (`browser-provider`, `host-config`, `provider-lifecycle`, `app-host`,
  `embedded`), each self-contained, each proving itself end to end and marking
  the decisions that fail silently when made wrong. `samples/index.json` is the
  same content machine-readable, for an agent choosing a sample without opening
  the folders. Repo-only: `samples/` is not in the broker package's
  `package.json` `files`, so it does not ship to npm.
- **docs** This changelog.

### Fixed

- **broker** A provider socket admitted while its predecessor was still
  `CLOSING` had its registration nulled by the predecessor's deferred `close`
  handler, wedging the slot at `connected: false, transport: "none"` forever and
  evicting the provider from `_all` unrecoverably. The dedicated-provider close
  handler now carries the same `if (state.ws !== ws) return;` guard the
  multiplex path already had. Reproduced 40/40 rounds before the fix.
- **broker** No inbound WebSocket had an `'error'` listener, and Node rethrows
  an unhandled one. A single malformed text frame (an invalid UTF-8 sequence is
  enough) killed the whole process, taking every other provider and every client
  session with it. All three inbound handlers plus the WebSocket server and the
  HTTP server now have named error listeners.
- **broker** A listen failure was an uncaught `EventEmitter` throw outside the
  promise chain, so `main().catch` never ran. `start()` now rejects, and the
  message names the port, tells you to attach to the running broker at
  `<scheme>://<host>:<port>/_broker/mcp` rather than spawn a second instance
  that shares no slot, and names `MCP_BROKER_PORT`. `EACCES` and
  `EADDRNOTAVAIL` get their own text; the original error is preserved as
  `cause`. `stop()` no longer masks the real diagnosis when the tunnel never
  listened.
- **broker** Two clients on one slot could collide on JSON-RPC ids. Reproduced:
  two Streamable HTTP sessions both sending id `2` left one POST hanging
  indefinitely while the other received the *first* client's result body, a hang
  and a cross-session response leak that defeats the authorization layer above
  it. Pending requests are now namespaced per sink: the broker allocates its own
  `brk-<n>` id on the way out and restores the caller's id before delivery.
- **broker** A provider response whose id matched nothing was dropped in
  silence. It now warns once per slot, naming the unmatched id and both real
  causes: an id not echoed verbatim (including a `1` versus `"1"` type
  mismatch), or a server-to-client request the broker does not relay.
- **broker** The raw-WebSocket "not connected" error hardcoded `id: null`, so a
  client correlating by id discarded it and hung. It now echoes the request id
  and names `providers_list` as the way to see which slots are live. The same
  path also registered a pending entry *before* checking connectivity, pinning
  an id for a frame that was never sent; the legacy SSE path had the same bug.
- **broker** Both directions of the provider transport/path framing mismatch are
  now detected on the first frame, answered in the framing the peer can actually
  decode (an error envelope on the slot-scoped path, a bare JSON-RPC error on
  the multiplex path), and closed with `1008` and a reason naming both
  corrections. A merely malformed frame is left alone.
- **broker** WebSocket paths that are broken by construction are refused at the
  handshake with HTTP 400 and a body naming the fix: bare `/provider` (which
  used to mint a slot literally named `(unnamed)`) and `/provider/a/b`. The
  percent-encoded `/provider/a%2Fb` spelling, which aliases to the same slot,
  keeps working. Route classification is now shared between the connection
  handler and `verifyClient`, which previously duplicated it and could disagree.
- **broker** A close reason longer than 123 bytes made `ws` throw a
  `RangeError` inside a connection handler; several reasons interpolate a slot
  name, so a long hierarchical name was a latent uncaught exception. Every close
  reason is now truncated, written actionable-part-first. A `%zz` sequence in a
  URL slot name made `decodeURIComponent` throw a `URIError` in the same place;
  both call sites now fall back to the raw segment.
- **broker** Provider registration on the multiplexed `/providers` path could
  never join `_all`: the handler had no `addProvider` call at all. It now honors
  the aggregate opt-in, and the slot-scoped path accepts the JSON-RPC-shaped
  `notifications/register` with `params.aggregate` alongside the legacy
  `{"type":"register"}` control frame.
- **broker** A provider whose aggregate handshake failed was registered in
  `_all` with an empty catalog and no log. `initialize()` now throws on an error
  outcome, the request layer rejects on its 30 s timeout instead of resolving a
  synthetic error every caller read as a real answer, and `addProvider` logs the
  provider, the slot it did not join, the reason, and the fix.
- **broker** A dropped server-to-client stream on a remote (`mcpServers`)
  upstream was thrown away and never reopened, so the slot's tool list went
  stale permanently while POST traffic kept working and `providers_list` kept
  reporting it connected. It is now logged with the upstream's configured name
  and reopened with exponential backoff (500 ms base, capped at 30 s), gated so
  a deliberate `close()` never reconnects. A `405`/`501` still means "no GET
  stream" and stops quietly; `401`/`403` says the POST channel still works and
  to check the upstream headers are honored on GET.
- **broker** A frame from a provider that failed to parse was broadcast to every
  client as a notification with no log, so an integrator debugging
  `unexpected token <` had no way to tell which provider emitted a proxy's HTML
  error page. It is still broadcast (dropping it would turn a visible parse
  error into an indefinite hang), but now warned once per slot with the provider
  name and a 200-character excerpt.
- **broker** A thrown policy evaluation was audited as `"no-matching-grant"`,
  sending operators to write grants that could never help. It now logs the slot,
  subject ids, resource, capability, tool and the error message, and audits as
  `"evaluation-error"`. An invalid capability string audits as
  `"invalid-capability"` rather than as a policy miss.
- **broker** `SubjectMappingError` was caught and deliberately *not* logged, so
  the most likely authorization misconfiguration was the one case producing no
  output at all, after which every request was denied. Both the WebSocket path
  and the aggregate path now log it with the same diagnosis the HTTP path
  already returned, plus the consequence.
- **broker** A malformed `allowedResources` pattern denied every provider
  registration on that principal indistinguishably from a policy miss, and was
  re-parsed on every registration. Patterns are now compiled once and cached,
  the failure is logged loudly with the offending pattern and the consequence,
  and the new `providerPublishDecision()` returns the reason. A new
  `compileProviderAllowedResources()` throws for startup-time validation.
- **broker** All six `paths.*` config keys are now consulted. `paths.providers`
  and `paths.messages` were read nowhere, and `paths.sse` reached only the
  startup banner, so setting it advertised an endpoint that returned 404.
- **broker** `www.open` was root-only and gated on an undiagnosable flag: it
  collapsed any value to `"1"`, always opened `/`, and required a mount at `/`
  specifically, so `MCP_BROKER_BUNDLE_DIR` plus `MCP_BROKER_OPEN=1` silently
  opened nothing. The gate now checks the resolved path against the mounts that
  were actually registered, and says which prefixes exist when none covers it.
  A browser that fails to spawn warns instead of exiting 1.
- **broker** The startup banner now carries both provider endpoints with the
  framing and transport class each requires, the messages endpoint beside the
  SSE one, the reserved slots and the five `_broker` tools, the static mounts,
  and the `allowedOrigins` state. Every accepted WebSocket upgrade now logs one
  line naming the path, the role the router assigned and the slot; a provider
  URL that came out as `role=client` is the mismatch, caught for free. In the
  default setup a connection previously produced literally zero output.
- **broker** The stdio bridge warns when `MCP_BROKER_STDIO_PROVIDER` names a
  slot this broker does not host, naming the slots it does host and
  recommending `_all` with the reasons it works. Its "not connected" error now
  says a stdio host cannot wait for a provider to appear.
- **broker** `withTlsFiles` reads both PEMs synchronously, so a copied config
  template naming a `certs/` directory that does not exist failed with a bare
  `ENOENT` and no hint that TLS was on because a config file said so. The error
  now names both paths, the two path-resolution rules and the three ways out.
- **provider** Frames were silently discarded on both transports whenever the
  socket was not `OPEN`, with no queue, no `onError` and no log. See Added.
- **provider** `MultiplexSocket` had no stale-socket guard, so an orphaned
  socket's `close` nulled the live socket out from under the transports the
  broker was serving, after which the server silently stopped answering while
  reporting itself open. Every handler now checks socket identity, the reconnect
  timer is tracked and cleared, and a torn-down instance is marked dead rather
  than opening a rival socket to the same URL.
- **provider** A WebSocket close with a code other than `1000` now reaches
  `onError` with the code and the broker's own reason *before* `onClose`, which
  is what recovers the broker's refusal strings; they were thrown away at the
  transport boundary. A `1008` gets an explicit "policy refusal, not a network
  drop" hint.
- **provider** Every drop `MultiplexTransport` used to swallow is now a console
  line naming the cause and the fix: a non-envelope frame, an envelope for a
  slot no transport publishes, and a tunnel-level error. Repeats are sampled at
  one in 50 per socket.
- **docs** `docs/packages.md` said "four packages" over a three-row table and
  then "All three packages", and claimed the transports "leave
  `@cyanmycelium/mcp-core` in 0.5.0" when mcp-core is at 0.7.0 and no longer
  exports them.
- **docs** The broker README showed `withStdioUpstream` with three positional
  arguments; it takes one object, so the snippet did not compile.
- **docs** The broker README said `MCP_BROKER_OPEN` "requires
  `MCP_BROKER_WWW_DIR`"; it requires a static mount that covers the resolved
  path, from any of the three mount sources.
- **docs** The broker README linked to `../docs/authorization.md`, which 404s on
  npmjs.com because `docs/` is not in `package.json` `files`. Links that leave
  the package are now absolute GitHub URLs.
- **docs** `config.md`'s local-TLS recipe was unrunnable: `gen-cert` resolves
  `../certs` against the working directory and never writes `.mcp-broker/certs/`,
  so following it verbatim threw `ENOENT` before the server bound. It now shows
  `--out`.
- **docs** `protocol.md` stated a fixed `Access-Control-Allow-Headers` value the
  broker does not always send; it echoes the request's
  `Access-Control-Request-Headers` and the documented string is only the
  fallback, so a second implementation written from that spec would have
  rejected preflights carrying `Authorization`.
- **docs** `config.md` repeated the same "Pre-0.4 broker" note twice with two
  different candidate chains, so a reader could not tell which was
  authoritative.
- **docs** `web/README.md` pointed at `node/web/` (the directory is
  `node/packages/broker/web`) and gave an `npm start` recipe from a workspace
  root that has no `start` script, so the only static-mount recipe in the repo
  could not work as written.

### Changed

- **broker** Providers now receive broker-allocated string ids (`brk-<n>`)
  instead of the client's raw id. This is invisible to a conforming client,
  which gets its own id back, but a provider that assumes numeric ids or keys
  anything on the id's *type* will break. The JSON-RPC specification allows
  string ids and every SDK echoes them verbatim.
- **broker** A deployment that sets a non-default `paths.providers`,
  `paths.sse` or `paths.messages` in `config.json` has been silently running on
  the defaults. Those endpoints now move to the configured values.
- **broker** A pending provider request now fails after 60 s by default. If you
  host genuinely long-running tools, raise `providerRequestTimeoutMs` before you
  hit it.
- **broker** Provider sockets are pinged every 30 s by default, and a slot whose
  incumbent misses a full interval can be taken over by a reconnecting provider.
  Set `providerHeartbeatIntervalMs: 0` and `providerTakeover: "reject"` for the
  previous refuse-always behavior.
- **broker** Audit consumers: a thrown policy evaluation now writes
  `"reason":"evaluation-error"` and an invalid capability writes
  `"reason":"invalid-capability"`. Both values are new members of
  `AuthorizationDecisionReason`; the union is widened additively.
- **broker** A provider whose aggregate handshake fails is removed from `_all`
  and logged rather than registered with an empty catalog, so `_all`'s provider
  count can now be *lower* than the number of providers that opted in. That is
  the intended fix.
- **broker** `stop()` no longer rejects on `ERR_SERVER_NOT_RUNNING`, so a
  double `stop()` is silent. Every other close error still rejects.
- **broker** The `@cyanmycelium/mcp-core` dependency moves from `^0.7.0` to
  `^1.0.0`. mcp-core 1.0.0 is source-compatible with 0.7.0; the major bump
  aligns its version line with the broker's.
- **provider** The `@cyanmycelium/mcp-core` peer range widens from
  `>=0.4.0 <1.0.0` to `>=0.7.0 <2.0.0`, so an application on mcp-core 1.x no
  longer gets a peer warning, and one still on 0.7.x keeps installing.
- **broker** `start()` can now reject. It previously could not, so this strictly
  widens what an embedder can do, but a caller doing `void tunnel.start()` will
  see an unhandled rejection where it previously saw an uncaught exception.
- **broker** Log volume: every accepted WebSocket upgrade writes one line, and
  several previously silent failure paths now write one. In stdio mode all of it
  goes to stderr and cannot corrupt the JSON-RPC channel.
- **broker** The shipped `.mcp-broker.example/` template now has
  `auth.enabled: false`, with the whole block kept as a production reference,
  and no longer carries `providerSecret`, which is not gated by `auth.enabled`
  and therefore silently turned provider authentication on and refused every
  provider. It gained `allowedOrigins`, all six `paths` keys, the three
  provider-liveness keys and `aggregate: true` on its upstream. A second file,
  `config.stdio-bridge.json`, carries the `stdioProvider: "_all"` pairing;
  keeping it out of the main template avoids shipping a config that redirects
  stdout to JSON-RPC and makes a broker started in a terminal look dead.
- **provider** `DirectTransport.onError` now fires on ordinary network drops
  too, not only on refusals, because any close code other than `1000` is
  reported. `onClose` still fires in all cases.
- **provider** After a reconnect the broker receives a burst of queued frames
  rather than nothing, possibly including responses whose ids the broker already
  failed. Those are now warned about rather than dropped in silence.
- **provider** The transports write to `console.warn` / `console.error` where
  they were silent. Callbacks are unchanged, repeats are sampled, but a host
  that captures stdio should know the package can now print.

### Security

- **broker** **The legacy SSE endpoints did not check the `Origin` header.**
  `allowedOrigins` reached exactly one place, the Streamable HTTP endpoint at
  `/<slot>/mcp`. `GET /<slot>/sse` and `POST /<slot>/messages` were not covered,
  while `Access-Control-Allow-Origin: *` and a blanket 204 preflight were
  returned unconditionally. Any web page loaded in a browser that could reach
  the broker could therefore open an `EventSource` on `/<slot>/sse`, read the
  session id off the `endpoint` event, and drive the slot by POSTing JSON to
  `/<slot>/messages` as a CORS *simple* request, with no `Content-Type` check to
  stop it. That is verbatim the attack the origin check exists to prevent, and
  the startup banner advertised the unguarded endpoint one line above the
  guarded one.

  Both SSE endpoints now run the same origin predicate as `/<slot>/mcp`, so the
  two cannot drift. The contract is unchanged: a request carrying **no**
  `Origin` always passes (Claude Desktop, MCP Inspector, every server-side SDK),
  and a request carrying one passes only if that exact origin is allowed. The
  403 body matches the Streamable HTTP shape, echoes the refused origin, states
  the verbatim-comparison rule that catches scheme, port and trailing-slash
  mismatches, distinguishes "unset, so closed by default" from "set but does not
  list this one", names `MCP_BROKER_ALLOWED_ORIGINS`, and says that a page the
  broker serves itself is not exempt.

  **Action required.** A browser page currently driving a no-auth broker over
  legacy SSE starts receiving 403 until its origin is listed. That population is
  exactly what the check targets, and listing the origin is the intended
  migration, not a workaround.
- **broker** `providerTakeover: "always"` is honored only when provider
  authentication is configured and the newcomer matches the incumbent's
  principal. Without provider auth (the default) an unconditional takeover would
  let anyone who can open the provider URL evict the live provider, so the
  broker falls back to `"liveness"` and logs why.
- **broker** `www.open` refuses a string naming a foreign origin, a
  protocol-relative `//host/path`, a non-`http(s)` scheme, and any bare word,
  each with a message naming the accepted forms. `open` performs no validation
  of its own and hands a non-URL string to the platform opener, so a config file
  or an inherited environment variable able to launch a browser at an arbitrary
  target is a phishing primitive with no upside for a startup convenience.
- **broker** A malformed `allowedResources` pattern used to fail closed but
  indistinguishably from a policy decision, and the broker started cleanly with
  a configuration it could never honor. The failure is now named, once, with the
  offending pattern.

### Coordinated releases

`@cyanmycelium/mcp-core` **1.0.0** ships alongside this release. The broker now
requires `^1.0.0` and the provider's peer range is `>=0.7.0 <2.0.0`. The broker
itself does not subscribe to the new events; the dependency is behavioral: the
provider transports now report post-open failures through `onError`, and
mcp-core 0.7.0 discarded every such error, so the fix on one side is invisible
without the other. The mcp-core changes are additive and source-compatible:

- `IMcpServer` gained the optional events `onTransportError: IEventSource<Error>`
  and `onDisconnected: IEventSource<void>`. `McpServer._connect` discarded every
  transport error that arrived *after* the transport reported open, which is
  every post-open refusal and every network drop; it now routes them to
  `onTransportError`, falling back to `console.error` when nothing is
  subscribed.
- `start()`'s documentation now says plainly that resolving means the transport
  reported itself open, not that a remote peer accepted the connection. Do not
  log "connected" there.
- The Streamable HTTP endpoint's `403 invalid_origin` body now echoes the
  refused `Origin` verbatim and names what it was compared against: the
  configured list, a predicate, or an unset `allowedOrigins` that refuses every
  browser origin by default. The error *code* is unchanged; code matching the
  literal description string needs updating.

---

## [1.2.1] and earlier

Not recorded here. See the
[GitHub releases](https://github.com/pandaGaume/mcp-broker/releases) and the
`node-v*` / `provider-v*` tags.
