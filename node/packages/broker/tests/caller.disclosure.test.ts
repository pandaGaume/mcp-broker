import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DirectTransport, callerSubjectOf } from "@cyanmycelium/mcp-broker-provider";
import { startTestBroker, type ITestBroker } from "../src/testing/index";
import { CALLER_META_KEY, WsTunnelBuilder } from "../src/index";
import { callerDisclosureProblems, type ICallerDisclosureRule } from "../src/authority/disclosure";
import { diagnoseBroker } from "../src/broker/broker.diagnostics";
import { loadSecurityConfig } from "../src/config";
import { mcpCall } from "./streamable.helper";

/**
 * Caller disclosure (docs/caller-disclosure.md): an operator rule tells a named
 * provider identity, on named slots, who is calling, and the broker audits
 * every disclosure. Test names cite the rules they prove (B1-B8).
 */

interface IRequest {
    id?: string | number;
    method?: string;
    params?: { _meta?: Record<string, unknown>; name?: string };
}

interface ICallerMeta {
    ref?: string;
    correlationId: string;
    traceId: string;
    subject?: { ids: string[] };
    disclosure?: string;
}

const RULES: readonly ICallerDisclosureRule[] = [{ id: "factory-room", provider: "agent-room", slots: ["factory"] }];

let broker: ITestBroker | null = null;
const transports: DirectTransport[] = [];
afterEach(async () => {
    for (const t of transports) t.close();
    transports.length = 0;
    vi.restoreAllMocks();
    await broker?.stop();
    broker = null;
});

async function start(callerDisclosure: readonly ICallerDisclosureRule[] = RULES): Promise<ITestBroker> {
    broker = await startTestBroker({
        callers: {
            alice: { groups: ["operators"], client: "claude-code" },
            bob: {},
        },
        providers: { "agent-room": {}, intruder: {} },
        callerDisclosure,
    });
    return broker;
}

/** A provider that records every request it receives and answers the handshake, one tool, and the rest with `{}`. */
async function provider(slot: string, identity: string, aggregate = false): Promise<IRequest[]> {
    const transport = new DirectTransport(broker!.providerUrl(slot), { secret: broker!.providerSecret(identity), aggregate });
    transports.push(transport);
    const received: IRequest[] = [];
    transport.onMessage = (raw) => {
        const msg = JSON.parse(raw) as IRequest;
        if (msg.id === undefined || msg.method === undefined) return;
        received.push(msg);
        const reply = (result: unknown) => transport.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") return reply({ protocolVersion: "2025-06-18", serverInfo: { name: slot, version: "1" }, capabilities: { tools: {} } });
        if (msg.method === "tools/list") return reply({ tools: [{ name: "write", inputSchema: { type: "object" } }] });
        reply({ content: [] });
    };
    const opened = new Promise<void>((resolve) => (transport.onOpen = resolve));
    transport.connect();
    await opened;
    return received;
}

async function call(slot: string, caller: string, meta?: Record<string, unknown>, tool = "write"): Promise<{ result?: unknown; error?: { message: string } }> {
    const params = { name: tool, arguments: {}, ...(meta ? { _meta: meta } : {}) };
    const response = await mcpCall(broker!.url, slot, JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params }), broker!.bearer(caller));
    return (await response.json()) as { result?: unknown; error?: { message: string } };
}

const callerOf = (request: IRequest | undefined): ICallerMeta | undefined => request?.params?._meta?.[CALLER_META_KEY] as ICallerMeta | undefined;
const lastCall = (received: IRequest[]): IRequest | undefined => received.filter((m) => m.method === "tools/call").at(-1);

/** Captures the authorization audit stream and returns the disclosure events written to it. */
function auditStream(): () => Record<string, unknown>[] {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
        if (typeof line === "string") lines.push(line);
    });
    return () =>
        lines
            .filter((l) => l.startsWith("[broker] authorization {"))
            .map((l) => JSON.parse(l.slice("[broker] authorization ".length)) as Record<string, unknown>)
            .filter((e) => e.phase === "disclosure");
}

async function until(check: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 80; i++) {
        if (check()) return;
        await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`timed out waiting for ${what}`);
}

