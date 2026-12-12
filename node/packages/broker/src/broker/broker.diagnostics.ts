import type { IBrokerAuthorityInfo } from "../authority/broker.authority";
/**
 * The broker's self-diagnosis: live state plus the problems the broker can
 * *prove* about its own wiring, each carrying the fix.
 *
 * The point is to do the correlation an integrator would otherwise have to do
 * by hand. `provider_status` already exposes the raw counters, and the field
 * evidence is that `pendingCount` is what finally located a transport/path
 * mismatch. That inference is mechanical, so the broker should make it instead
 * of making a caller notice a number.
 *
 * Two rules govern what lands in {@link IBrokerDiagnosisProblem}:
 *
 * 1. **Evidence or nothing.** A problem is reported only when the state
 *    actually observed implies it. A check whose input is not reachable on this
 *    host is reported as skipped (see {@link IBrokerDiagnosisSkippedCheck}),
 *    never guessed at.
 * 2. **Every problem ends in an action.** `fix` must be executable by a reader
 *    that has read nothing else, so it names paths, slots and settings in full
 *    rather than pointing at a document.
 *
 * The engine is a pure function of {@link IBrokerContext}, so it is testable
 * without a socket and reusable by anything holding a context.
 */

import type { IBrokerContext, IBrokerProviderInfo } from "./broker.context";
import type { IProviderTelemetryStats } from "../telemetry/telemetry.types";
import { BROKER_AGGREGATE_NAME, BROKER_PROVIDER_NAME, isReservedBrokerSlot } from "./broker.slots";

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

/**
 * How much a problem matters.
 *
 * - `error`: something is broken right now and a caller is being hurt by it.
 * - `warning`: a configuration that will break under a foreseeable condition.
 * - `info`: worth knowing, nothing is wrong.
 */
export type BrokerDiagnosisSeverity = "error" | "warning" | "info";

/** Stable identifier of a diagnostic rule. Safe to branch on programmatically. */
export type BrokerDiagnosisRuleId =
    | "empty-limits"
    | "invalid-limit-pattern"
    | "broker-not-started"
    | "transport-path-mismatch"
    | "provider-not-responding"
    | "upstream-not-responding"
    | "sessions-without-clients"
    | "no-providers"
    | "slot-never-connected"
    | "aggregate-disabled"
    | "aggregate-empty"
    | "aggregate-missing-live-slots"
    | "stdio-bridge-target-unreachable"
    | "aggregate-deprecated"
    | "self-served-page-blocked"
    | "protected-slot-unconfirmed"
    | "declaration-owner-offline"
    | "disclosure-provider-absent"
    | "disclosure-withheld"
    | "disclosure-without-client-auth"
    | "undeclared-capability"
    | "decision-result-overdue"
    | "telemetry-export-failures"
    | "telemetry-spans-dropped"
    | "broker-runtime-export-failures"
    | "limits-storage-fault"
    | "limits-reservations-expired"
    | "limits-admission-refused"
    | "limits-calls-held";

/** One detected problem: what is wrong, what proves it, and what to do. */
export interface IBrokerDiagnosisProblem {
    /** Stable rule id. */
    id: BrokerDiagnosisRuleId;

    severity: BrokerDiagnosisSeverity;

    /** Slot the problem is about, when it is about one. */
    slot?: string;

    /** What a caller of this broker actually observes. */
    symptom: string;

    /** The state that proves the symptom, verbatim from the live snapshot. */
    evidence: Record<string, unknown>;

    /** A concrete action, executable without reading anything else. */
    fix: string;
}

/** A rule that could not run, and why. Never a silent omission. */
export interface IBrokerDiagnosisSkippedCheck {
    id: BrokerDiagnosisRuleId;
    reason: string;
}

/** One slot as the diagnosis sees it: the live counters plus its role. */
export interface IBrokerDiagnosisSlot extends IBrokerProviderInfo {
    /** `true` for `_broker` and `_all`, which no provider may claim. */
    reserved: boolean;

    /** `true` when this slot currently contributes to `_all`. `undefined` when unknown. */
    aggregated?: boolean;
}

/** The whole answer of `broker_diagnose`. */
export interface IBrokerDiagnosis {
    /** Identity and listening configuration, enough to build a URL. */
    broker: {
        name: string;
        version: string;
        startedAt: string | null;
        uptimeSeconds: number;
        listening: string;
        tls: boolean;
        paths: IBrokerContext["paths"];
        endpoints: {
            provider: string;
            providers: string;
            client: string;
            streamableHttp: string;
        };
    };

    /** Slots in scope: every slot, or just the one the caller asked about. */
    slots: IBrokerDiagnosisSlot[];

    /** Counts, so a caller does not have to reduce the array itself. */
    summary: {
        slots: number;
        connected: number;
        providerSlots: number;
        connectedProviderSlots: number;
        pendingRequests: number;
        clients: number;
        sessions: number;
    };

    /** Membership of `_all`, when the host can report it. */
    aggregate?: { enabled: boolean; providers: readonly string[] };

    /** Declarations and protected slots, when the host can report them. */
    authority?: IBrokerAuthorityInfo;

