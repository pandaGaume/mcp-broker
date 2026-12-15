/**
 * What a request asks for, from its URL alone. Everything the broker serves
 * and this does not name is refused: the container sees no other path.
 *
 * @typedef {{ kind: "page", slot: string | null, path: string }
 *   | { kind: "agent", slot: string, path: string }
 *   | { kind: "ops", action: "status" | "restart" }} Route
 *   `path`: what the container is asked for, rebuilt, never copied.
 *   A page's `slot` is `null` on `/providers`, where slots come in the frames.
 */

/** No leading dot in any segment, no control character, nothing to percent-encode but `/`. */
const SLOT = /^(?!.*\/\.)[A-Za-z0-9_][A-Za-z0-9._/-]{0,127}$/;

/**
 * @param {URL} url
 * @param {string} method
 * @param {boolean} upgrade
 * @returns {Route | null}
 */
export function routeOf(url, method, upgrade) {
    const segments = url.pathname.slice(1).split("/");
    if (segments.length > 2) return null;
    const [first = "", second] = segments;

    if (first === "_ops") {
        if (second === "status" && method === "GET") return { kind: "ops", action: "status" };
        if (second === "restart" && method === "POST") return { kind: "ops", action: "restart" };
        return null;
    }
    if (first === "providers") return upgrade && second === undefined ? { kind: "page", slot: null, path: "/providers" } : null;

    const encoded = first === "provider" ? second : first;
    let slot;
    try {
        slot = decodeURIComponent(encoded ?? "");
    } catch {
        return null;
    }
    if (!SLOT.test(slot)) return null;

    if (first === "provider") return upgrade ? { kind: "page", slot, path: `/provider/${encodeURIComponent(slot)}` } : null;

    const base = `/${encodeURIComponent(slot)}`;
    if (upgrade) return second === undefined ? { kind: "agent", slot, path: base } : null;
    if (second === "mcp" && ["GET", "POST", "DELETE"].includes(method)) return { kind: "agent", slot, path: `${base}/mcp` };
    if (second === "sse" && method === "GET") return { kind: "agent", slot, path: `${base}/sse` };
    const session = url.searchParams.get("sessionId");
    if (second === "messages" && method === "POST" && session) return { kind: "agent", slot, path: `${base}/messages?sessionId=${encodeURIComponent(session)}` };
    return null;
}