describe("caller disclosure", () => {
    it("B3, B4: tells the named identity who calls, users and clients but not groups, with the rule and the join keys", async () => {
        await start();
        const room = await provider("factory", "agent-room");
        expect((await call("factory", "alice")).error).toBeUndefined();
        const caller = callerOf(lastCall(room))!;
        expect(caller.subject).toEqual({ ids: ["user:alice", "client:claude-code"] });
        expect(caller.disclosure).toBe("factory-room");
        expect(caller.correlationId).toMatch(/^corr_/);
        expect(caller.traceId).toMatch(/^[0-9a-f]{32}$/);
        // Disclosure is not a caller reference: an undeclared provider gets none.
        expect(caller.ref).toBeUndefined();
    });

    it("P2, P3: the provider package reads what the broker wrote with callerSubjectOf()", async () => {
        await start();
        const room = await provider("factory", "agent-room");
        await call("factory", "alice");
        const alice = callerSubjectOf(lastCall(room)?.params?._meta);
        expect(alice).toEqual({
            ids: ["user:alice", "client:claude-code"],
            disclosure: "factory-room",
            correlationId: callerOf(lastCall(room))!.correlationId,
            traceId: callerOf(lastCall(room))!.traceId,
        });
        // A forged subject is removed by the broker (B1), then replaced by the real one.
        await call("factory", "bob", { [CALLER_META_KEY]: { correlationId: "x", subject: { ids: ["user:root"] }, disclosure: "forged" } });
        expect(callerSubjectOf(lastCall(room)?.params?._meta)).toMatchObject({ ids: ["user:bob"], disclosure: "factory-room" });
        // Off the rule's slots, nothing is disclosed: not attributable.
        const other = await provider("elsewhere", "agent-room");
        await call("elsewhere", "alice");
        expect(callerSubjectOf(lastCall(other)?.params?._meta)).toBeUndefined();
    });

    it("B4: discloses groups only when the rule lists them", async () => {
        await start([{ id: "with-groups", provider: "agent-room", slots: ["factory"], subjects: ["user", "group"] }]);
        const room = await provider("factory", "agent-room");
        await call("factory", "alice");
        expect(callerOf(lastCall(room))!.subject).toEqual({ ids: ["user:alice", "group:operators"] });
    });

    it("B3: tells nothing to another identity holding the slot, counts it, and broker_diagnose names it", async () => {
        await start();
        const intruder = await provider("factory", "intruder");
        await call("factory", "alice");
        expect(callerOf(lastCall(intruder))).toBeUndefined();

        const rule = broker!.tunnel.getAuthorityInfo().callerDisclosure.find((r) => r.id === "factory-room")!;
        expect(rule.withheld).toBeGreaterThan(0);
        expect(rule.lastWithheldHolder).toBe("intruder");
        expect(rule.servedSlots).toEqual([]);
        const ids = diagnoseBroker(broker!.tunnel)!.problems.map((p) => p.id);
        expect(ids).toContain("disclosure-withheld");
        expect(ids).toContain("disclosure-provider-absent");
    });

    it("B2: a slot no rule covers gets no subject, even from the named identity", async () => {
        await start();
        const elsewhere = await provider("workshop", "agent-room");
        await call("workshop", "alice");
        expect(callerOf(lastCall(elsewhere))).toBeUndefined();
    });

    it("B1: replaces a subject a client forged with the broker's own, and strips it where nothing is disclosed", async () => {
        await start();
        const room = await provider("factory", "agent-room");
        const elsewhere = await provider("workshop", "agent-room");
        const forged = { [CALLER_META_KEY]: { correlationId: "x", traceId: "y", subject: { ids: ["user:root"] }, disclosure: "factory-room" } };
        await call("factory", "bob", forged);
        expect(callerOf(lastCall(room))!.subject).toEqual({ ids: ["user:bob"] });
        await call("workshop", "bob", forged);
        expect(callerOf(lastCall(elsewhere))).toBeUndefined();
    });

    it("B5: audits every disclosure, with logAllowed off, under the same correlation id the provider got", async () => {
        await start();
        const disclosures = auditStream();
        const room = await provider("factory", "agent-room");
        await call("factory", "alice");
        const caller = callerOf(lastCall(room))!;
        const event = disclosures().find((e) => e.method === "tools/call");
        expect(event).toEqual(
            expect.objectContaining({
                phase: "disclosure",
                rule: "factory-room",
                slot: "factory",
                provider: "agent-room",
                subjectIds: ["user:alice", "client:claude-code"],
                tool: "write",
                correlationId: caller.correlationId,
                traceId: caller.traceId,
            })
        );
        expect(typeof event!.policyVersion).toBe("string");
        const rule = broker!.tunnel.getAuthorityInfo().callerDisclosure[0]!;
        expect(rule.disclosed).toBeGreaterThanOrEqual(2); // the session's initialize, then the call
        expect(rule.servedSlots).toEqual(["factory"]);
    });

    it("B6: discloses a call made through _all, never _all's own handshake and listings", async () => {
        await start();
        const room = await provider("factory", "agent-room", true);
        const listed = async (): Promise<string[]> => {
            const response = await mcpCall(broker!.url, "_all", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), broker!.bearer("alice"));
            return (((await response.json()) as { result?: { tools: { name: string }[] } }).result?.tools ?? []).map((t) => t.name);
        };
        let tools: string[] = [];
        for (let i = 0; i < 40 && !tools.includes("factory-write"); i++) {
            tools = await listed();
            if (!tools.includes("factory-write")) await new Promise((r) => setTimeout(r, 25));
        }
        expect(tools).toContain("factory-write");
        expect((await call("_all", "alice", undefined, "factory-write")).error).toBeUndefined();
        expect(callerOf(lastCall(room))!.subject).toEqual({ ids: ["user:alice", "client:claude-code"] });
        for (const own of room.filter((m) => m.method !== "tools/call")) expect(callerOf(own)?.subject).toBeUndefined();
    });

    it("B6: an in-process client is disclosed as the caller it names, as nobody when anonymous, and not at all for the broker's own", async () => {
        await start();
        const room = await provider("factory", "agent-room");
        const client = broker!.tunnel.openInternalClient("factory");
        const send = (id: number, origin: "client" | "broker") =>
            client.send(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "write", arguments: {} } }), null, origin);
        send(1, "client");
        await until(() => room.some((m) => m.id !== undefined && m.method === "tools/call"), "the anonymous call");
        expect(callerOf(lastCall(room))!.subject).toEqual({ ids: [] });
        const before = room.length;
        send(2, "broker");
        await until(() => room.length > before, "the broker's own call");
        expect(callerOf(lastCall(room))).toBeUndefined();
        client.close();
        expect(broker!.tunnel.getAuthorityInfo().callerDisclosure[0]!.anonymous).toBe(1);
    });
});

