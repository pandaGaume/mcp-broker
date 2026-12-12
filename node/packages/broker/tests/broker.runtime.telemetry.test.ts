import { afterEach, describe, expect, it, vi } from "vitest";
import { VERSION } from "../src/version";
import type { ReadableStreamReadResult } from "node:stream/web";
import { BrokerRuntimeTelemetry, type IBrokerRuntimeSnapshot } from "../src/telemetry/broker.runtime.telemetry";

const delay = vi.hoisted(() => ({ mean: NaN, max: 0, enable: vi.fn(), disable: vi.fn(), reset: vi.fn() }));
vi.mock("node:perf_hooks", () => ({ monitorEventLoopDelay: vi.fn(() => delay) }));

interface Point {
    timeUnixNano: string;
    startTimeUnixNano?: string;
    asDouble: number;
}
interface Metric {
    name: string;
    unit: string;
    gauge?: { dataPoints: Point[] };
    sum?: { aggregationTemporality: number; isMonotonic: boolean; dataPoints: Point[] };
}
interface Payload {
    resourceMetrics: {
        resource: { attributes: { key: string; value: { stringValue: string } }[] };
        scopeMetrics: { scope: { name: string }; metrics: Metric[] }[];
    }[];
}

const samplers: BrokerRuntimeTelemetry[] = [];
const empty = (): IBrokerRuntimeSnapshot => ({ gauges: {}, counters: {} });
const endpoint = "http://127.0.0.1:4318/v1/metrics";
const ack = (value: unknown = {}, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((settle) => {
        resolve = settle;
    });
    return { promise, resolve };
}

function sampler(fetcher: typeof fetch, snapshot = empty, options: Partial<ConstructorParameters<typeof BrokerRuntimeTelemetry>[0]> = {}): BrokerRuntimeTelemetry {
    const result = new BrokerRuntimeTelemetry({ endpoint, fetch: fetcher, intervalMs: 1000, ...options }, snapshot);
    samplers.push(result);
    return result;
}

function payload(fetcher: ReturnType<typeof vi.fn>, index = 0): Payload {
    return JSON.parse(fetcher.mock.calls[index]![1].body as string) as Payload;
}

function metrics(fetcher: ReturnType<typeof vi.fn>, index = 0): Metric[] {
    return payload(fetcher, index).resourceMetrics[0]!.scopeMetrics[0]!.metrics;
}

async function settle(): Promise<void> {
    for (let index = 0; index < 8; index++) await Promise.resolve();
}

afterEach(async () => {
    for (const item of samplers) await item.stop();
    samplers.length = 0;
    vi.useRealTimers();
    vi.restoreAllMocks();
    delay.mean = NaN;
    delay.max = 0;
    vi.clearAllMocks();
});

