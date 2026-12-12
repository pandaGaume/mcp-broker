import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { MCP_META, McpClient } from "@cyanmycelium/mcp-core";
import { StreamableHttpTransport } from "@cyanmycelium/mcp-core/node";
import { DirectTransport } from "@cyanmycelium/mcp-broker-provider";
import { startTestBroker, type ITestBroker, type ITestBrokerOptions } from "../src/testing/index";
import { BrokerRequestTelemetry } from "../src/telemetry/broker.request.telemetry";
import { OtlpHttpTraceExporter } from "../src/telemetry/otlp.http.exporter";
import { ProviderTelemetryDispatcher } from "../src/telemetry/telemetry.dispatcher";
import type { IProviderTelemetryRecord } from "../src/telemetry/telemetry.types";

const traceparent = "00-0123456789abcdef0123456789abcdef-1234567890abcdef-01";
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
    for (const stop of cleanup.splice(0).reverse()) await stop();
});

function tracker(options: { excludedSlots?: readonly string[] } = {}) {
    const records: IProviderTelemetryRecord[] = [];
    const dispatcher = new ProviderTelemetryDispatcher({
        exporter: {
            export: (batch) => {
                records.push(...batch);
            },
        },
    });
    const telemetry = new BrokerRequestTelemetry(dispatcher, { serviceName: "broker-test", serviceInstanceId: "instance-a", ...options }, "1.16.0");
    cleanup.push(() => dispatcher.close());
    return { records, dispatcher, telemetry };
}