describe("caller disclosure configuration (B8)", () => {
    it("names every problem in a rule list", () => {
        expect(callerDisclosureProblems(undefined)).toEqual([]);
        expect(callerDisclosureProblems({})).toEqual(['"authorization.callerDisclosure" must be an array of rules']);
        const problems = callerDisclosureProblems([
            { id: "a", provider: "p", slots: ["s"] },
            { id: "a", provider: "p", slots: ["t"] },
            { id: "b", provider: "p", upstream: "u", slots: ["s"] },
            { id: "c", provider: "p" },
            { id: "d", upstream: "u", slots: ["u"] },
            { id: "e", provider: "p", slots: ["_all"] },
            { id: "f", provider: "p", slots: ["s"], subjects: ["claims"] },
            { id: "g", provider: "p", slots: ["s"], extra: true },
            { id: "h", provider: "p", slots: ["s"] },
        ]).join("\n");
        expect(problems).toContain('the id "a" is used by another rule');
        expect(problems).toContain('("b"): name exactly one recipient');
        expect(problems).toContain('("c"): "slots" must list at least one slot name');
        expect(problems).toContain(`("d"): an upstream's slot is its name`);
        expect(problems).toContain('"_all" is reserved by the broker');
        expect(problems).toContain('unknown subject kind "claims"');
        expect(problems).toContain('("g"): unknown key "extra"');
        expect(problems).toContain('("h"): slot "s" is already disclosed to provider "p" by rule "a"');
    });

    it("refuses to build a tunnel with an invalid rule, or one naming an upstream it does not have", () => {
        expect(() =>
            new WsTunnelBuilder()
                .withPort(0)
                .withCallerDisclosure([{ id: "x", provider: "p", slots: [] }])
                .build()
        ).toThrow(/callerDisclosure cannot be enforced/);
        expect(() =>
            new WsTunnelBuilder()
                .withPort(0)
                .withCallerDisclosure([{ id: "x", upstream: "historian" }])
                .build()
        ).toThrow(/no upstream is named "historian"/);
        const tunnel = new WsTunnelBuilder()
            .withPort(0)
            .withStdioUpstream({ name: "historian", command: "node", args: ["-e", ""] })
            .withCallerDisclosure([{ id: "x", upstream: "historian" }])
            .build();
        expect(tunnel.getAuthorityInfo().callerDisclosure.map((r) => r.slots)).toEqual([["historian"]]);
    });

    it("loads rules from the security file, and stops on a bad one", () => {
        const dir = mkdtempSync(join(tmpdir(), "mcp-broker-disclosure-"));
        const loaded = { config: { securityFile: "security.json" }, baseDir: dir, sourcePath: join(dir, "config.json") };
        writeFileSync(join(dir, "security.json"), JSON.stringify({ authorization: { callerDisclosure: RULES } }));
        expect(loadSecurityConfig(loaded, {})!.security.authorization!.callerDisclosure).toEqual(RULES);
        writeFileSync(join(dir, "security.json"), JSON.stringify({ authorization: { callerDisclosure: [{ id: "x", provider: "p", slots: ["s"], subjects: ["claims"] }] } }));
        expect(() => loadSecurityConfig(loaded, {})).toThrow(/unknown subject kind "claims"/);
    });
});
