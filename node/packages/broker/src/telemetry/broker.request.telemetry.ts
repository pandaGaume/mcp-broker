import { randomBytes, randomUUID } from "node:crypto";
import { ensureTraceparent } from "./trace.context";
import type { ProviderTelemetryDispatcher } from "./telemetry.dispatcher";
import type { IBrokerRequestTelemetryOptions, IBrokerTelemetryIdentity, TelemetryAttributeValue } from "./telemetry.types";
import type { IBrokerReportedResult } from "../authority/broker.authority";

export type BrokerRequestOutcome =
    | "response"
    | "authorization-denied"
    | "admission-denied"
    | "cancelled"
    | "timed-out"
    | "provider-disconnected"
    | "client-disconnected"
    | "broker-stopped"
    | "provider-unavailable";

/** Request lifecycles, distinct from collector transport acknowledgements. */
export interface IBrokerRequestTelemetryStats {
    started: number;
    finished: number;
    active: number;
    responses: number;
    jsonRpcErrors: number;
    toolErrors: number;
    authorizationDenied: number;
    admissionDenied: number;
    cancelled: number;
    timedOut: number;
    providerDisconnected: number;
    clientDisconnected: number;
    brokerStopped: number;
    providerUnavailable: number;
    streamsStarted: number;
    streamsFinished: number;
    activeStreams: number;
}

/** Stored with an existing pending request; finish is idempotent on competing cleanup paths. */
export interface IBrokerRequestTelemetryHandle {
    finish(outcome: BrokerRequestOutcome, response?: unknown): void;
}

function identityValue(value: unknown, fallback: string): string {
    const result = value ?? fallback;
    if (typeof result !== "string" || !result.length || result.length > 256 || [...result].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))
        throw new TypeError("Invalid broker telemetry service identity");
    return result;
}

/** Owns no unbounded request map; handles are attached to the broker's existing pending map. */
export class BrokerRequestTelemetry {
    private readonly identity: IBrokerTelemetryIdentity;
    private readonly excluded: ReadonlySet<string>;
    private readonly counters: IBrokerRequestTelemetryStats = {
        started: 0,
        finished: 0,
        active: 0,
        responses: 0,
        jsonRpcErrors: 0,
        toolErrors: 0,
        authorizationDenied: 0,
        admissionDenied: 0,
        cancelled: 0,
        timedOut: 0,
        providerDisconnected: 0,
        clientDisconnected: 0,
        brokerStopped: 0,
        providerUnavailable: 0,
        streamsStarted: 0,
        streamsFinished: 0,
        activeStreams: 0,
    };

    constructor(
        private readonly dispatcher: ProviderTelemetryDispatcher,
        options: IBrokerRequestTelemetryOptions,
        version: string
    ) {
        this.identity = { serviceName: identityValue(options.serviceName, "mcp-broker"), serviceInstanceId: identityValue(options.serviceInstanceId, randomUUID()), version };
        if (
            options.excludedSlots !== undefined &&
            (!Array.isArray(options.excludedSlots) ||
                options.excludedSlots.length > 1024 ||
                options.excludedSlots.some((slot) => typeof slot !== "string" || !slot.length || slot.length > 2048))
        )
            throw new TypeError("Invalid broker telemetry excluded slots");
        this.excluded = new Set(["_broker", "opentelemetry", ...(options.excludedSlots ?? [])]);
    }

    get stats(): IBrokerRequestTelemetryStats {
        return { ...this.counters };
    }
    get serviceIdentity(): Readonly<IBrokerTelemetryIdentity> {
        return { ...this.identity };
    }