describe("broker-owned request spans", () => {
    it("keeps caller propagation intact, distinguishes the observed RPC and tool result, and finishes once", async () => {
        const { telemetry, records, dispatcher } = tracker();
        const request = { id: 1, method: "tools/call", params: { name: "work", arguments: { secret: "private arguments" }, _meta: { traceparent } } };
        const handle = telemetry.begin("plant", request, "http-session")!;
        expect(request.params._meta.traceparent).toBe(traceparent);
        handle.finish("response", { result: { isError: false, content: [{ type: "text", text: "private tool output; exit_code=9" }] } });
        handle.finish("timed-out");
        await dispatcher.flush();
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
            origin: "broker",
            broker: { serviceName: "broker-test", serviceInstanceId: "instance-a" },
            span: {
                traceId: "0123456789abcdef0123456789abcdef",
                parentSpanId: "1234567890abcdef",
                name: "mcp.broker.request",
                attributes: { "mcp.broker.reply.observed": true, "mcp.broker.jsonrpc.error": false, "mcp.broker.tool.is_error": false },
            },
        });
        expect(records[0]?.span.spanId).not.toBe("1234567890abcdef");
        expect(JSON.stringify(records)).not.toContain("private");
        expect(JSON.stringify(records)).not.toContain("exit_code");
        expect(telemetry.stats).toMatchObject({ started: 1, finished: 1, active: 0, responses: 1, timedOut: 0, toolErrors: 0 });
    });

    it("does not infer business success when isError is absent and distinguishes a JSON-RPC error", async () => {
        const { telemetry, records, dispatcher } = tracker();
        telemetry.begin("plant", { id: 1, method: "tools/call" }, "ws")!.finish("response", { result: { structuredContent: { exit_code: 9 } } });
        telemetry.begin("plant", { id: 2, method: "tools/call" }, "ws")!.finish("response", { error: { code: -32001, message: "private RPC diagnostic" } });
        await dispatcher.flush();
        expect(records[0]?.span.attributes).not.toHaveProperty("mcp.broker.tool.is_error");
        expect(records[1]?.span.attributes).toMatchObject({ "mcp.broker.jsonrpc.error": true, "rpc.jsonrpc.error_code": -32001 });
        expect(records[1]?.span.status?.code).toBe(2);
        expect(telemetry.stats.jsonRpcErrors).toBe(1);
    });

    it("counts long-lived streams separately and respects exclusions and unsampled context", async () => {
        const { telemetry, records, dispatcher } = tracker({ excludedSlots: ["telemetry-custom"] });
        for (const slot of ["_broker", "opentelemetry", "telemetry-custom"]) expect(telemetry.begin(slot, { id: 1, method: "tools/list" }, "ws")).toBeUndefined();
        expect(telemetry.begin("plant", { id: 1, method: "tools/list" }, "broker", true)).toBeUndefined();
        const stream = telemetry.begin("plant", { id: 1, method: "events/stream" }, "http-exchange")!;
        expect(telemetry.stats).toMatchObject({ started: 0, active: 0, streamsStarted: 1, activeStreams: 1 });
        stream.finish("cancelled");
        stream.finish("response");
        telemetry.begin("plant", { id: 2, method: "tools/list", params: { _meta: { traceparent: traceparent.slice(0, -2) + "00" } } }, "ws")!.finish("response", { result: {} });
        await dispatcher.flush();
        expect(records).toHaveLength(0);
        expect(telemetry.stats).toMatchObject({ started: 1, finished: 1, streamsStarted: 1, streamsFinished: 1, activeStreams: 0 });
    });

    it("keeps collector acknowledgement counts separate from request outcomes", async () => {
        const exporter = new OtlpHttpTraceExporter({
            endpoint: "http://collector.test/v1/traces",
            fetch: vi.fn<typeof fetch>().mockResolvedValue(
                new Response(JSON.stringify({ partialSuccess: { rejectedSpans: "1", errorMessage: "policy" } }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                })
            ),
        });
        const dispatcher = new ProviderTelemetryDispatcher({ exporter });
        const telemetry = new BrokerRequestTelemetry(dispatcher, {}, "test");
        cleanup.push(() => dispatcher.close());
        telemetry.begin("a", { id: 1, method: "tools/call" }, "ws")!.finish("response", { result: { isError: false } });
        telemetry.begin("a", { id: 2, method: "tools/call" }, "ws")!.finish("response", { result: { isError: true } });
        await dispatcher.flush();
        expect(dispatcher.stats).toMatchObject({ accepted: 2, exported: 1, rejectedByExporter: 1, droppedExporter: 0, exportErrors: 0 });
        expect(telemetry.stats).toMatchObject({ responses: 2, toolErrors: 1 });
    });

    it.each([
        JSON.stringify({ partialSuccess: { rejectedSpans: "2" } }),
        JSON.stringify({ partialSuccess: { rejectedSpans: "-1" } }),
        JSON.stringify({ partialSuccess: [] }),
        "not JSON",
        "x".repeat(8193),
    ])("counts invalid or oversized collector acknowledgements as export failure", async (body) => {
        const exporter = new OtlpHttpTraceExporter({
            endpoint: "http://collector.test/v1/traces",
            fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200, headers: { "content-type": "application/json" } })),
        });
        const dispatcher = new ProviderTelemetryDispatcher({ exporter });
        cleanup.push(() => dispatcher.close());
        const telemetry = new BrokerRequestTelemetry(dispatcher, {}, "test");
        telemetry.begin("a", { id: 1, method: "ping" }, "ws")!.finish("response", { result: {} });
        await dispatcher.flush();
        expect(dispatcher.stats).toMatchObject({ exported: 0, rejectedByExporter: 0, droppedExporter: 1, exportErrors: 1 });
    });

    it("exports broker and provider spans under different resource identities", async () => {
        const { records, telemetry, dispatcher } = tracker();
        telemetry.begin("plant", { id: 1, method: "ping" }, "ws")!.finish("response", { result: {} });
        await dispatcher.flush();
        const brokerRecord = records[0]!;
        const providerRecord: IProviderTelemetryRecord = {
            slot: "plant",
            principal: "device-provider",
            receivedAtUnixNano: brokerRecord.receivedAtUnixNano,
            span: brokerRecord.span,
        };
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
        await new OtlpHttpTraceExporter({ endpoint: "http://collector.test/v1/traces", fetch: fetchMock }).export([brokerRecord, providerRecord]);
        const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        expect(payload.resourceSpans).toHaveLength(2);
        expect(payload.resourceSpans[0].resource.attributes).toContainEqual({ key: "service.name", value: { stringValue: "broker-test" } });
        expect(payload.resourceSpans[0].resource.attributes).not.toContainEqual(expect.objectContaining({ key: "mcp.provider.slot" }));
        expect(payload.resourceSpans[1].resource.attributes).toContainEqual({ key: "service.name", value: { stringValue: "device-provider" } });
    });
});

