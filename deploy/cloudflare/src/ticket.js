/**
 * Tickets: who may publish or call which slots, until when. Signed with
 * TICKET_SECRET (HMAC-SHA256), so the Worker needs no store to check one.
 *
 * Plain JavaScript on Web Crypto: the Worker, the scripts and your own page
 * server (Node 20 or later, or another Worker) import this same file.
 *
 * @typedef {"page" | "agent" | "ops"} TicketRole
 * @typedef {{ role: TicketRole, slots: string[], sub: string, exp: number }} Ticket
 *   `slots`: exact names, `prefix*`, or `*`. Neither pattern covers a slot
 *   starting with `_` (`_broker`, `_all`): those must be written in full.
 *   `sub`: who it was given to, for the logs. `exp`: seconds since the epoch.
 */

const encoder = new TextEncoder();

/** @param {string} secret */
const keyOf = (secret) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** @param {Uint8Array} bytes */
const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** @param {string} text */
const fromBase64Url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * @param {string} secret
 * @param {{ role: TicketRole, slots: string[], sub: string, ttlSeconds: number }} grant
 * @returns {Promise<string>}
 */
export async function signTicket(secret, { role, slots, sub, ttlSeconds }) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const body = toBase64Url(encoder.encode(JSON.stringify({ role, slots, sub, exp })));
    const signature = await crypto.subtle.sign("HMAC", await keyOf(secret), encoder.encode(body));
    return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/**
 * The ticket, or `null` when it is missing, forged, malformed or expired.
 *
 * @param {string} secret
 * @param {string | null | undefined} text
 * @returns {Promise<Ticket | null>}
 */
export async function verifyTicket(secret, text) {
    const [body, signature, extra] = (text ?? "").split(".");
    if (!body || !signature || extra !== undefined) return null;
    try {
        if (!(await crypto.subtle.verify("HMAC", await keyOf(secret), fromBase64Url(signature), encoder.encode(body)))) return null;
        /** @type {Ticket} */
        const ticket = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
        return Array.isArray(ticket.slots) && ticket.exp > Date.now() / 1000 ? ticket : null;
    } catch {
        return null;
    }
}

/**
 * @param {Ticket} ticket
 * @param {string} slot
 */
export function ticketCovers(ticket, slot) {
    return ticket.slots.some((pattern) => pattern === slot || (pattern.endsWith("*") && !slot.startsWith("_") && slot.startsWith(pattern.slice(0, -1))));
}
