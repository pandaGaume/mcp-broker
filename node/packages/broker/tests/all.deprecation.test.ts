import { describe, expect, it } from "vitest";

import type { IBrokerContext, IBrokerProviderInfo } from "../src/broker/index";
import { diagnoseBroker } from "../src/index";
import { AGGREGATE_DEPRECATION } from "../src/broker/aggregate/aggregate.server";

// `_all` is deprecated (1.16.0). These tests pin the signals that say so, and
// check that the diagnosis stops steering anyone towards `_all`.

function slot(name: string, overrides: Partial<IBrokerProviderInfo> = {}): IBrokerProviderInfo {
    return {
        name,
        transport: "none",
        connected: false,
        aggregate: false,
        connectedSince: null,
        connectedForMs: null,
        clientCount: 0,
        sessionCount: 0,
        pendingCount: 0,
        ...overrides,
    };
}

function context(slots: IBrokerProviderInfo[], bridgeTarget: string | null): IBrokerContext {
    return {
        version: "test",
        name: "test-broker",
        startedAt: new Date(),
        uptimeSeconds: 1,
        host: "127.0.0.1",
        port: 3000,
        tls: false,
        paths: { provider: "/provider", providers: "/providers", client: "/", mcp: "/mcp", sse: "/sse", messages: "/messages" },
        getProvidersInfo: () => slots,
        getProviderInfo: (name) => slots.find((s) => s.name === name),
        getAggregateInfo: () => ({ enabled: true, providers: ["_broker"] }),
        getStdioBridgeTarget: () => bridgeTarget,
    };
}

const broker = slot("_broker", { transport: "loopback", connected: true, aggregate: true });

describe("_all deprecation", () => {
    it("announces the deprecation and the way out in the text `_all` sends with initialize", () => {
        expect(AGGREGATE_DEPRECATION).toMatch(/deprecated since mcp-broker 1\.16\.0/);
        expect(AGGREGATE_DEPRECATION).toMatch(/disabled by default in 2\.0/);
        expect(AGGREGATE_DEPRECATION).toMatch(/\/<slot>\/mcp/);
        expect(AGGREGATE_DEPRECATION).toMatch(/providers_list/);
    });

    it("reports aggregate-deprecated when the stdio bridge targets `_all`", () => {
        const diagnosis = diagnoseBroker(context([broker, slot("_all", { transport: "loopback", connected: true })], "_all"))!;
        const finding = diagnosis.problems.find((p) => p.id === "aggregate-deprecated");
        expect(finding).toMatchObject({ severity: "warning", slot: "_all" });
        expect(finding?.symptom).toMatch(/stdio bridge targets it/);
        expect(finding?.fix).toMatch(/MCP_BROKER_STDIO_PROVIDER=<slot>/);
    });

    it("reports aggregate-deprecated when clients or sessions are on `_all`", () => {
        const diagnosis = diagnoseBroker(context([broker, slot("_all", { transport: "loopback", connected: true, clientCount: 1, sessionCount: 2 })], null))!;
        const finding = diagnosis.problems.find((p) => p.id === "aggregate-deprecated");
        expect(finding?.symptom).toMatch(/3 client connection\(s\) or session\(s\)/);
        expect(finding?.evidence).toMatchObject({ clientCount: 1, sessionCount: 2 });
    });

    it("says nothing about `_all` while nothing uses it, membership rules included", () => {
        const live = slot("plant", { transport: "ws", connected: true, connectedSince: new Date().toISOString(), connectedForMs: 1 });
        const diagnosis = diagnoseBroker(context([broker, slot("_all", { transport: "loopback", connected: true }), live], null))!;
        const ids = diagnosis.problems.map((p) => p.id);
        expect(ids).not.toContain("aggregate-deprecated");
        expect(ids).not.toContain("aggregate-empty");
        expect(ids).not.toContain("aggregate-missing-live-slots");
    });

    it("treats a bridge pinned to a provider's own slot as the primary path, never pointing at `_all`", () => {
        const diagnosis = diagnoseBroker(context([broker, slot("_all", { transport: "loopback", connected: true }), slot("plant")], "plant"))!;
        const finding = diagnosis.problems.find((p) => p.id === "stdio-bridge-target-unreachable");
        expect(finding).toMatchObject({ severity: "info", slot: "plant" });
        expect(`${finding?.symptom} ${finding?.fix}`).not.toMatch(/_all/);
        expect(diagnosis.problems.map((p) => p.id)).not.toContain("aggregate-deprecated");

        const connected = diagnoseBroker(context([broker, slot("plant", { transport: "ws", connected: true })], "plant"))!;
        expect(connected.problems.map((p) => p.id)).not.toContain("stdio-bridge-target-unreachable");
    });
});
