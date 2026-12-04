import type { IAuthorizationSubject } from "../authorization/policy.types";

/**
 * Caller disclosure: which provider may learn who calls it, on which slots.
 *
 * The broker authenticates every caller and maps it to a subject; a provider
 * is told nothing about it, except under an operator rule of the security file
 * (`authorization.callerDisclosure`). A rule names who receives (a provider
 * identity, or an upstream the operator declared) and where (the slots), and
 * which kinds of subject id. Every disclosure is audited.
 *
 * Rules numbered B1-B8, O1-O5, P1-P4 in `docs/caller-disclosure.md`.
 */

/** The prefixes `subjectMapping` writes, one per kind of subject id. */
export type DisclosedSubjectKind = "user" | "service" | "client" | "group";

export const DISCLOSED_SUBJECT_KINDS: readonly DisclosedSubjectKind[] = Object.freeze(["user", "service", "client", "group"]);

/** Who acts, and through which application. Groups describe the organisation: only when asked for. */
export const DEFAULT_DISCLOSED_SUBJECTS: readonly DisclosedSubjectKind[] = Object.freeze(["user", "service", "client"]);

/** One rule of `authorization.callerDisclosure`. */
export interface ICallerDisclosureRule {
    /** Unique; quoted in the caller meta and in every disclosure audit. */
    readonly id: string;
    /** A provider identity: an entry of the `providers` table, or a loopback provider's principal. */
    readonly provider?: string;
    /** Instead of `provider`: an upstream the operator declared, by name. Its slot is its name. */
    readonly upstream?: string;
    /** With `provider`: the exact slot names the rule covers. */
    readonly slots?: readonly string[];
    /** The kinds of subject id disclosed. @default ["user", "service", "client"] */
    readonly subjects?: readonly DisclosedSubjectKind[];
}

/** What the slot's provider is, at the moment a request is relayed. */
export interface IDisclosureHolder {
    /** The identity of the provider holding the slot; absent for an anonymous one or an upstream. */
    readonly principalId?: string;
    /** The slot is served by an upstream the operator declared. */
    readonly upstream: boolean;
}

/** A disclosure granted for one request. */
export interface IDisclosure {
    readonly rule: string;
    /** The caller's ids of the kinds the rule lists. Empty: the caller is not identified. */
    readonly ids: readonly string[];
}

/** One rule as `broker_info`, `broker://authority` and `broker_diagnose` show it. */
export interface ICallerDisclosureRuleInfo {
    readonly id: string;
    readonly provider?: string;
    readonly upstream?: string;
    readonly slots: readonly string[];
    readonly subjects: readonly DisclosedSubjectKind[];
    /** Requests disclosed under this rule. */
    readonly disclosed: number;
    /** Of those, requests whose caller was not identified (empty ids). */
    readonly anonymous: number;
    /** Requests to a covered slot held by another provider, which were told nothing. */
    readonly withheld: number;
    /** Who held the slot at the last refusal: a provider id, `"anonymous"` or `"upstream"`. */
    readonly lastWithheldHolder?: string;
    /** The covered slots the rule's recipient serves right now. Filled by the tunnel. */
    readonly servedSlots?: readonly string[];
}

/** What a disclosure writes to the authorization audit stream. */
export interface IDisclosureAuditEvent {
    readonly timestamp: string;
    readonly phase: "disclosure";
    readonly rule: string;
    readonly slot: string;
    /** The provider identity told, or `upstream:<name>`. */
    readonly provider: string;
    readonly subjectIds: readonly string[];
    readonly method: string;
    readonly tool?: string;
    readonly correlationId: string;
    readonly traceId: string;
    readonly policyVersion: string;
}

const RULE_KEYS = new Set(["id", "provider", "upstream", "slots", "subjects"]);

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/**
 * Every problem in a `callerDisclosure` value, as the security file loader and
 * the tunnel report them. Empty when the rules can be enforced as written.
 */