    /** Provider telemetry queue and export counters, when supported. */
    telemetry?: IProviderTelemetryStats;
    /** Broker execution/response observations, separate from ingestion ACKs. */
    requestTelemetry?: import("../telemetry/index").IBrokerRequestTelemetryStats;
    /** Health of the independent process-metrics exporter. */
    runtimeTelemetry?: import("../telemetry/index").IBrokerRuntimeTelemetryStats;

    /** Detected problems, most severe first. Empty means nothing was provable. */
    problems: IBrokerDiagnosisProblem[];

    /** Rules that could not run here. */
    checksSkipped: IBrokerDiagnosisSkippedCheck[];

    /**
     * Statements that are true and worth acting on but are not faults, e.g. a
     * configuration that only breaks a topology this broker cannot see.
     */
    notes: string[];

    /** Where to read the rule behind a problem. */
    seeAlso: string[];
}

// ---------------------------------------------------------------------------
// Reusable prose
// ---------------------------------------------------------------------------

/**
 * The transport/path pairing rule, as a single fix string.
 *
 * Repeated in full inside the `fix` of every rule that can be caused by it,
 * rather than referenced: a caller acting on one problem entry must not have
 * to go read a second one.
 */
const PAIRING_FIX =
    "A provider's transport and its URL path are a matched pair. " +
    'DirectTransport speaks plain JSON-RPC and belongs on the slot-scoped path "<providerPath>/<slot>". ' +
    'MultiplexTransport speaks { provider, payload } envelopes and belongs on the shared path "<providersPath>" with no name appended. ' +
    'Note that "<providersPath>/<slot>" is neither: the router accepts it as an MCP CLIENT on a slot of that name, so nothing ever answers it. ' +
    "Move the provider to the path that matches its transport, or swap the transport to match the path it is on.";

const SEE_PUBLISH = "broker://guide/publish-provider";
const SEE_TROUBLESHOOTING = "broker://guide/troubleshooting";
const SEE_HOST_CONFIG = "broker://guide/host-config";
const SEE_CONNECT = "broker://guide/connect-client";

const SEVERITY_ORDER: Record<BrokerDiagnosisSeverity, number> = { error: 0, warning: 1, info: 2 };

/**
 * Number of long-lived sessions on one slot above which the count is worth
 * mentioning.
 *
 * One or two sessions is the normal steady state of a slot serving Streamable
 * HTTP or SSE clients, so reporting those would drown the real signal. The
 * leak this catches is monotonic accumulation, and three concurrent sessions
 * on a single slot is already unusual for a hand-driven integration.
 */
const SESSION_ACCUMULATION_THRESHOLD = 3;

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * Runs every rule that has the evidence to run, against a live broker context.
 *
 * @param context Read-only view of the broker.
 * @param slot    Narrows the report to one slot. Problems that are not about a
 *                slot (no providers at all, a blocked self-served page) are
 *                dropped in that mode, because they are not answers to the
 *                question that was asked.
 * @returns The full diagnosis. `undefined` only when `slot` names a slot the
 *          broker has never heard of, which the caller should report as an
 *          error naming `providers_list`.
 */