type ToolReply = { result?: unknown; error?: { code: number; message: string } };

async function connected(options: ITestBrokerOptions = {}, slot = "plant") {
    const broker = await startTestBroker({ callers: { reader: {}, denied: {} }, providers: { device: {} }, brokerRequests: true, ...options });
    cleanup.push(() => broker.stop());
    let reply: ToolReply | undefined = { result: { content: [{ type: "text", text: "ok" }] } };
    const seen: Record<string, unknown>[] = [];
    const provider = new WebSocket(broker.providerUrl(slot), { headers: { "X-Provider-Token": broker.providerSecret("device") } });
    cleanup.push(() => {
        provider.terminate();
    });
    provider.on("message", (bytes: Buffer) => {
        const message = JSON.parse(bytes.toString()) as Record<string, unknown>;
        seen.push(message);
        if (typeof message.id !== "string" && typeof message.id !== "number") return;
        let response: ToolReply = { result: {} };
        if (message.method === "initialize") response = { result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } };
        else if (message.method === "tools/call") {
            if (reply === undefined) return;
            response = reply;
        }
        provider.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...response }));
    });
    await new Promise<void>((resolve, reject) => {
        provider.once("open", resolve);
        provider.once("error", reject);
    });
    const client = new McpClient(
        { name: "test", version: "1" },
        new StreamableHttpTransport(broker.mcpUrl(slot), { headers: broker.bearer("reader"), enableGetStream: false }),
        2_000
    );
    cleanup.push(() => client.disconnect());
    await client.connect();
    return {
        broker,
        provider,
        client,
        seen,
        reply: (value: ToolReply | undefined) => {
            reply = value;
        },
    };
}

function toolSpans(broker: ITestBroker) {
    return broker.spans.filter((record) => record.origin === "broker" && record.span.attributes?.["rpc.method"] === "tools/call");
}