export function callerDisclosureProblems(rules: unknown): string[] {
    if (rules === undefined) return [];
    if (!Array.isArray(rules)) return ['"authorization.callerDisclosure" must be an array of rules'];
    const problems: string[] = [];
    const ids = new Set<string>();
    const grants = new Map<string, string>();
    for (const [index, rule] of rules.entries()) {
        const label = `authorization.callerDisclosure[${index}]`;
        if (typeof rule !== "object" || rule === null || Array.isArray(rule)) {
            problems.push(`${label} must be an object`);
            continue;
        }
        const r = rule as Record<string, unknown>;
        if (!isNonEmptyString(r.id)) problems.push(`${label}: "id" must be a non-empty string`);
        else if (ids.has(r.id)) problems.push(`${label}: the id "${r.id}" is used by another rule`);
        else ids.add(r.id);
        const named = `${label}${isNonEmptyString(r.id) ? ` ("${r.id}")` : ""}`;
        for (const key of Object.keys(r)) if (!RULE_KEYS.has(key)) problems.push(`${named}: unknown key "${key}"`);

        const hasProvider = r.provider !== undefined;
        const hasUpstream = r.upstream !== undefined;
        if (hasProvider === hasUpstream) problems.push(`${named}: name exactly one recipient, "provider" or "upstream"`);
        if (hasProvider && !isNonEmptyString(r.provider)) problems.push(`${named}: "provider" must be a non-empty string`);
        if (hasUpstream && !isNonEmptyString(r.upstream)) problems.push(`${named}: "upstream" must be a non-empty string`);

        let slots: string[] = [];
        if (hasUpstream && r.slots !== undefined) problems.push(`${named}: an upstream's slot is its name; remove "slots"`);
        if (hasProvider) {
            if (!Array.isArray(r.slots) || r.slots.length === 0) problems.push(`${named}: "slots" must list at least one slot name`);
            else if (r.slots.some((s) => !isNonEmptyString(s))) problems.push(`${named}: every entry of "slots" must be a non-empty string`);
            else {
                slots = r.slots as string[];
                const reserved = slots.filter((s) => s === "_all" || s === "_broker");
                if (reserved.length > 0) problems.push(`${named}: "${reserved[0]}" is reserved by the broker and serves no provider`);
            }
        }
        if (hasUpstream && isNonEmptyString(r.upstream)) slots = [r.upstream];

        if (r.subjects !== undefined) {
            if (!Array.isArray(r.subjects) || r.subjects.length === 0) problems.push(`${named}: "subjects" must list at least one kind of subject id`);
            else {
                const unknown = r.subjects.filter((k) => !DISCLOSED_SUBJECT_KINDS.includes(k as DisclosedSubjectKind));
                if (unknown.length > 0)
                    problems.push(`${named}: unknown subject kind ${unknown.map((k) => JSON.stringify(k)).join(", ")}; use ${DISCLOSED_SUBJECT_KINDS.join(", ")}`);
            }
        }

        const recipient =
            hasProvider && isNonEmptyString(r.provider) ? `provider "${r.provider}"` : hasUpstream && isNonEmptyString(r.upstream) ? `upstream "${r.upstream}"` : undefined;
        if (recipient) {
            for (const slot of new Set(slots)) {
                const key = JSON.stringify([recipient, slot]);
                const other = grants.get(key);
                if (other !== undefined) problems.push(`${named}: slot "${slot}" is already disclosed to ${recipient} by rule "${other}"`);
                else grants.set(key, isNonEmptyString(r.id) ? r.id : String(index));
            }
        }
    }
    return problems;
}

interface ICompiledRule {
    readonly rule: ICallerDisclosureRule;
    readonly slots: readonly string[];
    readonly subjects: readonly DisclosedSubjectKind[];
    disclosed: number;
    anonymous: number;
    withheld: number;
    lastWithheldHolder?: string;
}