export function diagnoseBroker(context: IBrokerContext, slot?: string): IBrokerDiagnosis | undefined {
    if (slot !== undefined && !context.getProviderInfo(slot)) return undefined;

    const all = context.getProvidersInfo();
    const aggregate = context.getAggregateInfo?.();
    const security = context.getSecurityInfo?.();
    const bridgeTarget = context.getStdioBridgeTarget?.();
    const telemetry = context.getTelemetryStats?.();
    const requestTelemetry = context.getBrokerRequestTelemetryStats?.();
    const runtimeTelemetry = context.getBrokerRuntimeTelemetryStats?.();

    const aggregateMembers = aggregate ? new Set(aggregate.providers) : null;
    const slots: IBrokerDiagnosisSlot[] = all.map((info) => ({
        ...info,
        reserved: isReservedBrokerSlot(info.name),
        ...(aggregateMembers ? { aggregated: aggregateMembers.has(info.name) } : {}),
    }));

    const problems: IBrokerDiagnosisProblem[] = [];
    const checksSkipped: IBrokerDiagnosisSkippedCheck[] = [];
    const paths = context.paths;
    const scheme = context.tls ? "https" : "http";
    const wsScheme = context.tls ? "wss" : "ws";
    const authority = `${context.host && context.host !== "0.0.0.0" ? context.host : "localhost"}:${context.port}`;
    const pairingFix = PAIRING_FIX.replace(/<providerPath>/g, paths.provider).replace(/<providersPath>/g, paths.providers);

    // -- Rule: the broker never finished starting --------------------------
    if (!context.startedAt) {
        problems.push({
            id: "broker-not-started",
            severity: "error",
            symptom: "The broker reports no start time, so it is not listening and nothing can reach it.",
            evidence: { startedAt: null, uptimeSeconds: context.uptimeSeconds },
            fix: "Call start() on the tunnel (or launch the CLI) and wait for it to resolve before connecting anything. If start() already ran, it rejected: a listen failure on the configured port is the usual cause, so check that nothing else holds it.",
        });
    }

    // -- Per-slot rules ----------------------------------------------------
    const scoped = slot === undefined ? slots : slots.filter((s) => s.name === slot);

    for (const s of scoped) {
        // A slot with requests in flight and a live WebSocket provider is the
        // signature of the mismatch: the slot-scoped path registers from the
        // URL before any frame exists, so an envelope-speaking provider is
        // reported connected while it discards every plain frame the broker
        // writes. `pendingCount` is the only externally visible trace.
        if (s.connected && s.transport === "ws" && s.pendingCount > 0) {
            problems.push({
                id: "transport-path-mismatch",
                severity: "error",
                slot: s.name,
                symptom: `Slot "${s.name}" has ${s.pendingCount} request(s) in flight and a WebSocket provider that reports itself connected, yet nothing is coming back. Clients on this slot hang on initialize with no error.`,
                evidence: { transport: s.transport, connected: s.connected, pendingCount: s.pendingCount, clientCount: s.clientCount, sessionCount: s.sessionCount },
                fix:
                    `Most likely a MultiplexTransport connected to "${paths.provider}/${s.name}". ` +
                    pairingFix +
                    ` If the provider really is a DirectTransport on "${paths.provider}/${s.name}", then it received the request and did not answer: check that it is not a backgrounded browser tab, and that its MCP message handler was installed before the socket opened.`,
            });
        } else if (s.connected && s.transport === "ws-multiplex" && s.pendingCount > 0) {
            problems.push({
                id: "provider-not-responding",
                severity: "warning",
                slot: s.name,
                symptom: `Slot "${s.name}" has ${s.pendingCount} request(s) in flight on a multiplexed provider socket and no reply yet.`,
                evidence: { transport: s.transport, pendingCount: s.pendingCount, clientCount: s.clientCount, sessionCount: s.sessionCount },
                fix:
                    "The framing is right (a multiplex socket only registers a slot from a valid envelope), so the provider received the request and has not answered. " +
                    "Check that the provider's page or process is not throttled, and that it replies with the SAME id it received, wrapped in an envelope for this slot. " +
                    "Each entry is released by a matching response, by the provider disconnecting, by the caller closing, or by providerRequestTimeoutMs expiring (default 60000ms), " +
                    "which fails the caller with a named error rather than leaving it to hang. If this count is not falling and no timeout error ever arrives, providerRequestTimeoutMs is set to 0.",
            });
        } else if (s.connected && s.transport === "stdio" && s.pendingCount > 0) {
            // Deliberately NOT extended to `loopback`. The diagnosis is itself
            // an in-flight request on whichever loopback slot is serving it
            // (`_broker` directly, plus `_all` when it is reached through the
            // aggregate), so a loopback rule would fire on every single call
            // and be wrong every time.
            problems.push({
                id: "upstream-not-responding",
                severity: "warning",
                slot: s.name,
                symptom: `Slot "${s.name}" is served by a configured upstream (a child process or a remote URL) with ${s.pendingCount} request(s) outstanding and no reply yet.`,
                evidence: { transport: s.transport, pendingCount: s.pendingCount },
                fix:
                    "A brief spike is normal. A count that only grows means the upstream is not answering: for a child process check its stderr, for a remote URL check that the server is up and returning JSON-RPC rather than an HTML error page with status 200. " +
                    "providerRequestTimeoutMs (default 60000ms) applies to configured upstreams too, so the caller gets a named error rather than hanging; if none ever arrives, that setting is 0.",
            });
        }

        // Long-lived sessions are torn down by their own transport, and a
        // Streamable HTTP session that is never DELETEd outlives the client
        // that opened it. The broker genuinely cannot tell a live session from
        // an abandoned one, and a healthy HTTP client is `clientCount: 0,
        // sessionCount: 1` (clientCount counts raw WebSocket clients only), so
        // this is reported as information above a threshold rather than
        // asserted as a fault. Below the threshold the number carries no
        // signal at all and reporting it would be noise.
        if (s.sessionCount >= SESSION_ACCUMULATION_THRESHOLD) {
            problems.push({
                id: "sessions-without-clients",
                severity: "info",
                slot: s.name,
                symptom:
                    `Slot "${s.name}" holds ${s.sessionCount} long-lived session(s) (${s.clientCount} raw WebSocket client(s) besides). ` +
                    "Sessions on this broker never expire, and it cannot tell a live one from one whose client walked away.",
                evidence: { clientCount: s.clientCount, sessionCount: s.sessionCount },
                fix:
                    `A Streamable HTTP or SSE client that closes without sending DELETE ${scheme}://${authority}/${s.name}${paths.mcp} leaves its session alive, and every notification the provider broadcasts is queued into it, without bound. ` +
                    "Send that DELETE when a client is done. If this count only ever grows across a session, that is the leak, and a broker restart is the only way to reclaim it today.",
            });
        }

        // A slot exists as soon as anything mentions it, so an empty one is a
        // client waiting for a provider that never arrived. Reserved slots are
        // excluded: no provider may claim them, so the fix would be wrong.
        if (!s.reserved && !s.connected && s.transport === "none") {
            problems.push({
                id: "slot-never-connected",
                severity: s.clientCount + s.sessionCount > 0 ? "error" : "info",
                slot: s.name,
                symptom: `Slot "${s.name}" exists but no provider is serving it. Requests to it are answered with -32000 "Provider \\"${s.name}\\" not connected".`,
                evidence: { transport: s.transport, connected: s.connected, clientCount: s.clientCount, sessionCount: s.sessionCount },
                fix:
                    `Slots are created lazily by whoever mentions them first, so this name may simply be a typo on the client side. ` +
                    `If a provider is meant to serve it, connect it to ${wsScheme}://${authority}${paths.provider}/${s.name} with a DirectTransport, ` +
                    `or to ${wsScheme}://${authority}${paths.providers} with a MultiplexTransport created for the name "${s.name}". ` +
                    (s.clientCount + s.sessionCount > 0
                        ? `${s.clientCount + s.sessionCount} caller(s) are attached and getting nothing.`
                        : "No caller is attached, so nothing is being hurt yet."),
            });
        }
    }

    // -- Broker-wide rules -------------------------------------------------
    const providerSlots = slots.filter((s) => !s.reserved);
    const connectedProviderSlots = providerSlots.filter((s) => s.connected);

    if (slot === undefined && connectedProviderSlots.length === 0) {
        problems.push({
            id: "no-providers",
            severity: "warning",
            symptom: "No provider is connected. Only the reserved slots answer, so every other slot returns -32000 not-connected.",
            evidence: { knownSlots: slots.map((s) => s.name), providerSlots: providerSlots.length },
            fix:
                `Connect an MCP server to ${wsScheme}://${authority}${paths.provider}/<slot> with a DirectTransport (plain JSON-RPC frames), ` +
                `or to ${wsScheme}://${authority}${paths.providers} with a MultiplexTransport (envelope frames, slot named per envelope). ` +
                `Do not use ${wsScheme}://${authority}${paths.providers}/<slot>: that is neither endpoint and is accepted as a client. ` +
                `Configured upstreams are another route: add a stdioUpstreams, mcpServers or mcpbBundles entry to the config file.`,
        });
    }

    // -- Aggregate rules ---------------------------------------------------
    // `_all` is deprecated: its membership is only worth reporting while
    // something uses it, never as a nudge to opt providers in.
    const aggregateSlot = slots.find((s) => s.name === BROKER_AGGREGATE_NAME);
    const aggregateClients = (aggregateSlot?.clientCount ?? 0) + (aggregateSlot?.sessionCount ?? 0);
    const aggregateInUse = bridgeTarget === BROKER_AGGREGATE_NAME || aggregateClients > 0;
    if (!aggregate) {
        checksSkipped.push({
            id: "aggregate-empty",
            reason: "This broker context does not implement getAggregateInfo(), so `_all` membership cannot be read. Call tools/list on the _all slot to see it directly.",
        });
    } else if (!aggregate.enabled) {
        problems.push({
            id: "aggregate-disabled",
            severity: "info",
            slot: BROKER_AGGREGATE_NAME,
            symptom: `The reserved "${BROKER_AGGREGATE_NAME}" aggregate slot is disabled on this broker.`,
            evidence: { enabled: false },
            fix: `Nothing to do: "${BROKER_AGGREGATE_NAME}" is deprecated (1.16.0), and 2.0 disables it by default. Clients connect to each provider's own slot. Set enableAggregateProvider when building the tunnel only if an old host still needs it.`,
        });
    } else if (slot === undefined && aggregateInUse) {
        const aggregatedProviders = aggregate.providers.filter((name) => !isReservedBrokerSlot(name));
        const liveOutside = connectedProviderSlots.filter((s) => !aggregate.providers.includes(s.name));

        if (aggregatedProviders.length === 0) {
            problems.push({
                id: "aggregate-empty",
                severity: connectedProviderSlots.length > 0 ? "warning" : "info",
                slot: BROKER_AGGREGATE_NAME,
                symptom: `"${BROKER_AGGREGATE_NAME}" contains no provider beyond the broker's own introspection tools, so a client on it sees only the _broker-* tools.`,
                evidence: { aggregateProviders: aggregate.providers, connectedProviderSlots: connectedProviderSlots.map((s) => s.name) },
                fix: aggregateOptInFix(),
            });
        } else if (liveOutside.length > 0) {
            problems.push({
                id: "aggregate-missing-live-slots",
                severity: "info",
                slot: BROKER_AGGREGATE_NAME,
                symptom: `${liveOutside.length} connected slot(s) are not in "${BROKER_AGGREGATE_NAME}": ${liveOutside.map((s) => s.name).join(", ")}. Clients on the aggregate cannot see their tools.`,
                evidence: { missing: liveOutside.map((s) => ({ name: s.name, transport: s.transport })), aggregateProviders: aggregate.providers },
                fix: aggregateOptInFix(),
            });
        }
    }

    // -- stdio bridge target ------------------------------------------------
    if (bridgeTarget === undefined) {
        checksSkipped.push({
            id: "stdio-bridge-target-unreachable",
            reason: "This broker context does not implement getStdioBridgeTarget(), so the stdio bridge's target cannot be read. Check MCP_BROKER_STDIO_PROVIDER by hand.",
        });
    } else if (bridgeTarget !== null && !isReservedBrokerSlot(bridgeTarget)) {
        // Since 1.14.0 a slot with no provider answers initialize itself and
        // announces the tools when the provider attaches: pinning the bridge to
        // the provider's own slot is the primary path, not a mistake.
        const target = slots.find((s) => s.name === bridgeTarget);
        if (!target?.connected) {
            problems.push({
                id: "stdio-bridge-target-unreachable",
                severity: "info",
                slot: bridgeTarget,
                symptom:
                    `The stdio bridge is pinned to "${bridgeTarget}", which has no provider right now. ` +
                    "The MCP host is connected all the same: the slot answered initialize with empty lists, and sends notifications/tools/list_changed when its provider attaches.",
                evidence: { stdioBridgeTarget: bridgeTarget, targetConnected: false, targetTransport: target?.transport ?? "none" },
                fix:
                    `Start the provider on "${bridgeTarget}". If the tools never appear in the host, check that the provider registers exactly "${bridgeTarget}", ` +
                    "and that the host re-reads its lists on list_changed (reconnect it once the provider is up otherwise).",
            });
        }
    }

    // -- `_all` is deprecated (1.16.0) ---------------------------------------
    if ((slot === undefined || slot === BROKER_AGGREGATE_NAME) && aggregateInUse) {
        problems.push({
            id: "aggregate-deprecated",
            severity: "warning",
            slot: BROKER_AGGREGATE_NAME,
            symptom:
                `"${BROKER_AGGREGATE_NAME}" is deprecated since 1.16.0 and will be disabled by default in 2.0, and it is in use: ` +
                [
                    bridgeTarget === BROKER_AGGREGATE_NAME ? "the stdio bridge targets it" : "",
                    aggregateClients > 0 ? `${aggregateClients} client connection(s) or session(s) are on it` : "",
                ]
                    .filter(Boolean)
                    .join("; ") +
                ".",
            evidence: { stdioBridgeTarget: bridgeTarget ?? null, clientCount: aggregateSlot?.clientCount ?? 0, sessionCount: aggregateSlot?.sessionCount ?? 0 },
            fix:
                `Point each host entry at a provider's own slot: { "type": "http", "url": "<broker>/<slot>/mcp" }, one entry per slot, or MCP_BROKER_STDIO_PROVIDER=<slot> for a stdio host. ` +
                `The slot serves everything its provider publishes (resources, Apps UI, Events included), under the provider's own tool names. ` +
                `To follow which slots exist, call providers_list on "${BROKER_PROVIDER_NAME}", or subscribe to broker://providers.`,
        });
    }

    // -- Origin check on a self-served page ---------------------------------
    if (!security) {
        checksSkipped.push({
            id: "self-served-page-blocked",
            reason: "This broker context does not implement getSecurityInfo(), so the origin allow-list and the static mounts cannot be read. Check allowedOrigins by hand if a browser page is involved.",
        });
    } else if (slot === undefined && security.staticMountPrefixes.length > 0 && !security.allowedOriginsConfigured) {
        problems.push({
            id: "self-served-page-blocked",
            severity: "warning",
            symptom: `This broker serves static files (${security.staticMountPrefixes.join(", ")}) while no browser origin is allowed on the client endpoint, so a page it serves gets HTTP 403 invalid_origin the moment it calls /<slot>${paths.mcp}.`,
            evidence: { staticMountPrefixes: security.staticMountPrefixes, allowedOriginsConfigured: false },
            fix:
                `Serving a page does not exempt its origin. Add the page's exact origin to allowedOrigins, or set MCP_BROKER_ALLOWED_ORIGINS=${scheme}://${authority}. ` +
                `Match scheme, host and port exactly as the browser sends them (${context.tls ? "this broker runs TLS, so the origin is https://" : "this broker is plain HTTP, so the origin is http://"}). ` +
                "Leave it unset if only non-browser clients (which send no Origin header) reach this broker.",
        });
    }

    // -- Caller disclosure ----------------------------------------------------
    const disclosureInfo = context.getAuthorityInfo?.();
    const disclosureRules = (disclosureInfo?.callerDisclosure ?? []).filter((r) => slot === undefined || r.slots.includes(slot));
    if (disclosureRules.length > 0 && (security?.clientAuthEnabled === false || disclosureInfo?.subjectMapping === false)) {
        const why = security?.clientAuthEnabled === false ? "client authentication is off" : "no authorization policy maps tokens to subject ids";
        problems.push({
            id: "disclosure-without-client-auth",
            severity: "warning",
            symptom:
                `Caller disclosure is configured (${disclosureRules.map((r) => `"${r.id}"`).join(", ")}) but ${why}: every caller is disclosed as not identified (empty ids), ` +
                "so a provider that needs an author refuses every act.",
            evidence: { rules: disclosureRules.map((r) => r.id), clientAuthEnabled: security?.clientAuthEnabled ?? null, subjectMapping: disclosureInfo?.subjectMapping ?? null },
            fix: "Enable client authentication (auth.enabled with an authorization server) and an authorization policy with subjectMapping, or remove the disclosure rules.",
        });
    }
    for (const rule of disclosureRules) {
        const recipient = rule.upstream !== undefined ? `upstream "${rule.upstream}"` : `provider "${rule.provider}"`;
        if (rule.withheld > 0) {
            problems.push({
                id: "disclosure-withheld",
                severity: "warning",
                symptom:
                    `${rule.withheld} request(s) to slot(s) ${rule.slots.map((s) => `"${s}"`).join(", ")} were not disclosed: the slot was held by ${rule.lastWithheldHolder ?? "someone else"}, ` +
                    `not by ${recipient}, which rule "${rule.id}" names. Disclosure goes to an identity, never to whoever holds the slot.`,
                evidence: { rule: rule.id, withheld: rule.withheld, lastWithheldHolder: rule.lastWithheldHolder ?? null, slots: rule.slots },
                fix:
                    `Connect the provider authenticated as ${rule.provider ?? rule.upstream}, or correct the rule. ` +
                    "If no other identity should ever publish this slot, protect it as well (authorization.protectedSlots, publishedBy).",
            });
        }
        if ((rule.servedSlots ?? []).length === 0) {
            problems.push({
                id: "disclosure-provider-absent",
                severity: "info",
                symptom: `Rule "${rule.id}" discloses callers to ${recipient}, which serves none of its slots (${rule.slots.map((s) => `"${s}"`).join(", ")}) right now.`,
                evidence: { rule: rule.id, slots: rule.slots, disclosed: rule.disclosed },
                fix:
                    rule.upstream !== undefined
                        ? `Check that upstream "${rule.upstream}" started; the broker log says why it did not.`
                        : `Start the provider authenticated as "${rule.provider}" (an entry of the providers table, or a loopback principal) on one of these slots.`,
            });
        }
    }

    // -- Declarations and protected slots -----------------------------------
    const authorityInfo = context.getAuthorityInfo?.();
    const limits = authorityInfo?.limits;
    if (limits?.storageFault)
        problems.push({
            id: "limits-storage-fault",
            severity: "error",
            symptom: "Budget storage is unavailable; new controlled work is refused.",
            evidence: { storageFault: limits.storageFault },
            fix: "Repair the local store and restart the broker. Preserve its ledger; do not reset counters to resume work.",
        });
    if (limits?.expiredReservations)
        problems.push({
            id: "limits-reservations-expired",
            severity: "warning",
            symptom: "Reserved operations have no reported outcome.",
            evidence: { count: limits.expiredReservations },
            fix: "Inspect the provider logs using reservationId and requestId. Expiry does not refund the reserved units.",
        });
    // A call holding a concurrency slot for over a minute is past any normal
    // answer: either the provider is stuck, or the answer was lost and the
    // slot will stay held (rules default to onTimeout: "hold").
    const held = limits?.activeCalls.filter((c) => c.ageMs > 60_000) ?? [];
    if (held.length)
        problems.push({
            id: "limits-calls-held",
            severity: "warning",
            symptom: `${held.length} call(s) have held an execution-limit slot for over a minute; while they hold it, new calls on the same rule are refused.`,
            evidence: { calls: held },
            fix:
                "Check on the provider side that the native work of each call stopped, then release it with broker_limits_release({ slot, requestId }) (needs broker.limits.admin). " +
                'For reads, set onTimeout: "release" on the rule so a deadline frees the slot by itself.',
        });
    const refused = limits?.recentEvents.filter((e) => !e.allowed).slice(-10);
    if (refused?.length)
        problems.push({
            id: "limits-admission-refused",
            severity: "info",
            symptom: "Recent calls or reservations were refused by the execution limits.",
            evidence: { events: refused },
            fix: "Use ruleId and retryAfterMs to identify the limiting rule. For stuck concurrency, verify the provider stopped before operator recovery.",
        });
    if (!authorityInfo) {
        checksSkipped.push({
            id: "protected-slot-unconfirmed",
            reason: "This broker context does not implement getAuthorityInfo(), so declarations and protected slots cannot be read.",
        });
    } else {
        for (const problem of authorityInfo.limitProblems ?? []) {
            if (slot !== undefined && problem.slot !== slot) continue;
            problems.push({
                id: problem.reason,
                severity: "warning",
                slot: problem.slot,
                symptom:
                    problem.reason === "empty-limits"
                        ? "Engineering limits have an empty intersection; the decision was denied."
                        : "A declaration contained an invalid RE2 expression.",
                evidence: { ...problem },
                fix: "Correct the listed engineering limit sources or RE2 expressions, then submit the declaration again or restart with the corrected security file.",
            });
        }
        for (const p of authorityInfo.protectedSlots) {
            if (p.confirmed || (slot !== undefined && slot !== p.slot)) continue;
            problems.push({
                id: "protected-slot-unconfirmed",
                severity: "info",
                slot: p.slot,
                symptom:
                    `Slot "${p.slot}" is protected but "${p.declaredBy}" has not confirmed it with a declaration yet. ` +
                    `It is closed all the same: only "${p.declaredBy}"'s client identity may call it and only "${p.publishedBy}" may publish it.`,
                evidence: { protectedSlot: p, declarations: authorityInfo.declarations.map((d) => d.principalId) },
                fix:
                    `Start the provider authenticated as "${p.declaredBy}" and have it send broker/authorization/declare with "${p.slot}" in "protects". ` +
                    "If it did and this persists, its declaration was refused: the broker log names every problem it found.",
            });
        }
        const now = Date.now();
        for (const d of authorityInfo.declarations) {
            if (d.ownerOfflineSinceMs === undefined || (slot !== undefined && slot !== d.slot)) continue;
            const offlineMs = now - d.ownerOfflineSinceMs;
            if (offlineMs < authorityInfo.declarationOfflineThresholdMs) continue;
            problems.push({
                id: "declaration-owner-offline",
                severity: "warning",
                slot: d.slot,
                symptom:
                    `The provider "${d.principalId}" that declared domain "${d.domain}" on slot "${d.slot}" has been disconnected for ${Math.round(offlineMs / 1000)} s. ` +
                    "A disconnection withdraws nothing: the domain stays owned, and no other identity can declare it until the declaration is withdrawn.",
                evidence: {
                    principalId: d.principalId,
                    slot: d.slot,
                    domain: d.domain,
                    version: d.version,
                    offlineSince: new Date(d.ownerOfflineSinceMs).toISOString(),
                    offlineMs,
                    thresholdMs: authorityInfo.declarationOfflineThresholdMs,
                },
                fix:
                    `If "${d.principalId}" is coming back, restart it: it keeps its declaration. If it is gone for good, withdraw it with ` +
                    `broker_declaration_withdraw({ principal: "${d.principalId}", slot: "${d.slot}" }) (needs broker.authorization.admin). Protected slots stay closed either way.`,
            });
        }
        if (slot === undefined && authorityInfo.undeclaredCapabilities.length > 0) {
            problems.push({
                id: "undeclared-capability",
                severity: "warning",
                symptom:
                    `The policy grants or denies ${authorityInfo.undeclaredCapabilities.length} domain capabilit${authorityInfo.undeclaredCapabilities.length === 1 ? "y" : "ies"} that no accepted declaration covers: ` +
                    `${authorityInfo.undeclaredCapabilities.join(", ")}. broker/authorize answers undeclared-capability for them, so those grants have no effect yet.`,
                evidence: {
                    undeclaredCapabilities: authorityInfo.undeclaredCapabilities,
                    declarations: authorityInfo.declarations.map((d) => ({ principalId: d.principalId, capabilities: d.capabilities })),
                },
                fix: "Start the provider that owns this domain and check its declaration was accepted, or correct the capability names in the security file's roles (they are case-sensitive).",
            });
        }
        const results = authorityInfo.results;
        const overdue = results ? results.overdue.filter((o) => slot === undefined || o.slot === slot) : [];
        if (results && overdue.length > 0) {
            problems.push({
                id: "decision-result-overdue",
                severity: "warning",
                ...(slot !== undefined ? { slot } : {}),
                symptom:
                    `${overdue.length} allowed decision${overdue.length === 1 ? " has" : "s have"} had no broker/audit/result for more than ${results.resultTimeoutMs} ms, ` +
                    `although the provider declared it reports them (resultsRequired). The audit shows the decision, not what the equipment did.`,
                evidence: { overdue, awaited: results.awaited, reported: results.reported, unmatched: results.unmatched },
                fix:
                    "Check the provider sends broker/audit/result with the decisionId it was given, once the operation finished. " +
                    "A provider still executing is fine; one that crashed or lost its socket between decision and report leaves exactly this trace.",
            });
        }
    }

    // -- Provider telemetry -------------------------------------------------
    if (!telemetry) {
        checksSkipped.push({
            id: "telemetry-export-failures",
            reason: "This broker context does not implement getTelemetryStats(), so telemetry export health cannot be read.",
        });
        checksSkipped.push({
            id: "telemetry-spans-dropped",
            reason: "This broker context does not implement getTelemetryStats(), so dropped provider spans cannot be read.",
        });
    } else if (telemetry.enabled) {
        if (telemetry.exportErrors > 0 || telemetry.droppedExporter > 0 || (telemetry.rejectedByExporter ?? 0) > 0) {
            problems.push({
                id: "telemetry-export-failures",
                severity: "warning",
                symptom: `Telemetry export recorded ${telemetry.exportErrors} failure(s), discarded ${telemetry.droppedExporter} span(s) after export failure and received ${telemetry.rejectedByExporter ?? 0} explicit collector rejection(s). MCP traffic remains isolated from these failures.`,
                evidence: {
                    exportErrors: telemetry.exportErrors,
                    droppedExporter: telemetry.droppedExporter,
                    rejectedByExporter: telemetry.rejectedByExporter ?? 0,
                    exported: telemetry.exported,
                },
                fix: "Check the configured OTLP/HTTP traces endpoint, its TLS and authentication headers, then verify the collector accepts POST /v1/traces. Failed batches are deliberately not retried.",
            });
        }
        if (telemetry.droppedQueueFull > 0) {
            problems.push({
                id: "telemetry-spans-dropped",
                severity: "warning",
                symptom: `${telemetry.droppedQueueFull} provider span(s) were dropped because the bounded telemetry queue was full.`,
                evidence: { droppedQueueFull: telemetry.droppedQueueFull, queued: telemetry.queued, accepted: telemetry.accepted, exported: telemetry.exported },
                fix: "Reduce provider trace volume or collector latency, or raise telemetry.queueCapacity and telemetry.batchSize within the broker's memory budget.",
            });
        }
    }

    if (runtimeTelemetry && (runtimeTelemetry.exportErrors > 0 || runtimeTelemetry.rejectedPoints > 0)) {
        problems.push({
            id: "broker-runtime-export-failures",
            severity: "warning",
            symptom: `Broker runtime metrics encountered ${runtimeTelemetry.exportErrors} export failure(s) and ${runtimeTelemetry.rejectedPoints} explicitly rejected point(s).`,
            evidence: { ...runtimeTelemetry },
            fix: "Check telemetry.runtimeMetrics.endpoint or OTEL_EXPORTER_OTLP_METRICS_ENDPOINT and its authentication. This bounded exporter never blocks MCP traffic and does not retry failed samples.",
        });
    }

    // -- Notes: true, actionable, but not a fault ---------------------------
    const notes: string[] = [];
    if (security?.providerAuthEnabled) {
        // Not a problem on its own: it is only fatal for browser-hosted
        // providers, and the broker cannot tell from here whether any provider
        // is a browser. Stated so a reader wiring one is not surprised.
        notes.push(
            "Provider authentication is enabled. A browser-hosted provider can never satisfy it: the WebSocket constructor cannot set the X-Provider-Token or Authorization header, and neither shipped transport accepts a credential. " +
                "Such a provider is refused at the handshake with HTTP 401, which reaches the page as a bare error event with no status. Run without a provider secret, or authenticate in a reverse proxy."
        );
    }
    if (security?.clientAuthEnabled && bridgeTarget === BROKER_AGGREGATE_NAME) {
        notes.push(
            `OAuth is enabled and the stdio bridge is pinned to "${BROKER_AGGREGATE_NAME}". The bridge forwards frames with no principal attached, so once per-provider scopes or a policy denying an anonymous subject are configured, ` +
                "the host's tool list silently empties: tools/list still answers 200 with an empty array. Grant the anonymous subject, or reach the broker over Streamable HTTP with a token instead of the bridge."
        );
    }

    problems.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

    return {
        broker: {
            name: context.name,
            version: context.version,
            startedAt: context.startedAt?.toISOString() ?? null,
            uptimeSeconds: context.uptimeSeconds,
            listening: `${scheme}://${authority}`,
            tls: context.tls,
            paths,
            endpoints: {
                provider: `${wsScheme}://${authority}${paths.provider}/<slot>`,
                providers: `${wsScheme}://${authority}${paths.providers}`,
                client: `${wsScheme}://${authority}/<slot>`,
                streamableHttp: `${scheme}://${authority}/<slot>${paths.mcp}`,
            },
        },
        slots: scoped,
        summary: {
            slots: slots.length,
            connected: slots.filter((s) => s.connected).length,
            providerSlots: providerSlots.length,
            connectedProviderSlots: connectedProviderSlots.length,
            pendingRequests: slots.reduce((n, s) => n + s.pendingCount, 0),
            clients: slots.reduce((n, s) => n + s.clientCount, 0),
            sessions: slots.reduce((n, s) => n + s.sessionCount, 0),
        },
        ...(aggregate ? { aggregate: { enabled: aggregate.enabled, providers: aggregate.providers } } : {}),
        ...(authorityInfo ? { authority: authorityInfo } : {}),
        ...(telemetry ? { telemetry } : {}),
        ...(requestTelemetry ? { requestTelemetry } : {}),
        ...(runtimeTelemetry ? { runtimeTelemetry } : {}),
        problems,
        checksSkipped,
        notes,
        seeAlso: [SEE_PUBLISH, SEE_CONNECT, SEE_HOST_CONFIG, SEE_TROUBLESHOOTING],
    };
}