    /** An accepted provider report, not independent evidence that its business operation succeeded. */
    recordAuditResult(result: IBrokerReportedResult): void {
        if (this.excluded.has(result.slot)) return;
        const time = (BigInt(Date.now()) * 1_000_000n).toString();
        this.dispatcher.enqueueBroker(
            result.slot,
            {
                traceId: result.traceId ?? randomBytes(16).toString("hex"),
                spanId: randomBytes(8).toString("hex"),
                name: "mcp.broker.audit.result",
                kind: 1,
                startTimeUnixNano: time,
                endTimeUnixNano: time,
                attributes: {
                    "mcp.broker.slot": result.slot,
                    "mcp.broker.decision_id": result.decisionId,
                    "mcp.broker.report.outcome": result.result,
                    "mcp.broker.report.evidence": "provider-reported",
                    ...(result.correlationId ? { "mcp.broker.correlation_id": result.correlationId } : {}),
                },
                status: { code: 0 },
            },
            this.identity
        );
    }

    begin(slot: string, message: Record<string, unknown>, transport: string, brokerOwn = false): IBrokerRequestTelemetryHandle | undefined {
        if (brokerOwn || this.excluded.has(slot) || (typeof message.id !== "string" && typeof message.id !== "number") || typeof message.method !== "string") return undefined;
        const method = message.method;
        const stream = method === "subscriptions/listen" || method === "events/stream";
        const trace = ensureTraceparent(message);
        const sampled = (Number.parseInt(trace.traceFlags, 16) & 1) !== 0;
        const start = BigInt(Date.now()) * 1_000_000n;
        const monotonic = process.hrtime.bigint();
        if (stream) {
            this.counters.streamsStarted++;
            this.counters.activeStreams++;
        } else {
            this.counters.started++;
            this.counters.active++;
        }
        let finished = false;
        return {
            finish: (outcome, response) => {
                if (finished) return;
                finished = true;
                if (stream) {
                    this.counters.streamsFinished++;
                    this.counters.activeStreams--;
                    return;
                }
                this.counters.finished++;
                this.counters.active--;
                const attributes: Record<string, TelemetryAttributeValue> = {
                    "rpc.system": "jsonrpc",
                    "rpc.method": method.slice(0, 128),
                    "mcp.broker.slot": slot.slice(0, 2048),
                    "mcp.broker.transport": transport,
                    "mcp.broker.outcome": outcome,
                    "mcp.broker.reply.observed": outcome === "response",
                };
                let failure = outcome !== "response";
                if (outcome === "response") {
                    this.counters.responses++;
                    const reply = response as { error?: { code?: unknown }; result?: { isError?: unknown } } | undefined;
                    const rpcError = reply?.error !== undefined && reply.error !== null && typeof reply.error === "object" && !Array.isArray(reply.error);
                    attributes["mcp.broker.jsonrpc.error"] = rpcError;
                    if (rpcError) {
                        this.counters.jsonRpcErrors++;
                        failure = true;
                        if (typeof reply.error?.code === "number" && Number.isSafeInteger(reply.error.code)) attributes["rpc.jsonrpc.error_code"] = reply.error.code;
                    } else if (method === "tools/call" && typeof reply?.result?.isError === "boolean") {
                        attributes["mcp.broker.tool.is_error"] = reply.result.isError;
                        if (reply.result.isError) {
                            this.counters.toolErrors++;
                            failure = true;
                        }
                    }
                } else {
                    const counter = {
                        "authorization-denied": "authorizationDenied",
                        "admission-denied": "admissionDenied",
                        cancelled: "cancelled",
                        "timed-out": "timedOut",
                        "provider-disconnected": "providerDisconnected",
                        "client-disconnected": "clientDisconnected",
                        "broker-stopped": "brokerStopped",
                        "provider-unavailable": "providerUnavailable",
                    } as const;
                    this.counters[counter[outcome]]++;
                }
                if (!sampled) return;
                this.dispatcher.enqueueBroker(
                    slot,
                    {
                        traceId: trace.traceId,
                        spanId: randomBytes(8).toString("hex"),
                        parentSpanId: trace.parentId,
                        name: "mcp.broker.request",
                        kind: 2,
                        startTimeUnixNano: start.toString(),
                        endTimeUnixNano: (start + process.hrtime.bigint() - monotonic).toString(),
                        attributes,
                        status: { code: failure ? 2 : 1 },
                    },
                    this.identity
                );
            },
        };
    }
}