/**
 * The compiled rules, and their counters. Decides, per relayed request,
 * whether the provider holding the slot is told who calls (B2, B3, B4).
 */
export class CallerDisclosure {
    private readonly _rules: readonly ICompiledRule[];
    private readonly _bySlot = new Map<string, ICompiledRule[]>();

    constructor(rules: readonly ICallerDisclosureRule[] = []) {
        const problems = callerDisclosureProblems(rules);
        if (problems.length > 0) throw new Error(`authorization.callerDisclosure cannot be enforced: ${problems.join("; ")}.`);
        this._rules = rules.map((rule) => ({
            rule: Object.freeze({ ...rule }),
            slots: Object.freeze(rule.upstream !== undefined ? [rule.upstream] : [...new Set(rule.slots ?? [])]),
            subjects: Object.freeze([...(rule.subjects ?? DEFAULT_DISCLOSED_SUBJECTS)]),
            disclosed: 0,
            anonymous: 0,
            withheld: 0,
        }));
        for (const compiled of this._rules) {
            for (const slot of compiled.slots) {
                const list = this._bySlot.get(slot) ?? [];
                list.push(compiled);
                this._bySlot.set(slot, list);
            }
        }
    }

    /** No rule at all: the broker discloses nothing, anywhere. */
    get empty(): boolean {
        return this._rules.length === 0;
    }

    /** The upstream names the rules refer to, for the tunnel to check against its configuration. */
    get upstreams(): readonly string[] {
        return this._rules.flatMap((r) => (r.rule.upstream !== undefined ? [r.rule.upstream] : []));
    }

    /**
     * Decides for one client request relayed to `slot`: the disclosure when a
     * rule names the provider holding the slot, `null` otherwise. A covered
     * slot held by anyone else is counted as withheld (B3).
     */
    disclose(slot: string, holder: IDisclosureHolder, subject: IAuthorizationSubject): IDisclosure | null {
        const candidates = this._bySlot.get(slot);
        if (!candidates) return null;
        const match = candidates.find((c) =>
            c.rule.upstream !== undefined ? holder.upstream : !holder.upstream && holder.principalId !== undefined && holder.principalId === c.rule.provider
        );
        if (!match) {
            const first = candidates[0]!;
            first.withheld += 1;
            first.lastWithheldHolder = holder.upstream ? "upstream" : (holder.principalId ?? "anonymous");
            return null;
        }
        const ids = subject.ids.filter((id) => {
            const colon = id.indexOf(":");
            return colon > 0 && (match.subjects as readonly string[]).includes(id.slice(0, colon));
        });
        match.disclosed += 1;
        if (ids.length === 0) match.anonymous += 1;
        return { rule: match.rule.id, ids: Object.freeze(ids) };
    }

    /** The recipient as the audit names it. */
    recipientOf(ruleId: string): string {
        const rule = this._rules.find((r) => r.rule.id === ruleId)?.rule;
        return rule?.upstream !== undefined ? `upstream:${rule.upstream}` : (rule?.provider ?? "");
    }

    info(): readonly ICallerDisclosureRuleInfo[] {
        return this._rules.map((r) => ({
            id: r.rule.id,
            ...(r.rule.provider !== undefined ? { provider: r.rule.provider } : {}),
            ...(r.rule.upstream !== undefined ? { upstream: r.rule.upstream } : {}),
            slots: r.slots,
            subjects: r.subjects,
            disclosed: r.disclosed,
            anonymous: r.anonymous,
            withheld: r.withheld,
            ...(r.lastWithheldHolder !== undefined ? { lastWithheldHolder: r.lastWithheldHolder } : {}),
        }));
    }
}

/** Writes one disclosure to the authorization audit stream, unconditionally (B5). */
export function writeDisclosureAuditEvent(event: IDisclosureAuditEvent): void {
    console.error(`[broker] authorization ${JSON.stringify(event)}`);
}
