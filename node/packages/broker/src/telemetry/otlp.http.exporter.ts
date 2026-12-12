import type { IProviderTelemetryExporter, IProviderTelemetryExportResult, IProviderTelemetryRecord, ITelemetrySpan, TelemetryAttributeValue } from "./telemetry.types";

export interface IOtlpHttpTraceExporterOptions {
    /** Full OTLP/HTTP traces endpoint, usually http://collector:4318/v1/traces. */
    endpoint: string;
    headers?: Readonly<Record<string, string>>;
    /** Abort one export after this duration. @default 5000 */
    timeoutMs?: number;
    /** Resource service.namespace value. @default "mcp-broker.provider" */
    serviceNamespace?: string;
    /** Test or platform injection point. Defaults to global fetch. */
    fetch?: typeof fetch;
}

interface IOtlpAnyValue {
    stringValue?: string;
    boolValue?: boolean;
    doubleValue?: number;
    intValue?: string;
}

function anyValue(value: TelemetryAttributeValue): IOtlpAnyValue {
    if (typeof value === "string") return { stringValue: value };
    if (typeof value === "boolean") return { boolValue: value };
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
}

function keyValues(attributes: Readonly<Record<string, TelemetryAttributeValue>> | undefined): Array<{ key: string; value: IOtlpAnyValue }> {
    return Object.entries(attributes ?? {}).map(([key, value]) => ({ key, value: anyValue(value) }));
}

function otlpSpan(span: ITelemetrySpan): Record<string, unknown> {
    return {
        traceId: span.traceId,
        spanId: span.spanId,
        ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
        name: span.name,
        kind: span.kind ?? 0,
        startTimeUnixNano: span.startTimeUnixNano,
        endTimeUnixNano: span.endTimeUnixNano,
        attributes: keyValues(span.attributes),
        events: (span.events ?? []).map((event) => ({
            name: event.name,
            timeUnixNano: event.timeUnixNano,
            attributes: keyValues(event.attributes),
        })),
        ...(span.status === undefined ? {} : { status: span.status }),
    };
}

/** Bound response bytes before decoding an untrusted collector acknowledgement. */
function bestEffortCancel(cancel: () => Promise<unknown>): void {
    try {
        void cancel().catch(() => undefined);
    } catch {
        /* Cancellation must not extend an export deadline. */
    }
}

async function acknowledgement(response: Response, count: number, signal: AbortSignal): Promise<IProviderTelemetryExportResult> {
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    if (reader) {
        const aborted = () => bestEffortCancel(() => reader.cancel());
        signal.addEventListener("abort", aborted, { once: true });
        try {
            if (signal.aborted) {
                aborted();
                signal.throwIfAborted();
            }
            let next = await reader.read();
            while (!next.done) {
                length += next.value.length;
                if (length > 8192) {
                    bestEffortCancel(() => reader.cancel());
                    throw new Error("OTLP acknowledgement exceeds the response byte limit");
                }
                chunks.push(next.value);
                next = await reader.read();
            }
        } finally {
            signal.removeEventListener("abort", aborted);
            try {
                reader.releaseLock();
            } catch {
                /* A noncooperative injected read may still own the lock. */
            }
        }
    }
    signal.throwIfAborted();
    let value: unknown;
    try {
        value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length)));
    } catch {
        throw new Error("Invalid OTLP JSON acknowledgement");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid OTLP JSON acknowledgement");
    const partial = (value as { partialSuccess?: unknown }).partialSuccess;
    if (partial === undefined || partial === null) return { accepted: count, rejected: 0 };
    if (!partial || typeof partial !== "object" || Array.isArray(partial)) throw new Error("Invalid OTLP partial-success acknowledgement");
    const raw = (partial as { rejectedSpans?: unknown }).rejectedSpans ?? 0;
    if (typeof raw !== "number" && (typeof raw !== "string" || !/^(0|[1-9][0-9]*)$/.test(raw))) throw new Error("Invalid OTLP rejected span count");
    const rejected = Number(raw);
    if (!Number.isSafeInteger(rejected) || rejected < 0 || rejected > count) throw new Error("Invalid OTLP rejected span count");
    return { accepted: count - rejected, rejected };
}