/**
 * The aggregate opt-in, spelled out per provider kind. Shared by the two
 * aggregate rules so both give the same complete answer.
 */
function aggregateOptInFix(): string {
    return (
        `Better: connect the client to the provider's own slot, since "${BROKER_AGGREGATE_NAME}" is deprecated (1.16.0) and 2.0 disables it by default. If it must stay a while: ` +
        `membership in "${BROKER_AGGREGATE_NAME}" is opt-in, per provider, and the opt-in differs per kind. ` +
        "A WebSocket provider asks for it at registration: from the SDK, pass { aggregate: true } to the DirectTransport constructor or to MultiplexTransport.create; " +
        'driving the socket by hand on the slot-scoped path, send {"type":"register","aggregate":true} as the very FIRST frame, before any MCP traffic. ' +
        "Install your MCP message handler before either, because the broker sends initialize the moment it accepts the opt-in, and a provider that misses that handshake is dropped from the aggregate silently. " +
        'A stdioUpstreams config entry needs "aggregate": true written explicitly, while mcpServers and mcpbBundles entries are aggregated unless you write "aggregate": false. ' +
        `Never assume an opt-in took: a refused or unrecognized one produces no error. Verify with tools/list on the "${BROKER_AGGREGATE_NAME}" slot, where aggregated tools are named <slot>-<original>.`
    );
}
