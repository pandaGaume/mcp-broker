import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { VERSION } from "../version";

/** Fixed-name counters and gauges supplied by the existing broker state. */
export interface IBrokerRuntimeSnapshot {
    gauges: Readonly<Record<string, number>>;
    /** Monotonic totals since brokerStartTimeUnixNano, not tool business results. */
    counters: Readonly<Record<string, number>>;
}

/** Independent, opt-in OTLP metrics path; no SDK or collector is installed. */
export interface IBrokerRuntimeTelemetryOptions {
    /** Full OTLP/HTTP JSON metrics endpoint. */
    endpoint: string;
    headers?: Readonly<Record<string, string>>;
    timeoutMs?: number;
    /** At least 100 ms. Defaults to 10 seconds. */
    intervalMs?: number;
    serviceName?: string;
    serviceInstanceId?: string;
    /** Epoch of the cumulative broker counters, independent of process CPU time. */
    brokerStartTimeUnixNano?: string;
    /** Platform/test injection; defaults to global fetch. */
    fetch?: typeof fetch;
}

export interface IBrokerRuntimeTelemetryStats {
    enabled: boolean;
    /** Includes I/O still holding its reservation after an uncooperative timeout. */
    inFlight: boolean;
    /** Data points acknowledged by the destination, not successful tool commands. */
    exportedPoints: number;
    rejectedPoints: number;
    exportErrors: number;
    skippedSamples: number;
}

function positive(value: number | undefined, fallback: number, minimum: number, name: string): number {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result < minimum || result > 3_600_000) throw new RangeError(name + " is outside the supported range");
    return result;
}

function identity(value: string | undefined, fallback: string): string {
    const result = value ?? fallback;
    if (typeof result !== "string" || !result.length || result.length > 256 || Array.from(result).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
        throw new TypeError("Invalid broker runtime telemetry identity");
    return result;
}

function counterEpoch(value: string | undefined): string {
    if (value === undefined) return (BigInt(Date.now()) * 1_000_000n).toString();
    if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/u.test(value) || BigInt(value) > 2n ** 64n - 1n) throw new TypeError("Invalid broker runtime counter epoch");
    return value;
}

/** Samples only fixed process and broker state. One export in flight, no retry queue. */
export class BrokerRuntimeTelemetry {
    private readonly options: Required<Pick<IBrokerRuntimeTelemetryOptions, "endpoint" | "intervalMs" | "timeoutMs" | "serviceName" | "serviceInstanceId" | "fetch">>;
    private readonly headers: Readonly<Record<string, string>>;
    private readonly delay = monitorEventLoopDelay({ resolution: 20 });
    private readonly processStartedAt: string;
    private readonly brokerStartedAt: string;
    private timer: ReturnType<typeof setInterval> | undefined;
    private pending: Promise<void> | undefined;
    /** Retain the reservation if a custom fetch/body ignores cancellation. */
    private operation: Promise<Record<string, unknown>> | undefined;
    private controller: AbortController | undefined;
    private stopped = true;
    private readonly counts = { exportedPoints: 0, rejectedPoints: 0, exportErrors: 0, skippedSamples: 0 };

    constructor(
        options: IBrokerRuntimeTelemetryOptions,
        private readonly snapshot: () => IBrokerRuntimeSnapshot
    ) {
        const url = new URL(options.endpoint);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
            throw new TypeError("Runtime telemetry requires an HTTP(S) endpoint without URL credentials");
        this.options = {
            endpoint: url.toString(),
            intervalMs: positive(options.intervalMs, 10_000, 100, "intervalMs"),
            timeoutMs: positive(options.timeoutMs, 5_000, 1, "timeoutMs"),
            serviceName: identity(options.serviceName, "mcp-broker"),
            serviceInstanceId: identity(options.serviceInstanceId, randomUUID()),
            fetch: options.fetch ?? fetch,
        };
        this.headers = { ...options.headers };
        // process.cpuUsage() is cumulative from process start, including embedded hosts.
        this.processStartedAt = (BigInt(Math.floor(Date.now() - process.uptime() * 1000)) * 1_000_000n).toString();
        this.brokerStartedAt = counterEpoch(options.brokerStartTimeUnixNano);
    }

    get stats(): IBrokerRuntimeTelemetryStats {
        return { enabled: true, inFlight: Boolean(this.pending || this.operation), ...this.counts };
    }

    start(): void {
        if (!this.stopped) return;
        this.stopped = false;
        this.delay.reset();
        this.delay.enable();
        this.timer = setInterval(() => {
            void this.sample();
        }, this.options.intervalMs).unref();
        void this.sample();
    }

