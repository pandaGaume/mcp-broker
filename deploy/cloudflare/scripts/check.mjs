// Drives a deployed broker (or `npm run dev`) the way pages and agents do, and
// reports whether anything reached the wrong one.
//
//   npm run check -- http://127.0.0.1:8787
//   npm run check -- https://mcp-broker.<account>.workers.dev --pages 60 --agents 60
//   npm run check -- https://... --idle 180 --restart
//
//   --pages N --agents N --calls N   the load (20, 20, 10); each agent calls 3 pages
//   --idle S      leave every connection silent for S seconds, then use it again
//   --restart     stop the broker while calls are running, then start over. It
//                 drops EVERY connection of the broker: not on one in use.
//
// Signs its own tickets with TICKET_SECRET (environment or .dev.vars). Exits 1
// when an assertion fails. Needs `npm ci && npm run build` done once in ../../node.
import { secret } from "./secret.mjs";
import { signTicket } from "../src/ticket.js";

const { DirectTransport } = await import(new URL("../../../node/packages/provider/dist/index.js", import.meta.url).href);

const args = process.argv.slice(2);
const base = new URL(args[0] ?? "http://127.0.0.1:8787");
const number = (name, fallback) => (args.includes(`--${name}`) ? Number(args[args.indexOf(`--${name}`) + 1]) : fallback);
const PAGES = number("pages", 20);
const AGENTS = number("agents", 20);
const CALLS = number("calls", 10);
const IDLE = number("idle", 0);
const RESTART = args.includes("--restart");
const RUN = `check-${crypto.randomUUID().slice(0, 8)}`; // two runs, or a real page, never share a slot
const TICKET_SECRET = secret("TICKET_SECRET");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const slotOf = (i) => `${RUN}-${i}`;
const http = (path) => new URL(path, base).href;
const ws = (path) => http(path).replace(/^http/, "ws");
const ticket = (role, slots, ttlSeconds = 600) => signTicket(TICKET_SECRET, { role, slots, sub: RUN, ttlSeconds });

// A refused TCP connection never reached the Worker: trying again hides nothing. Windows refuses some when hundreds open at once.
let refusedConnections = 0;
const send = async (url, init) => {
    for (let left = 50; ; left--) {
        try {
            return await fetch(url, init);
        } catch (error) {
            if (error.cause?.code !== "ECONNREFUSED" || left === 0) throw error;
            refusedConnections++;
            await sleep(20 + Math.random() * 80);
        }
    }
};

let failures = 0;
const report = (ok, what, detail = "") => {
    if (!ok) failures++;
    console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail === "" ? "" : `: ${detail}`}`);
};

// --- A page: one slot, a tool that answers later with its own name and what it was given -----------------------------

async function openPage(i) {
    const page = { name: `P${i}`, closed: null, held: [], hold: false, transport: null };
    page.transport = new DirectTransport(ws(`/provider/${slotOf(i)}?ticket=${await ticket("page", [slotOf(i)])}`));
    page.transport.onMessage = async (data) => {
        const message = JSON.parse(data);
        if (message.id === undefined || !message.method) return;
        const reply = (body) => page.transport.isOpen && page.transport.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body }));
        if (message.method === "initialize")
            return reply({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: page.name, version: "0" } } });
        if (message.method === "tools/list") return reply({ result: { tools: [{ name: "work", inputSchema: { type: "object" } }] } });
        if (message.method !== "tools/call") return reply({ error: { code: -32601, message: "Method not found" } });
        const text = `${page.name}|${message.params.arguments.nonce}`;
        const progressToken = message.params._meta?.progressToken;
        if (progressToken !== undefined) page.transport.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: 1, message: text } }));
        if (page.hold) return void page.held.push({ id: message.id, text });
        await sleep(Math.random() * 40);
        reply({ result: { content: [{ type: "text", text }] } });
    };
    await new Promise((resolve, reject) => {
        page.transport.onOpen = resolve;
        page.transport.onError = (error) => (page.closed = error.message.replace(/ticket=[^&\s"]+/g, "ticket=***"));
        page.transport.onClose = () => reject(new Error(page.closed ?? "closed"));
        page.transport.connect();
    });
    page.transport.onClose = () => (page.closed ??= "closed");
    return page;
}

// --- An agent: ids and progress tokens counted from 1, like everyone else's: the worst case for a mix-up --------------

class Agent {
    id = 0;
    progress = [];
    constructor(i, bearer) {
        this.url = http(`/${slotOf(i)}/mcp`);
        this.headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}` };
    }
    async open() {
        const response = await this.post({ jsonrpc: "2.0", id: ++this.id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } } });
        this.headers["mcp-session-id"] = response.headers.get("mcp-session-id");
        this.server = (await this.read(response)).at(-1)?.result?.serverInfo?.name;
        await (await this.post({ jsonrpc: "2.0", method: "notifications/initialized" })).body?.cancel();
        this.abort = new AbortController();
        const stream = await send(this.url, { headers: { ...this.headers, accept: "text/event-stream" }, signal: this.abort.signal });
        this.streaming = stream.ok;
        void this.read(stream).catch(() => undefined).finally(() => (this.streaming = false));
        return this;
    }
    post(frame) {
        return send(this.url, { method: "POST", headers: this.headers, body: JSON.stringify(frame) });
    }
    async read(response) {
        if (!response.body) return [];
        const frames = [];
        const take = (text) => {
            const frame = JSON.parse(text);
            frames.push(frame);
            if (frame.method === "notifications/progress") this.progress.push(frame.params);
        };
        if (!response.headers.get("content-type")?.includes("event-stream")) {
            const text = await response.text();
            if (text) take(text);
            return frames;
        }
        let rest = "";
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
            const lines = (rest + chunk).split("\n");
            rest = lines.pop();
            for (const line of lines) if (line.startsWith("data: {")) take(line.slice(6));
        }
        return frames;
    }
    /** What the tool answered, or `ERR ...`: an error is never mistaken for an answer. */
    async work(nonce) {
        const id = ++this.id;
        try {
            const response = await this.post({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "work", arguments: { nonce }, _meta: { progressToken: id } } });
            const answers = (await this.read(response)).filter((f) => !f.method);
            if (answers.length !== 1 || answers[0].id !== id) return `ERR HTTP ${response.status} ${JSON.stringify(answers).slice(0, 160)}`;
            return answers[0].result?.content?.[0]?.text ?? `ERR ${answers[0].error?.code} ${answers[0].error?.message}`;
        } catch (error) {
            return `ERR ${error.cause?.code ?? error.message}`;
        }
    }
    async close() {
        this.abort?.abort();
        await send(this.url, { method: "DELETE", headers: this.headers }).then((r) => r.body?.cancel(), () => undefined);
    }
}