describe("broker request tracing through a real ephemeral broker", () => {
    it("traces normal RPC, JSON-RPC errors and observable tool errors without provider telemetry", async () => {
        const rig = await connected();
        await rig.client.request("tools/call", { name: "work", arguments: {}, _meta: { traceparent } });
        rig.reply({ result: { isError: true, content: [{ type: "text", text: "private failure details" }] } });
        await rig.client.callTool("work", {});
        rig.reply({ error: { code: -32001, message: "private RPC failure" } });
        await expect(rig.client.callTool("work", {})).rejects.toThrow();
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(3));
        const records = toolSpans(rig.broker);
        expect(records[0]?.span.traceId).toBe("0123456789abcdef0123456789abcdef");
        const forwarded = rig.seen.find((frame) => frame.method === "tools/call");
        expect((forwarded?.params as { _meta: { traceparent: string } })._meta.traceparent).toBe(traceparent);
        expect(records[1]?.span.attributes?.["mcp.broker.tool.is_error"]).toBe(true);
        expect(records[2]?.span.attributes?.["mcp.broker.jsonrpc.error"]).toBe(true);
        expect(JSON.stringify(records)).not.toContain("private");
        expect(rig.broker.tunnel.getBrokerRequestTelemetryStats()).toMatchObject({ toolErrors: 1, jsonRpcErrors: 1, active: 0 });
    });

    it("traces an authorization refusal once without forwarding it", async () => {
        const rig = await connected({ policy: { roles: { reader: { capabilities: ["*"] } }, assignments: [{ subject: "user:reader", role: "reader", resource: "/**" }] } });
        const denied = new McpClient(
            { name: "denied", version: "1" },
            new StreamableHttpTransport(rig.broker.mcpUrl("plant"), { headers: rig.broker.bearer("denied"), enableGetStream: false }),
            2_000
        );
        cleanup.push(() => denied.disconnect());
        await denied.connect();
        await expect(denied.callTool("work", {})).rejects.toThrow();
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(1));
        expect(toolSpans(rig.broker)[0]?.span.attributes?.["mcp.broker.outcome"]).toBe("authorization-denied");
        expect(rig.seen.filter((frame) => frame.method === "tools/call")).toHaveLength(0);
    });

    it("finishes a timed-out request and drops a late response without a second span", async () => {
        const rig = await connected({
            configure: (builder) => {
                builder.withProviderRequestTimeout(25);
            },
        });
        rig.reply(undefined);
        await expect(rig.client.callTool("work", {})).rejects.toThrow();
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(1));
        expect(toolSpans(rig.broker)[0]?.span.attributes?.["mcp.broker.outcome"]).toBe("timed-out");
        const original = rig.seen.find((frame) => frame.method === "tools/call")!;
        rig.provider.send(JSON.stringify({ jsonrpc: "2.0", id: original.id, result: { content: [] } }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(toolSpans(rig.broker)).toHaveLength(1);
        expect(rig.broker.tunnel.getBrokerRequestTelemetryStats()?.active).toBe(0);
    });

    it("finishes a cancelled request and forwards its cancellation", async () => {
        const rig = await connected();
        rig.reply(undefined);
        const abort = new AbortController();
        const pending = rig.client.callTool("work", {}, { signal: abort.signal });
        const rejected = expect(pending).rejects.toThrow();
        await vi.waitFor(() => expect(rig.seen.some((frame) => frame.method === "tools/call")).toBe(true));
        abort.abort();
        await rejected;
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(1));
        expect(toolSpans(rig.broker)[0]?.span.attributes?.["mcp.broker.outcome"]).toBe("cancelled");
        expect(rig.broker.tunnel.getBrokerRequestTelemetryStats()?.active).toBe(0);
    });

    it("finishes requests when the provider disconnects", async () => {
        const rig = await connected();
        rig.reply(undefined);
        const pending = rig.client.callTool("work", {});
        const rejected = expect(pending).rejects.toThrow();
        await vi.waitFor(() => expect(rig.seen.some((frame) => frame.method === "tools/call")).toBe(true));
        rig.provider.close();
        await rejected;
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(1));
        expect(toolSpans(rig.broker)[0]?.span.attributes?.["mcp.broker.outcome"]).toBe("provider-disconnected");
    });

    it("finishes pending work when its HTTP client deletes the session", async () => {
        const rig = await connected();
        rig.reply(undefined);
        const pending = rig.client.callTool("work", {}).catch(() => undefined);
        await vi.waitFor(() => expect(rig.seen.some((frame) => frame.method === "tools/call")).toBe(true));
        rig.client.disconnect();
        await pending;
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(1));
        expect(toolSpans(rig.broker)[0]?.span.attributes?.["mcp.broker.outcome"]).toBe("client-disconnected");
    });

    it("does not trace monitoring slots and remains disabled without the explicit option", async () => {
        const excluded = await connected({ brokerRequests: { excludedSlots: ["custom-telemetry"] } }, "custom-telemetry");
        await excluded.client.callTool("work", {});
        expect(excluded.broker.tunnel.getBrokerRequestTelemetryStats()).toMatchObject({ started: 0, finished: 0 });
        const disabled = await connected({ brokerRequests: false, telemetry: true });
        await disabled.client.callTool("work", {});
        expect(disabled.broker.tunnel.getBrokerRequestTelemetryStats()).toBeUndefined();
        expect(disabled.broker.spans).toHaveLength(0);
    });
});