/** Minimal dependency-free OTLP/HTTP JSON trace exporter for provider telemetry. */
export class OtlpHttpTraceExporter implements IProviderTelemetryExporter {
    private readonly _endpoint: string;
    private readonly _timeoutMs: number;
    private readonly _fetch: typeof fetch;
    private readonly _headers: Readonly<Record<string, string>>;
    private readonly _serviceNamespace: string;
    /** A noncooperative injected fetch cannot accumulate additional export operations. */
    private _operation: Promise<IProviderTelemetryExportResult> | undefined;

    constructor(options: IOtlpHttpTraceExporterOptions) {
        this._endpoint = new URL(options.endpoint).toString();
        this._timeoutMs = options.timeoutMs ?? 5000;
        if (!Number.isSafeInteger(this._timeoutMs) || this._timeoutMs <= 0) throw new RangeError("timeoutMs must be a positive safe integer");
        this._fetch = options.fetch ?? fetch;
        this._headers = options.headers ?? {};
        this._serviceNamespace = options.serviceNamespace ?? "mcp-broker.provider";
    }

    async export(records: readonly IProviderTelemetryRecord[]): Promise<IProviderTelemetryExportResult> {
        if (records.length === 0) return { accepted: 0, rejected: 0 };
        if (this._operation) throw new Error("An earlier OTLP export is still pending");
        const byResource = new Map<string, IProviderTelemetryRecord[]>();
        for (const record of records) {
            const key =
                record.origin === "broker" && record.broker
                    ? `broker\u0000${record.broker.serviceName}\u0000${record.broker.serviceInstanceId}`
                    : `provider\u0000${record.principal ?? ""}\u0000${record.slot}`;
            const group = byResource.get(key) ?? [];
            group.push(record);
            byResource.set(key, group);
        }
        const body = {
            resourceSpans: [...byResource.values()].map((spans) => {
                const first = spans[0]!;
                return {
                    resource: {
                        attributes:
                            first.origin === "broker" && first.broker
                                ? [
                                      { key: "service.name", value: { stringValue: first.broker.serviceName } },
                                      { key: "service.namespace", value: { stringValue: "mcp-broker" } },
                                      { key: "service.instance.id", value: { stringValue: first.broker.serviceInstanceId } },
                                      { key: "service.version", value: { stringValue: first.broker.version } },
                                  ]
                                : [
                                      { key: "service.name", value: { stringValue: first.principal ?? first.slot } },
                                      { key: "service.namespace", value: { stringValue: this._serviceNamespace } },
                                      { key: "service.instance.id", value: { stringValue: first.slot } },
                                      { key: "mcp.provider.slot", value: { stringValue: first.slot } },
                                      ...(first.principal ? [{ key: "mcp.provider.principal", value: { stringValue: first.principal } }] : []),
                                  ],
                    },
                    scopeSpans: [
                        {
                            scope: { name: first.origin === "broker" ? "@cyanmycelium/mcp-broker.requests" : "@cyanmycelium/mcp-broker.telemetry" },
                            spans: spans.map((record) => otlpSpan(record.span)),
                        },
                    ],
                };
            }),
        };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this._timeoutMs);
        timer.unref?.();
        let onAbort: (() => void) | undefined;
        const deadline = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(new Error(`OTLP/HTTP export timed out after ${this._timeoutMs}ms`));
            controller.signal.addEventListener("abort", onAbort, { once: true });
        });
        const operation = (async () => {
            const headers = new Headers(this._headers);
            headers.set("content-type", "application/json");
            const response = await this._fetch(this._endpoint, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
            if (controller.signal.aborted) {
                if (response.body) bestEffortCancel(() => response.body!.cancel());
                controller.signal.throwIfAborted();
            }
            if (response.status !== 200) {
                if (response.body) bestEffortCancel(() => response.body!.cancel());
                throw new Error(`OTLP/HTTP export failed with ${response.status}`);
            }
            if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
                if (response.body) bestEffortCancel(() => response.body!.cancel());
                throw new Error("OTLP/HTTP JSON export requires an application/json acknowledgement");
            }
            return acknowledgement(response, records.length, controller.signal);
        })();
        this._operation = operation;
        const settled = () => {
            if (this._operation === operation) this._operation = undefined;
        };
        void operation.then(settled, settled);
        try {
            return await Promise.race([operation, deadline]);
        } finally {
            clearTimeout(timer);
            if (onAbort) controller.signal.removeEventListener("abort", onAbort);
        }
    }
}