const openPages = async () => {
    const pages = [];
    for (let i = 0; i < PAGES; i++) pages.push(await openPage(i));
    return pages;
};
const bearer = await ticket("agent", [`${RUN}-*`], 24 * 3600);
const openAgents = () => Promise.all(Array.from({ length: AGENTS * 3 }, async (_, c) => ({ i: (Math.floor(c / 3) + (c % 3) * 7) % PAGES, agent: await new Agent((Math.floor(c / 3) + (c % 3) * 7) % PAGES, bearer).open() })));

async function load(label, connections, calls = CALLS) {
    const started = Date.now();
    const times = [];
    const errors = {};
    let good = 0;
    let crossed = 0;
    await Promise.all(
        connections.flatMap(({ i, agent }, c) =>
            Array.from({ length: calls }, async (_, n) => {
                await sleep(Math.random() * 500);
                const nonce = `${label}-c${c}-n${n}`;
                const at = performance.now();
                const answer = await agent.work(nonce);
                times.push(performance.now() - at);
                if (answer === `P${i}|${nonce}`) good++;
                else if (answer.startsWith("ERR")) errors[answer.replaceAll(RUN, "*")] = (errors[answer.replaceAll(RUN, "*")] ?? 0) + 1;
                else crossed++;
            })
        )
    );
    await sleep(300);
    let own = 0;
    let foreign = 0;
    connections.forEach(({ i, agent }, c) => {
        for (const { message } of agent.progress.filter((p) => p.message.includes(`|${label}-`))) message.startsWith(`P${i}|${label}-c${c}-`) ? own++ : foreign++;
    });
    times.sort((a, b) => a - b);
    const total = connections.length * calls;
    report(good === total && crossed === 0, `${label}: ${good}/${total} right answers, ${crossed} crossed`, `${Date.now() - started} ms, median ${Math.round(times[times.length >> 1])} ms, p95 ${Math.round(times[Math.floor(times.length * 0.95)])} ms`);
    for (const [error, count] of Object.entries(errors)) console.log(`       ${count} x ${error}`);
    report(foreign === 0 && own === total, `${label}: progress`, `${own}/${total} own, ${foreign} of another agent`);
}

// --- 1. The door ------------------------------------------------------------------------------------------------------