describe("request lifecycle limits", () => {
    it("bounds the shared span queue and counts dropped broker spans", async () => {
        const dispatcher = new ProviderTelemetryDispatcher({ queueCapacity: 1, exporter: { export: () => {} } });
        cleanup.push(() => dispatcher.close());
        const telemetry = new BrokerRequestTelemetry(dispatcher, {}, "test");
        for (let id = 0; id < 3; id++) telemetry.begin("plant", { id, method: "tools/list" }, "ws")!.finish("response", { result: {} });
        expect(dispatcher.stats).toMatchObject({ accepted: 1, queued: 1, droppedQueueFull: 2 });
        await dispatcher.flush();
        expect(telemetry.stats).toMatchObject({ started: 3, finished: 3, active: 0 });
    });

    it("traces admission refusal without forwarding a second tool call", async () => {
        const rig = await connected({
            configure: (builder) => {
                builder.withLimits({ rules: [{ id: "one-call", calls: { max: 1, windowMs: 60_000 } }] });
            },
        });
        await rig.client.callTool("work", {});
        await expect(rig.client.callTool("work", {})).rejects.toThrow();
        await vi.waitFor(() => expect(toolSpans(rig.broker)).toHaveLength(2));
        expect(toolSpans(rig.broker)[1]?.span.attributes?.["mcp.broker.outcome"]).toBe("admission-denied");
        expect(rig.seen.filter((frame) => frame.method === "tools/call")).toHaveLength(1);
        expect(rig.broker.tunnel.getBrokerRequestTelemetryStats()).toMatchObject({ admissionDenied: 1, active: 0 });
    });

    it("flushes one broker-stopped span for pending work during shutdown", async () => {
        const rig = await connected();
        rig.reply(undefined);
        const pending = rig.client.callTool("work", {}).catch(() => undefined);
        await vi.waitFor(() => expect(rig.seen.some((frame) => frame.method === "tools/call")).toBe(true));
        await rig.broker.stop();
        await pending;
        expect(toolSpans(rig.broker)).toHaveLength(1);
        expect(toolSpans(rig.broker)[0]?.span.attributes?.["mcp.broker.outcome"]).toBe("broker-stopped");
        expect(rig.broker.tunnel.getBrokerRequestTelemetryStats()).toMatchObject({ brokerStopped: 1, active: 0 });
    });

    it("counts a broker-served stateless listen separately and closes it without a latency span", async () => {
        const broker = await startTestBroker({ callers: { reader: {} }, brokerRequests: true });
        cleanup.push(() => broker.stop());
        const abort = new AbortController();
        cleanup.push(() => abort.abort());
        const response = await fetch(broker.mcpUrl("vacant"), {
            method: "POST",
            headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": "subscriptions/listen",
                ...broker.bearer("reader"),
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "subscriptions/listen",
                params: { notifications: { toolsListChanged: true }, _meta: { [MCP_META.protocolVersion]: "2026-07-28", [MCP_META.clientCapabilities]: {} } },
            }),
            signal: abort.signal,
        });
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        await reader.read();
        await vi.waitFor(() => expect(broker.tunnel.getBrokerRequestTelemetryStats()).toMatchObject({ streamsStarted: 1, activeStreams: 1, started: 0 }));
        abort.abort();
        await reader.cancel().catch(() => undefined);
        await vi.waitFor(() => expect(broker.tunnel.getBrokerRequestTelemetryStats()).toMatchObject({ streamsFinished: 1, activeStreams: 0, finished: 0 }));
        expect(broker.spans).toHaveLength(0);
    });
});

