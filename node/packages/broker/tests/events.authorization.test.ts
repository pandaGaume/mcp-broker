import { describe, expect, it, vi } from "vitest";
import { McpClient, McpEventLog, McpEventsClient, McpEventsExtension, McpServerBuilder } from "@cyanmycelium/mcp-core";
import { StreamableHttpTransport } from "@cyanmycelium/mcp-core/node";
import { DirectTransport } from "@cyanmycelium/mcp-broker-provider";
import { compileAuthorizationPolicy, RequiredCapabilityResolver, ResourcePath, type IPolicyEngine } from "../src/index";
import { startTestBroker } from "../src/testing/index";

const methods = ["notifications/events/active", "notifications/events/event", "notifications/events/heartbeat", "notifications/events/error", "notifications/events/terminated"];

describe("Events delivery authorization", () => {
    it("classifies event stream notifications as reads that an operator cannot downgrade", () => {
        const resolver = new RequiredCapabilityResolver();
        const resource = ResourcePath.parse("/events-proof");
        for (const method of methods) {
            expect(resolver.resolve({ method }, resource)?.capability).toBe("mcp.events.read");
            expect(() => new RequiredCapabilityResolver({}, {}, { [method]: "mcp.tools.list" })).toThrow(/cannot be reclassified/);
        }
    });

    it("stops delivery on an already-open HTTP stream when the event grant is revoked", async () => {
        const policy = {
            roles: { reader: { capabilities: ["mcp.events.read"] } },
            assignments: [{ subject: "user:reader", role: "reader", resource: "/events-proof" }],
        };
        let current = compileAuthorizationPolicy(policy).engine;
        let deniedDeliveries = 0;
        const engine: IPolicyEngine = {
            authorize(request) {
                const decision = current.authorize(request);
                if (!decision.allowed && request.capability === "mcp.events.read") deniedDeliveries++;
                return decision;
            },
        };
        const broker = await startTestBroker({
            callers: { reader: {} },
            providers: { source: { allowedResources: ["/events-proof"] } },
            policy,
            configure: (builder) => builder.withPolicyEngine(engine),
        });
        const transport = new DirectTransport(broker.providerUrl("events-proof"), { secret: broker.providerSecret("source") });
        const log = new McpEventLog({ capacity: 4 });
        log.define({ name: "proof.changed", inputSchema: { type: "object" }, payloadSchema: { type: "object" } });
        const server = new McpServerBuilder().withName("event-authorization-proof").withTransport(transport).withExtension(new McpEventsExtension(log)).build();
        const client = new McpClient(
            { name: "event-authorization-test", version: "1" },
            new StreamableHttpTransport(broker.mcpUrl("events-proof"), { headers: broker.bearer("reader"), enableGetStream: false }),
            2000,
            { protocol: "stateless" }
        );
        let stream: { close(): void } | undefined;
        try {
            await server.start();
            await client.connect();
            const events = new McpEventsClient(client);
            let active = false;
            const received: string[] = [];
            stream = events.stream("proof.changed", {}, { onActive: () => (active = true), onEvent: (event) => received.push(event.eventId) }, { reconnect: false });
            await vi.waitFor(() => expect(active).toBe(true));
            const accepted = log.publish("proof.changed", { sequence: 1 });
            await vi.waitFor(() => expect(received).toEqual([accepted.eventId]));

            current = compileAuthorizationPolicy({
                ...policy,
                denies: [{ subject: "user:reader", capabilities: ["mcp.events.read"], resource: "/events-proof" }],
            }).engine;
            log.publish("proof.changed", { sequence: 2 });
            await vi.waitFor(() => expect(deniedDeliveries).toBeGreaterThan(0));
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(received).toEqual([accepted.eventId]);
            await expect(events.poll("proof.changed", {}, "0")).rejects.toMatchObject({ code: -32001 });
        } finally {
            stream?.close();
            client.disconnect();
            await server.stop();
            transport.close();
            await broker.stop();
        }
    });
});