{
    const status = async (path, init) => {
        const response = await fetch(http(path), init);
        await response.body?.cancel();
        return response.status;
    };
    const asAgent = async (slots, ttl) => ({ method: "POST", headers: { authorization: `Bearer ${await ticket("agent", slots, ttl)}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    const expect = async (what, wanted, got) => report((await got) === wanted, what, await got);
    await expect("agent without a ticket is refused", 401, status(`/${slotOf(0)}/mcp`, { method: "POST" }));
    await expect("agent with an expired ticket is refused", 401, status(`/${slotOf(0)}/mcp`, await asAgent(["*"], -5)));
    await expect("agent on a slot its ticket does not cover is refused", 403, status(`/${slotOf(0)}/mcp`, await asAgent(["other-*"])));
    await expect("a `*` ticket does not open _broker, which lists every slot", 403, status("/_broker/mcp", await asAgent(["*"])));
    await expect("a path the Worker does not know is refused", 404, status("/"));
    await expect("an agent cannot restart the broker", 401, status("/_ops/restart", { ...(await asAgent(["*"])) }));
    const refused = async (path, headers) =>
        new Promise((resolve) => {
            const socket = new WebSocket(ws(path), { headers }); // the option is Node's, a browser has none
            socket.onopen = () => (socket.close(), resolve(false));
            socket.onerror = () => resolve(true);
        });
    report(await refused(`/provider/${slotOf(0)}`), "page without a ticket is refused");
    report(await refused(`/provider/${slotOf(0)}?ticket=${await ticket("page", ["other"])}`), "page on a slot its ticket does not cover is refused");
    report(await refused(`/provider/${slotOf(0)}?ticket=${await ticket("agent", ["*"])}`), "an agent's ticket does not publish a page");
    report(await refused(`/provider/${slotOf(0)}?ticket=${await ticket("page", ["*"])}`, { origin: "https://elsewhere.example" }), "a page on an origin that is not listed is refused");
    report(!(await refused(`/provider/${slotOf(0)}?ticket=${await ticket("page", [slotOf(0)])}`)), "a page with the right ticket is let in");
    await sleep(500); // the slot it just held is free again
}

// --- 2. Many pages, many agents ---------------------------------------------------------------------------------------

let pages = await openPages();
let connections = await openAgents();
report(connections.every(({ i, agent }) => agent.server === `P${i}`), `${PAGES} pages, ${connections.length} agent sessions, each on the page it asked for`);
await load("load", connections);

// --- 3. Silence -------------------------------------------------------------------------------------------------------

if (IDLE > 0) {
    console.log(`     silent for ${IDLE} s...`);
    await sleep(IDLE * 1000);
    report(pages.every((p) => p.transport.isOpen), "pages still connected after the silence", `${pages.filter((p) => p.transport.isOpen).length}/${PAGES}`);
    report(connections.every(({ agent }) => agent.streaming), "agent streams still open after the silence", `${connections.filter(({ agent }) => agent.streaming).length}/${connections.length}`);
    await load("after-silence", connections, 2);
}

// --- 4. The broker stops while calls are running ----------------------------------------------------------------------

if (RESTART) {
    for (const page of pages) page.hold = true;
    const pending = connections.map(({ agent }) => agent.work("cut"));
    await sleep(1_000);
    const held = pages.map((p) => p.held);
    const response = await fetch(http("/_ops/restart"), { method: "POST", headers: { authorization: `Bearer ${await ticket("ops", [])}` } });
    report(response.ok, "broker restarted", JSON.stringify(await response.json()));
    const cut = await Promise.all(pending);
    report(cut.every((a) => a.startsWith("ERR")), "calls in flight fail, none hangs or gets an answer", [...new Set(cut)].map((a) => a.slice(0, 80)).join(" / "));
    const again = await connections[0].agent.work("old-session");
    report(again.startsWith("ERR"), "a session of the previous broker is refused", again.slice(0, 80));

    for (const page of pages) page.transport.close();
    pages = await openPages();
    connections = await openAgents();
    // The pages now finish what the previous broker asked: that must reach nobody.
    for (const page of pages) page.hold = true;
    const fresh = connections.map(({ i, agent }, c) => agent.work(`fresh-${c}`).then((answer) => answer === `P${i}|fresh-${c}`));
    await sleep(1_000);
    pages.forEach((page, i) => held[i].forEach(({ id, text }) => page.transport.send(JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `LATE ${text}` }] } }))));
    await sleep(500);
    for (const page of pages) {
        page.hold = false;
        for (const { id, text } of page.held) page.transport.send(JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } }));
    }
    const right = (await Promise.all(fresh)).filter(Boolean).length;
    report(right === connections.length, "late answers of the previous broker reach nobody", `${right}/${connections.length} right answers`);
    await load("after-restart", connections);
}

await Promise.all(connections.map(({ agent }) => agent.close()));
for (const page of pages) page.transport.close();
if (refusedConnections > 0) console.log(`     ${refusedConnections} TCP connections refused before reaching the Worker, tried again`);
console.log(failures === 0 ? "\nall good" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