describe("bounded trace exporter acknowledgements", () => {
    const record: IProviderTelemetryRecord = {
        slot: "plant",
        receivedAtUnixNano: "1",
        span: { traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef", name: "test", startTimeUnixNano: "1", endTimeUnixNano: "2" },
    };

    it.each(["application/json", "Application/JSON; charset=utf-8", "application/json; profile=otlp"])("accepts a real empty Export response with MIME %s", async (contentType) => {
        const exporter = new OtlpHttpTraceExporter({
            endpoint: "http://collector.test/v1/traces",
            fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200, headers: { "content-type": contentType } })),
        });
        await expect(exporter.export([record])).resolves.toEqual({ accepted: 1, rejected: 0 });
    });

    it.each([
        ["missing JSON MIME", () => new Response("{}")],
        ["HTML MIME", () => new Response("{}", { headers: { "content-type": "text/html" } })],
        ["HTML body", () => new Response("<html>login required</html>", { headers: { "content-type": "application/json" } })],
        ["empty body", () => new Response("", { headers: { "content-type": "application/json" } })],
        ["absent body", () => new Response(null, { headers: { "content-type": "application/json" } })],
        ["whitespace body", () => new Response(" \n\t ", { headers: { "content-type": "application/json" } })],
        ["null JSON", () => new Response("null", { headers: { "content-type": "application/json" } })],
        ["array JSON", () => new Response("[]", { headers: { "content-type": "application/json" } })],
        ["scalar JSON", () => new Response("true", { headers: { "content-type": "application/json" } })],
        [
            "invalid UTF-8",
            () => new Response(Buffer.concat([Buffer.from('{"unknown":"'), Buffer.from([0xff]), Buffer.from('"}')]), { headers: { "content-type": "application/json" } }),
        ],
    ] as const)("never counts HTTP 200 %s as admission success", async (_name, response) => {
        const exporter = new OtlpHttpTraceExporter({ endpoint: "http://collector.test/v1/traces", fetch: vi.fn<typeof fetch>().mockResolvedValue(response()) });
        const dispatcher = new ProviderTelemetryDispatcher({ exporter });
        cleanup.push(() => dispatcher.close());
        const telemetry = new BrokerRequestTelemetry(dispatcher, {}, "test");
        telemetry.begin("plant", { id: 1, method: "tools/call" }, "ws")!.finish("response", { result: { isError: false } });
        await dispatcher.flush();
        expect(telemetry.stats).toMatchObject({ responses: 1, toolErrors: 0 });
        expect(dispatcher.stats).toMatchObject({ exported: 0, rejectedByExporter: 0, droppedExporter: 1, exportErrors: 1, queued: 0 });
    });

    it("bounds a noncooperative fetch deadline and prevents accumulating more exports", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise<Response>(() => {}));
        const exporter = new OtlpHttpTraceExporter({ endpoint: "http://collector.test/v1/traces", fetch: fetchMock, timeoutMs: 20 });
        await expect(exporter.export([record])).rejects.toThrow("timed out");
        await expect(exporter.export([record])).rejects.toThrow("still pending");
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("bounds response-body reading even when cancellation never settles", async () => {
        const response = new Response(new ReadableStream<Uint8Array>({ cancel: () => new Promise<void>(() => {}) }), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
        const exporter = new OtlpHttpTraceExporter({ endpoint: "http://collector.test/v1/traces", fetch: vi.fn<typeof fetch>().mockResolvedValue(response), timeoutMs: 20 });
        const dispatcher = new ProviderTelemetryDispatcher({ exporter });
        dispatcher.enqueue("plant", { version: 1, signal: "traces", span: record.span }, 200);
        const started = performance.now();
        await dispatcher.close();
        expect(performance.now() - started).toBeLessThan(500);
        expect(dispatcher.stats).toMatchObject({ exported: 0, droppedExporter: 1, exportErrors: 1, queued: 0 });
    });

    it("does not wait for an oversized response stream to cancel", async () => {
        const response = new Response(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array(8193));
                },
                cancel: () => new Promise<void>(() => {}),
            }),
            { status: 200, headers: { "content-type": "application/json" } }
        );
        const exporter = new OtlpHttpTraceExporter({ endpoint: "http://collector.test/v1/traces", fetch: vi.fn<typeof fetch>().mockResolvedValue(response), timeoutMs: 500 });
        await expect(exporter.export([record])).rejects.toThrow("byte limit");
    });

    it("normalizes headers while enforcing the actual JSON encoding", async () => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
        const exporter = new OtlpHttpTraceExporter({
            endpoint: "http://collector.test/v1/traces",
            fetch: fetchMock,
            headers: { "Content-Type": "text/plain", "content-type": "application/x-protobuf", Authorization: "Bearer synthetic" },
        });
        await exporter.export([record]);
        const headers = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
        expect(headers.get("content-type")).toBe("application/json");
        expect([...headers.keys()].filter((name) => name.toLowerCase() === "content-type")).toHaveLength(1);
        expect(headers.get("authorization")).toBe("Bearer synthetic");
    });

    it("treats a null partialSuccess message as an absent ProtoJSON field", async () => {
        const exporter = new OtlpHttpTraceExporter({
            endpoint: "http://collector.test/v1/traces",
            fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response('{"partialSuccess":null}', { status: 200, headers: { "content-type": "application/json" } })),
        });
        await expect(exporter.export([record])).resolves.toEqual({ accepted: 1, rejected: 0 });
    });
});

