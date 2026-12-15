/**
 * How deep a JSON-RPC frame may nest lists and objects.
 *
 * `JSON.parse` accepts any depth, `JSON.stringify` is recursive and throws
 * `RangeError` past a few thousand levels. The broker re-serializes what it
 * relays, so a frame of 40 kB made of brackets used to be accepted, registered
 * as pending, and then fail halfway: the pending entry later answered on an HTTP
 * response already sent, an uncaught exception that stopped the process.
 */
export const MAX_FRAME_DEPTH = 512;

/** Whether `frame` nests beyond {@link MAX_FRAME_DEPTH}. One pass, no recursion; brackets inside strings do not count. */
export function nestsTooDeep(frame: string): boolean {
    if (frame.length <= MAX_FRAME_DEPTH) return false;
    let depth = 0;
    for (let i = 0; i < frame.length; i++) {
        const code = frame.charCodeAt(i);
        if (code === 34) {
            for (i++; i < frame.length && frame.charCodeAt(i) !== 34; i++) if (frame.charCodeAt(i) === 92) i++;
        } else if (code === 91 || code === 123) {
            if (++depth > MAX_FRAME_DEPTH) return true;
        } else if (code === 93 || code === 125) depth--;
    }
    return false;
}