    async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        this.delay.disable();
        this.controller?.abort();
        // The raced operation settles even if injected I/O never honors abort.
        await this.pending;
    }

    /** Explicit sampling supports bounded validation without a high-frequency timer. */
    sample(): Promise<void> {
        if (this.stopped) return Promise.resolve();
        if (this.pending) {
            this.counts.skippedSamples++;
            return this.pending;
        }
        if (this.operation) {
            this.counts.skippedSamples++;
            return Promise.resolve();
        }
        this.pending = this.exportSample()
            .catch(() => {
                if (!this.stopped) this.counts.exportErrors++;
            })
            .finally(() => {
                this.pending = undefined;
            });
        return this.pending;
    }

    private async exportSample(): Promise<void> {
        const now = (BigInt(Date.now()) * 1_000_000n).toString();
        const memory = process.memoryUsage();
        const cpu = process.cpuUsage();
        const metrics: Record<string, unknown>[] = [];
        const gauge = (name: string, value: number, unit: string) => {
            if (Number.isFinite(value) && value >= 0) metrics.push({ name, unit, gauge: { dataPoints: [{ timeUnixNano: now, asDouble: value }] } });
        };
        const sum = (name: string, value: number, unit: string, startTimeUnixNano: string) => {
            if (Number.isFinite(value) && value >= 0)
                metrics.push({ name, unit, sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [{ startTimeUnixNano, timeUnixNano: now, asDouble: value }] } });
        };
        gauge("process.memory.usage", memory.rss, "By");
        gauge("nodejs.memory.heap.used", memory.heapUsed, "By");
        gauge("nodejs.memory.heap.total", memory.heapTotal, "By");
        sum("process.cpu.user.time", cpu.user / 1_000_000, "s", this.processStartedAt);
        sum("process.cpu.system.time", cpu.system / 1_000_000, "s", this.processStartedAt);
        gauge("process.uptime", process.uptime(), "s");
        // No sample yet is unknown, rather than a zero-delay assertion.
        if (Number.isFinite(this.delay.mean)) {
            gauge("nodejs.event_loop.delay.mean", this.delay.mean / 1_000_000_000, "s");
            gauge("nodejs.event_loop.delay.max", this.delay.max / 1_000_000_000, "s");
        }
        this.delay.reset();
        const snapshot = this.snapshot();
        const valid = (name: string) => /^mcp\.broker\.[a-zA-Z0-9._]{1,120}$/u.test(name);
        const names = new Set<string>();
        // Stop enumerating at the budget, without allocating an unbounded entries array.
        const append = (values: Readonly<Record<string, number>>, counter: boolean) => {
            let considered = 0;
            for (const name in values) {
                if (!Object.hasOwn(values, name)) continue;
                if (++considered > 64) break;
                if (!valid(name) || names.has(name)) continue;
                if (counter && !Number.isSafeInteger(values[name])) continue;
                names.add(name);
                if (counter) sum(name, values[name], "1", this.brokerStartedAt);
                else gauge(name, values[name], "1");
            }
        };
        append(snapshot.gauges, false);
        append(snapshot.counters, true);
        const attributes = [
            { key: "service.name", value: { stringValue: this.options.serviceName } },
            { key: "service.namespace", value: { stringValue: "mcp-broker" } },
            { key: "service.instance.id", value: { stringValue: this.options.serviceInstanceId } },
            { key: "service.version", value: { stringValue: VERSION } },
            { key: "mcp.telemetry.origin", value: { stringValue: "broker" } },
        ];
        const controller = new AbortController();
        this.controller = controller;
        const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs).unref();
        let onAbort: (() => void) | undefined;
        try {
            const body = JSON.stringify({ resourceMetrics: [{ resource: { attributes }, scopeMetrics: [{ scope: { name: "@cyanmycelium/mcp-broker.runtime" }, metrics }] }] });
            const operation = this.send(body, controller.signal);
            this.operation = operation;
            // A timeout releases callers but cannot multiply uncooperative sends.
            void operation
                .finally(() => {
                    if (this.operation === operation) this.operation = undefined;
                })
                .catch(() => {});
            const acknowledgement = await Promise.race([
                operation,
                new Promise<never>((_, reject) => {
                    onAbort = () => reject(new Error("Runtime metrics export cancelled"));
                    controller.signal.addEventListener("abort", onAbort, { once: true });
                    if (controller.signal.aborted) onAbort();
                }),
            ]);
            const partial = acknowledgement.partialSuccess;
            if (partial !== undefined && partial !== null && (typeof partial !== "object" || Array.isArray(partial))) throw new Error("Invalid runtime metrics acknowledgement");
            const rejected = (partial as { rejectedDataPoints?: unknown } | undefined)?.rejectedDataPoints ?? "0";
            if (!(typeof rejected === "string" && /^\d{1,15}$/u.test(rejected)) && !(typeof rejected === "number" && Number.isSafeInteger(rejected)))
                throw new Error("Invalid runtime rejection count");
            const count = Number(rejected);
            if (!Number.isSafeInteger(count) || count < 0 || count > metrics.length) throw new Error("Invalid runtime rejection count");
            this.counts.exportedPoints += metrics.length - count;
            this.counts.rejectedPoints += count;
        } finally {
            if (onAbort) controller.signal.removeEventListener("abort", onAbort);
            clearTimeout(timeout);
            this.controller = undefined;
        }
    }

    private async send(body: string, signal: AbortSignal): Promise<Record<string, unknown>> {
        const headers = new Headers(this.headers);
        headers.set("content-type", "application/json");
        const response = await this.options.fetch(this.options.endpoint, {
            method: "POST",
            headers,
            body,
            signal,
        });
        if (signal.aborted || response.status !== 200 || response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
            void response.body?.cancel().catch(() => {});
            throw new Error("Runtime metrics transport failed");
        }
        return this.readAck(response, signal);
    }

    private async readAck(response: Response, signal: AbortSignal): Promise<Record<string, unknown>> {
        if (!response.body) throw new Error("Invalid runtime metrics acknowledgement");
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        const aborted = () => {
            void reader.cancel().catch(() => {});
        };
        signal.addEventListener("abort", aborted, { once: true });
        try {
            if (signal.aborted) throw new Error("Runtime metrics acknowledgement cancelled");
            let complete = false;
            while (!complete) {
                const part = await reader.read();
                if (signal.aborted) throw new Error("Runtime metrics acknowledgement cancelled");
                if (part.done) {
                    complete = true;
                    continue;
                }
                size += part.value.length;
                if (size > 65536) {
                    void reader.cancel().catch(() => {});
                    throw new Error("Runtime metrics acknowledgement too large");
                }
                chunks.push(part.value);
            }
            const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
            if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid runtime metrics acknowledgement");
            return value as Record<string, unknown>;
        } finally {
            signal.removeEventListener("abort", aborted);
            reader.releaseLock();
        }
    }
}