describe("bounded broker runtime telemetry", () => {
    it("exports process gauges and cumulative CPU separately from broker-counter epoch", async () => {
        vi.spyOn(Date, "now").mockReturnValue(200_000);
        vi.spyOn(process, "uptime").mockReturnValue(20);
        vi.spyOn(process, "cpuUsage").mockReturnValue({ user: 1_250_000, system: 500_000 });
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ack());
        const item = sampler(fetcher, () => ({ gauges: { "mcp.broker.clients": 3 }, counters: { "mcp.broker.requests.completed": 12 } }), {
            serviceName: "integration-broker",
            serviceInstanceId: "instance-one",
            brokerStartTimeUnixNano: "190000000000",
            headers: { Authorization: "Bearer source-secret", "Content-Type": "ignored/type" },
        });
        item.start();
        await item.sample();
        const sent = metrics(fetcher);
        const cpu = sent.find((metric) => metric.name === "process.cpu.user.time")!;
        expect(cpu).toMatchObject({
            unit: "s",
            sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [{ startTimeUnixNano: "180000000000", timeUnixNano: "200000000000", asDouble: 1.25 }] },
        });
        expect(sent.find((metric) => metric.name === "mcp.broker.requests.completed")?.sum?.dataPoints[0]?.startTimeUnixNano).toBe("190000000000");
        expect(sent.find((metric) => metric.name === "mcp.broker.clients")?.gauge?.dataPoints[0]?.asDouble).toBe(3);
        expect(sent.find((metric) => metric.name === "process.memory.usage")?.unit).toBe("By");
        expect(sent.some((metric) => metric.name.startsWith("nodejs.event_loop.delay."))).toBe(false);
        const resource = payload(fetcher).resourceMetrics[0]!;
        expect(Object.fromEntries(resource.resource.attributes.map((attribute) => [attribute.key, attribute.value.stringValue]))).toEqual({
            "service.name": "integration-broker",
            "service.namespace": "mcp-broker",
            "service.version": VERSION,
            "service.instance.id": "instance-one",
            "mcp.telemetry.origin": "broker",
        });
        expect(resource.scopeMetrics[0]!.scope.name).toBe("@cyanmycelium/mcp-broker.runtime");
        const request = fetcher.mock.calls[0]![1]!;
        expect(request.method).toBe("POST");
        expect(new Headers(request.headers).get("content-type")).toBe("application/json");
        expect(new Headers(request.headers).get("authorization")).toBe("Bearer source-secret");
        expect(item.stats).toMatchObject({ inFlight: false, exportedPoints: sent.length, rejectedPoints: 0, exportErrors: 0 });
    });

    it("publishes measured event-loop delay in seconds only after observations exist", async () => {
        const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => ack());
        const item = sampler(fetcher);
        item.start();
        await item.sample();
        delay.mean = 20_000_000;
        delay.max = 40_000_000;
        await item.sample();
        expect(metrics(fetcher, 1).find((metric) => metric.name === "nodejs.event_loop.delay.mean")).toMatchObject({
            unit: "s",
            gauge: { dataPoints: [{ asDouble: 0.02 }] },
        });
        expect(metrics(fetcher, 1).find((metric) => metric.name === "nodejs.event_loop.delay.max")?.gauge?.dataPoints[0]?.asDouble).toBe(0.04);
        expect(delay.reset).toHaveBeenCalled();
    });

    it("bounds snapshot cardinality and rejects invalid, inherited, duplicate or unsafe counters", async () => {
        const gauges = Object.fromEntries(Array.from({ length: 70 }, (_, index) => ["mcp.broker.gauge_" + index, index]));
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ack());
        const inherited = Object.create({ "mcp.broker.inherited": 5 }) as Record<string, number>;
        Object.assign(inherited, {
            "mcp.broker.gauge_0": 8,
            "mcp.broker.requests": 5,
            "mcp.broker.fraction": 1.25,
            "mcp.broker.unsafe": Number.MAX_SAFE_INTEGER + 1,
            "mcp.broker.negative": -1,
            "mcp.broker.nan": NaN,
            "bad.namespace": 1,
            ["mcp.broker.invalid\n"]: 1,
        });
        const item = sampler(fetcher, () => ({ gauges, counters: inherited }));
        item.start();
        await item.sample();
        const names = metrics(fetcher).map((metric) => metric.name);
        expect(names.filter((name) => name.startsWith("mcp.broker.gauge_"))).toHaveLength(64);
        expect(names.filter((name) => name === "mcp.broker.gauge_0")).toHaveLength(1);
        expect(names).toContain("mcp.broker.requests");
        for (const name of ["mcp.broker.inherited", "mcp.broker.fraction", "mcp.broker.unsafe", "mcp.broker.negative", "mcp.broker.nan", "bad.namespace", "mcp.broker.invalid\n"])
            expect(names).not.toContain(name);
        expect(names.length).toBeLessThanOrEqual(136);
    });

    it("counts partial success separately from destination-acknowledged points", async () => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ack({ partialSuccess: { rejectedDataPoints: "2", errorMessage: "No capacity" } }));
        const item = sampler(fetcher);
        item.start();
        await item.sample();
        expect(item.stats).toMatchObject({ exportedPoints: metrics(fetcher).length - 2, rejectedPoints: 2, exportErrors: 0 });
    });

    it.each([null, {}, { rejectedDataPoints: 0 }, { rejectedDataPoints: null }])("accepts absent/null/default partial-success presence: %j", async (partialSuccess) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ack({ partialSuccess }));
        const item = sampler(fetcher);
        item.start();
        await item.sample();
        expect(item.stats).toMatchObject({ exportedPoints: metrics(fetcher).length, rejectedPoints: 0, exportErrors: 0 });
    });

    it.each([-1, 0.5, "many", "999999999999999", 999, [], true])("fails closed on invalid rejection count: %j", async (rejectedDataPoints) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ack({ partialSuccess: { rejectedDataPoints } }));
        const item = sampler(fetcher);
        item.start();
        await item.sample();
        expect(item.stats).toMatchObject({ exportedPoints: 0, rejectedPoints: 0, exportErrors: 1 });
    });

    it.each([
        () => ack({}, 201),
        () => ack({}, 500),
        () => new Response(null, { status: 204 }),
        () => new Response("{}", { status: 200 }),
        () => new Response("", { headers: { "content-type": "application/json" } }),
        () => ack([]),
        () => ack(null),
        () => ack({ partialSuccess: [] }),
        () => new Response('{"unknown":"' + "x".repeat(65_536) + '"}', { headers: { "content-type": "application/json" } }),
        () => new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } }),
    ])("refuses nonstandard, malformed or oversized acknowledgements", async (response) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
        const item = sampler(fetcher);
        item.start();
        await item.sample();
        expect(item.stats).toMatchObject({ exportedPoints: 0, rejectedPoints: 0, exportErrors: 1, inFlight: false });
    });

    it("stops promptly even if fetch ignores cancellation, retaining the occupied reservation", async () => {
        const future = deferred<Response>();
        const fetcher = vi.fn<typeof fetch>().mockReturnValue(future.promise);
        const item = sampler(fetcher);
        item.start();
        void item.sample();
        item.start();
        expect(fetcher).toHaveBeenCalledTimes(1);
        const stopping = item.stop();
        await stopping;
        expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
        expect(item.stats).toMatchObject({ inFlight: true, exportedPoints: 0, exportErrors: 0 });
        item.start();
        await item.sample();
        expect(fetcher).toHaveBeenCalledTimes(1);
        future.resolve(ack());
        await settle();
        expect(item.stats.inFlight).toBe(false);
    });

    it("timeouts do not multiply outstanding sends when injected fetch ignores abort", async () => {
        vi.useFakeTimers();
        const future = deferred<Response>();
        const fetcher = vi
            .fn<typeof fetch>()
            .mockReturnValueOnce(future.promise)
            .mockImplementation(async () => ack());
        const item = sampler(fetcher, empty, { timeoutMs: 25 });
        item.start();
        const pending = item.sample();
        await vi.advanceTimersByTimeAsync(25);
        await pending;
        expect(item.stats).toMatchObject({ exportErrors: 1, inFlight: true, exportedPoints: 0 });
        await item.sample();
        await vi.advanceTimersByTimeAsync(1000);
        expect(fetcher).toHaveBeenCalledTimes(1);
        future.resolve(ack());
        await settle();
        await item.sample();
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(item.stats.exportedPoints).toBeGreaterThan(0);
        expect(item.stats.rejectedPoints).toBe(0);
    });

    it("stop cannot be pinned by an ACK reader and cancel method that both ignore abort", async () => {
        const read = deferred<ReadableStreamReadResult<Uint8Array>>();
        const reader = { read: vi.fn(() => read.promise), cancel: vi.fn(() => new Promise<void>(() => {})), releaseLock: vi.fn() };
        const response = { status: 200, headers: new Headers({ "content-type": "application/json" }), body: { getReader: () => reader } } as unknown as Response;
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
        const item = sampler(fetcher);
        item.start();
        await settle();
        expect(reader.read).toHaveBeenCalledTimes(1);
        await item.stop();
        expect(reader.cancel).toHaveBeenCalled();
        expect(item.stats).toMatchObject({ inFlight: true, exportedPoints: 0, exportErrors: 0 });
        read.resolve({ done: true, value: undefined });
        await settle();
        expect(reader.releaseLock).toHaveBeenCalled();
        expect(item.stats.inFlight).toBe(false);
    });

    it("times out a stalled ACK body after headers, not only the initial fetch", async () => {
        vi.useFakeTimers();
        const read = deferred<ReadableStreamReadResult<Uint8Array>>();
        const reader = { read: () => read.promise, cancel: vi.fn(async () => {}), releaseLock: vi.fn() };
        const response = { status: 200, headers: new Headers({ "content-type": "application/json" }), body: { getReader: () => reader } } as unknown as Response;
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
        const item = sampler(fetcher, empty, { timeoutMs: 20 });
        item.start();
        const pending = item.sample();
        await vi.advanceTimersByTimeAsync(20);
        await pending;
        expect(item.stats).toMatchObject({ exportErrors: 1, inFlight: true, exportedPoints: 0 });
        expect(reader.cancel).toHaveBeenCalled();
        read.resolve({ done: true, value: undefined });
        await settle();
    });

    it("stop-before-start is harmless and restart preserves the broker counter epoch", async () => {
        const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => ack());
        const item = sampler(fetcher, () => ({ gauges: {}, counters: { "mcp.broker.requests": 3 } }));
        await item.stop();
        await item.sample();
        expect(fetcher).not.toHaveBeenCalled();
        item.start();
        await item.sample();
        const before = metrics(fetcher)[6]?.sum?.dataPoints[0]?.startTimeUnixNano;
        await item.stop();
        item.start();
        await item.sample();
        expect(metrics(fetcher, 1)[6]?.sum?.dataPoints[0]?.startTimeUnixNano).toBe(before);
    });

    it("contains callback failures and never exports arbitrary source text", async () => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ack());
        const item = sampler(fetcher, () => {
            throw new Error("DO_NOT_LOG");
        });
        item.start();
        await item.sample();
        expect(fetcher).not.toHaveBeenCalled();
        expect(item.stats).toMatchObject({ exportErrors: 1, inFlight: false });
        expect(JSON.stringify(item.stats)).not.toContain("DO_NOT_LOG");
    });

    it.each([
        { endpoint: "ftp://example.test/metrics" },
        { endpoint: "http://user:DO_NOT_LOG@example.test/metrics" },
        { intervalMs: 99 },
        { timeoutMs: 0 },
        { serviceName: "bad\nname" },
        { serviceInstanceId: "\u0000" },
        { brokerStartTimeUnixNano: "-1" },
        { brokerStartTimeUnixNano: 1 as unknown as string },
        { brokerStartTimeUnixNano: "18446744073709551616" },
    ])("validates configured bounds and identity: %j", (options) => {
        expect(() => new BrokerRuntimeTelemetry({ endpoint, ...options }, empty)).toThrow();
    });
});