describe("validated provider-reported results", () => {
    it("exports a distinct reported-result span without inventing a parent or leaking native fields", async () => {
        const { telemetry, records, dispatcher } = tracker();
        telemetry.recordAuditResult({ slot: "plant", decisionId: "decision-1", result: "failure", correlationId: "correlation-1" });
        telemetry.recordAuditResult({ slot: "opentelemetry", decisionId: "excluded", result: "success" });
        await dispatcher.flush();
        expect(records).toHaveLength(1);
        expect(records[0]?.span).toMatchObject({
            name: "mcp.broker.audit.result",
            attributes: { "mcp.broker.report.outcome": "failure", "mcp.broker.report.evidence": "provider-reported", "mcp.broker.decision_id": "decision-1" },
            status: { code: 0 },
        });
        expect(records[0]?.span.traceId).toMatch(/^[a-f0-9]{32}$/);
        expect(records[0]?.span.parentSpanId).toBeUndefined();
        expect(telemetry.stats.started).toBe(0);
    });

    it("exports only the matching provider's first validated result on a real broker", async () => {
        const broker = await startTestBroker({
            callers: { reader: {} },
            providers: { device: { subjects: ["service:device"], allowedResources: ["/plant/**"] }, impostor: { allowedResources: ["/other/**"] } },
            policy: {
                roles: { all: { capabilities: ["*"] } },
                assignments: [
                    { subject: "user:reader", role: "all", resource: "/**" },
                    { subject: "service:device", role: "all", resource: "/**" },
                ],
                slotResources: { plant: "/plant/provider", other: "/other/provider" },
            },
            brokerRequests: true,
        });
        cleanup.push(() => broker.stop());
        const connect = async (slot: string, identity: string) => {
            const transport = new DirectTransport(broker.providerUrl(slot), { secret: broker.providerSecret(identity), brokerRequestTimeoutMs: 2_000 });
            cleanup.push(() => transport.close());
            transport.onMessage = (data) => {
                const message = JSON.parse(data) as { id?: string | number; method?: string };
                if (message.method && message.id !== undefined) transport.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }));
            };
            await new Promise<void>((resolve, reject) => {
                transport.onOpen = resolve;
                transport.onError = reject;
                transport.connect();
            });
            return transport;
        };
        const owner = await connect("plant", "device");
        const impostor = await connect("other", "impostor");
        await owner.broker.declare({ version: "1", domain: "device", namespace: { resource: "/plant" }, capabilities: ["device.observe"], resultsRequired: ["device.observe"] });
        const answer = await owner.broker.authorize({
            principal: { type: "provider" },
            traceId: "0123456789abcdef0123456789abcdef",
            correlationId: "synthetic-correlation",
            checks: [{ capability: "device.observe", resource: "device:/plant/item", resourcePath: "/plant/item" }],
        });
        const decision = answer.decisions[0]!;
        expect(decision.allowed).toBe(true);
        impostor.broker.reportResult({ decisionId: decision.decisionId, result: "success" });
        await vi.waitFor(() => expect(broker.tunnel.getAuthorityInfo().results.unmatched).toBe(1));
        expect(broker.spans).toHaveLength(0);
        owner.broker.reportResult({ decisionId: decision.decisionId, result: "failure", nativeStatus: "private-native-status", errorCode: "private-provider-code" });
        await vi.waitFor(() => expect(broker.spans.filter((record) => record.span.name === "mcp.broker.audit.result")).toHaveLength(1));
        const result = broker.spans[0]!;
        expect(result.span).toMatchObject({
            traceId: "0123456789abcdef0123456789abcdef",
            name: "mcp.broker.audit.result",
            attributes: {
                "mcp.broker.report.outcome": "failure",
                "mcp.broker.report.evidence": "provider-reported",
                "mcp.broker.decision_id": decision.decisionId,
                "mcp.broker.correlation_id": "synthetic-correlation",
            },
        });
        expect(result.span.parentSpanId).toBeUndefined();
        expect(JSON.stringify(result)).not.toContain("private-");
        expect(JSON.stringify(result)).not.toContain("subjectIds");
        owner.broker.reportResult({ decisionId: decision.decisionId, result: "success" });
        await vi.waitFor(() => expect(broker.tunnel.getAuthorityInfo().results).toMatchObject({ reported: 1, unmatched: 2 }));
        expect(broker.spans).toHaveLength(1);
    });
});
