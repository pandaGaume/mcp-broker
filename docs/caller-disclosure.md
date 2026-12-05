# Caller disclosure and traceability

> **Status: released in broker 1.16.0.** brokers up to 1.15.0 tell a provider nothing about its caller except the opaque reference a declaring provider receives. The decision record, in French, is [design/caller-disclosure.md](design/caller-disclosure.md).

The broker knows who calls: it authenticates the client, maps the token to a subject, decides and audits. Caller disclosure lets it tell a provider **who** is calling, only where the operator has decided so, and records every time it does. It exists for one purpose: that an act can be traced from the client's token to the record the provider keeps of it, with no gap in between.

## The traceability chain

```text
MCP client (bearer token)
    |  1. authenticated, mapped to a subject: user:alice, client:claude-code
    v
mcp-broker
    |  2. decision audited            phase "decision"   correlationId, traceId
    |  3. disclosure audited          phase "disclosure" rule, slot, provider, subjectIds
    |  4. request relayed, _meta["io.cyanmycelium/caller"].subject
    v
provider (agent room, SCADA edge, Sparkplug bridge, ...)
    |  5. native record: who, what, correlationId, traceId, decisionId?
    |  6. result reported (declaring providers)  phase "result"
    v
system of record (historian, journal, room log)
```

Three keys join every link of the chain:

| key | written by | found in |
|---|---|---|
| `correlationId` | the broker (the client's `X-Correlation-Id` when usable) | decision, disclosure and result audits; the caller meta; the provider's native record |
| `traceId` | the W3C trace context, preserved or created by the broker | every audit event, every span, the caller meta, the native record |
| `decisionId` | the broker, on `broker/authorize` | decision and result audits; the native record of a declaring provider |

Without disclosure the chain stops at step 4: the native record can hold `decisionId`, never a name. With it, the record names the actor, and the broker's audit proves who was told and on whose rule.

## Where it sits

Caller disclosure belongs to the authority layer (layer 6 in [the architecture map](agents/architecture.md)). It is governed by the security file, like protected slots and declared domains. It changes no authorization decision: a request is allowed or refused exactly as it would be without it.

It is transverse: any provider can be granted it. Typical recipients:

- **SCADA, and a Unified Namespace bridged to the broker.** A command (open a valve, change a setpoint) must be attributed in the controlled system's own journal; 21 CFR Part 11 §11.10(e) and IEC 62443-3-3 (SR 1.1, SR 2.8) ask for it. MQTT carries no publisher identity in the message and a Sparkplug command (NCMD, DCMD) names no operator: a bridge behind the broker can write one.
- **An agent room** ([agent-room](https://github.com/pandaGaume/agent-room)): a message's author is the identity the broker authenticated.
- **Providers with per-person state**: memory, notes, preferences, internal quotas, several tenants.
- **Events filtered per reader**: what concerns the actual reader, not an argument the client supplied.
- **Trusted internal APIs** published through a provider, which expect a named user.

## Configuration

Rules live in the security file, under `authorization.callerDisclosure`:

```json
{
    "providers": [{ "id": "agent-room", "secretEnv": "AGENT_ROOM_SECRET" }],
    "authorization": {
        "callerDisclosure": [
            { "id": "factory-room", "provider": "agent-room", "slots": ["factory"] },
            { "id": "plant-commands", "upstream": "sparkplug", "subjects": ["user", "client"] }
        ]
    }
}
```

| field | meaning |
|---|---|
| `id` | the rule's name, unique; quoted in the caller meta and in every disclosure audit |
| `provider` | the provider identity that may learn the caller: an entry of `providers`, or the principal of a loopback provider |
| `upstream` | instead of `provider`: an upstream the operator declared (`stdioUpstreams`, `mcpServers`, `mcpbBundles`), by name. Its slot is its name |
| `slots` | with `provider`: the exact slot names it applies to |
| `subjects` | the subject id kinds disclosed, among `user`, `service`, `client`, `group`. Default `["user", "service", "client"]`: groups only when listed |

Embedding: `WsTunnelBuilder.withCallerDisclosure(rules)`. Tests: `startTestBroker({ callerDisclosure: rules })`.

Validation fails closed: a duplicate `id`, both or neither of `provider` and `upstream`, `slots` missing or empty with `provider`, `slots` with `upstream`, an unknown upstream, an unknown subject kind, or an unknown field stops the broker at start. A `provider` absent from the `providers` table is accepted (a loopback principal or a custom authenticator may supply it) and reported by `broker_diagnose` while it never shows up.

## Wire contract

On a request disclosed under a rule, the broker writes:

```json
"_meta": {
    "io.cyanmycelium/caller": {
        "ref": "c-7f...",
        "correlationId": "4b1d...",
        "traceId": "0af7651916cd43dd8448eb211c80319c",
        "subject": { "ids": ["user:alice", "client:claude-code"] },
        "disclosure": "factory-room"
    }
}
```

| field | present | meaning |
|---|---|---|
| `ref` | only for a provider that declared an authorization domain on this slot | the caller reference for `broker/authorize`, unchanged |
| `correlationId`, `traceId` | always | the join keys of the chain |
| `subject.ids` | always, on a disclosed request | the caller's ids of the kinds the rule lists. **Empty: the broker attests the caller is not identified** |
| `disclosure` | always, on a disclosed request | the rule that allowed it |

No `subject` means nothing was disclosed: no rule covers this provider and slot, or the broker sent the request on its own behalf.

## Rules

Numbered so that a review, a test or an audit finding can cite them.

### The broker

- **B1.** Only the broker writes `io.cyanmycelium/caller`. It removes the key from every client frame, on every slot, `_all` included, before reading the frame.
- **B2.** It discloses only under an operator rule. A provider cannot ask for disclosure, declare it, or widen it.
- **B3.** It discloses only to the identity the rule names, or to the upstream it names. When the slot is held by another identity, or by an anonymous provider, it discloses nothing and counts the refusal.
- **B4.** It discloses only subject ids, after `subjectMapping`, of the kinds the rule lists. Never claims, never the token, never groups unless listed.
- **B5.** Every disclosed request produces one `phase: "disclosure"` audit event, whatever `audit.logAllowed` says.
- **B6.** Every client request it relays to a covered slot is disclosed, through `_all` too, where the caller of `_all` is the caller. A request it sends for itself or for several clients (handshake replay, shared `resources/subscribe`, protocol probe, aggregated listing) carries no `subject`.
- **B7.** Disclosure changes no authorization decision.
- **B8.** Rules are part of the security file: they change `policyVersion`, and an invalid rule stops the start.

### The operator

- **O1.** Enable client authentication wherever a rule applies. Without it every caller is anonymous and every `subject.ids` is empty; `broker_diagnose` warns.
- **O2.** Disclose to the fewest slots and the fewest kinds the provider's purpose needs.
- **O3.** Give the provider its own identity and secret. Protect the slot as well (`authorization.protectedSlots`, `publishedBy`) when nobody else should ever publish it.
- **O4.** Keep the broker's audit stream at least as long as the native records that refer to it.
- **O5.** A provider that shows authors to others (a room does) re-discloses them by purpose. Grant the rule knowing it.

### The provider

- **P1.** Trust `subject` only on the connection from the broker, and be reachable only through the broker. Reachable directly, a provider would believe what a client wrote.
- **P2.** With every act it attributes, record `subject.ids`, `correlationId` and `traceId`, and `decisionId` when there is one. A native record without `correlationId` cannot be joined to the broker's audit.
- **P3.** Treat no `subject` as "not attributable" and empty `ids` as "anonymous". Refuse an act that needs an author in both cases. Never treat either as a system or privileged call.
- **P4.** Use the identity to attribute, to personalize, or to narrow what is returned. Never to grant more than the broker decided. A decision on a governed domain goes through `broker/authorize`.

## Audit event

Written to the same stream as decisions and results:

```json
{
    "timestamp": "2026-12-04T12:00:00.000Z",
    "phase": "disclosure",
    "rule": "factory-room",
    "slot": "factory",
    "provider": "agent-room",
    "subjectIds": ["user:alice", "client:claude-code"],
    "method": "tools/call",
    "tool": "room_post",
    "correlationId": "4b1d...",
    "traceId": "0af7651916cd43dd8448eb211c80319c",
    "policyVersion": "..."
}
```

For an upstream rule, `provider` is `upstream:<name>`. A long-lived request (`events/stream`, `subscriptions/listen`) is one event.

## Introspection and diagnostics

- `broker_info` and `broker://authority` list each rule (`id`, `provider` or `upstream`, `slots`, `subjects`) with its counters: disclosed requests, refusals because another identity held the slot, disclosures with empty ids.
- `broker_info` and `broker://authority` also show `servedSlots`, the covered slots the rule's recipient holds right now, and `subjectMapping`, `false` when no authorization policy maps tokens to subject ids.
- `broker_diagnose` reports `disclosure-provider-absent` (the rule's recipient serves none of its slots right now), `disclosure-withheld` (a covered slot was held by another identity), and `disclosure-without-client-auth` (a rule applies while client authentication or subject mapping is off).

An in-process client (`tunnel.openInternalClient(slot)`) is a caller like any other: `send(message, principal)` is disclosed as that principal, or with empty ids when `principal` is `null`. An embedder sending a request for itself passes `send(message, null, "broker")`, which is never disclosed (B6).

## What it is not

- **Not authorization.** It informs the provider; the broker still decides (B7, P4).
- **Not delegation.** The provider learns who calls; it gets no right to act as the caller elsewhere. Acting on the caller's behalf with a third party (token exchange, RFC 8693) is a separate feature, not specified yet.
- **Not token passthrough.** The broker forwards no client token, with or without disclosure.
- **Not proof the provider can keep alone.** The evidence is the broker's audit. A disclosure signed by the broker is an open question.

## Reading it in a provider

`callerSubjectOf()` in `@cyanmycelium/mcp-broker-provider`, next to `callerReferenceOf()`, reads the key. It returns `undefined` when nothing was disclosed, and refuses a malformed value whole:

```ts
import { callerSubjectOf } from "@cyanmycelium/mcp-broker-provider";

// In a tool handler (mcp-core 1.4.0 hands the adapter the request's _meta):
const caller = callerSubjectOf(request?.meta);
const author = caller?.ids.find((id) => id.startsWith("user:") || id.startsWith("service:"));
if (!caller || !author) return refuse("The broker does not tell me who you are."); // P3
journal.write({ author, act, correlationId: caller.correlationId, traceId: caller.traceId, disclosure: caller.disclosure }); // P2
```

A provider in another language, or on an older provider package, reads `params._meta["io.cyanmycelium/caller"]` itself, as the wire contract above describes.
