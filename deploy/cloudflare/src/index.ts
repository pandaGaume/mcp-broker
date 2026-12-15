/**
 * One mcp-broker in one container, behind this Worker.
 *
 * The broker keeps its slots and sessions in memory, so every request must
 * reach the same process: a single Durable Object, always under the same name,
 * owns the only container. The Worker decides who gets in, and the container
 * has no other door.
 *
 *   page  --wss /provider/<slot>?ticket=...-->  Worker --> Durable Object --> broker :3000
 *   agent --https /<slot>/mcp (Bearer)------->
 */
import { DurableObject } from "cloudflare:workers";
import { routeOf } from "./route.js";
import { ticketCovers, verifyTicket } from "./ticket.js";

const PORT = 3000;

/** A container is billed while it runs. Counts only once no request or WebSocket is open; Cloudflare accepts up to 6 hours. */
const INACTIVITY_MS = 15 * 60 * 1000;

const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 15_000;

const refuse = (status: number, error: string): Response => Response.json({ error }, { status, headers: status === 401 ? { "www-authenticate": 'Bearer realm="mcp-broker"' } : {} });

export default {
    async fetch(request, env): Promise<Response> {
        const url = new URL(request.url);
        const upgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket";
        const route = routeOf(url, request.method, upgrade);
        if (!route) return refuse(404, "not_found");

        const bearer = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
        // A browser cannot set a header on a WebSocket: a page's ticket is in its URL. An agent's never is.
        const ticket = await verifyTicket(env.TICKET_SECRET, route.kind === "page" ? (url.searchParams.get("ticket") ?? bearer) : bearer);
        if (!ticket || ticket.role !== route.kind) return refuse(401, "invalid_ticket");

        const broker = env.BROKER.getByName("main", { locationHint: env.LOCATION as DurableObjectLocationHint });
        if (route.kind === "ops") return Response.json(route.action === "restart" ? await broker.restart(ticket.sub) : await broker.status());

        if (route.kind === "page") {
            // Absent outside a browser, where the ticket alone decides.
            const origin = request.headers.get("origin");
            const allowed = env.PAGE_ORIGINS.split(",").map((o) => o.trim());
            if (origin !== null && !allowed.includes(origin)) return refuse(403, "origin_not_allowed");
            // On /providers the slots come in the frames, which are not read here: only a ticket for every slot will do.
            if (route.slot === null ? !ticket.slots.includes("*") : !ticketCovers(ticket, route.slot)) return refuse(403, "slot_not_allowed");
        } else if (!ticketCovers(ticket, route.slot)) return refuse(403, "slot_not_allowed");

        const headers = new Headers(request.headers);
        for (const name of ["host", "authorization", "cookie", "x-provider-token"]) headers.delete(name);
        if (route.kind === "page") {
            // Checked above against PAGE_ORIGINS. The broker has no list here and would refuse it.
            headers.delete("origin");
            headers.set("x-provider-token", env.PROVIDER_SECRET);
        }
        return broker.fetch(new Request(`http://broker${route.path}`, { method: request.method, headers, body: request.body, signal: request.signal }));
    },
} satisfies ExportedHandler<Env>;

export class BrokerContainer extends DurableObject<Env> {
    private readonly _container: Container;
    private _starting: Promise<void> | undefined;
    private _monitoring: Promise<void> | undefined;
    private _startedAt: string | undefined;

    constructor(ctx: DurableObjectState, env: Env) {
        super(ctx, env);
        if (!ctx.container) throw new Error("BrokerContainer has no container: check `containers` in wrangler.jsonc");
        this._container = ctx.container;
        // This object can restart while its container keeps running; the timeout and the monitor do not survive that.
        if (this._container.running) void ctx.blockConcurrencyWhile(() => this._supervise());
    }

    override async fetch(request: Request): Promise<Response> {
        try {
            await this._ensureStarted();
            // Returned as it is: that is what carries a 101 and its WebSocket back.
            return await this._container.getTcpPort(PORT).fetch(request);
        } catch (error) {
            console.error("broker unreachable", error);
            return Response.json({ error: "broker_unavailable" }, { status: 503, headers: { "retry-after": "2" } });
        }
    }

    status(): { running: boolean; startedAt: string | null; instance: string } {
        // `startedAt` is unknown when this object restarted after the container did.
        return { running: this._container.running, startedAt: this._startedAt ?? null, instance: this.env.INSTANCE };
    }

    /** Stops the broker the way a deployment or a host maintenance does, and starts it on the deployed image. */
    async restart(by: string): Promise<{ running: boolean; startedAt: string | null; instance: string }> {
        console.log("broker restart asked by", by);
        if (this._container.running) {
            this._container.signal(15);
            for (const end = Date.now() + STOP_TIMEOUT_MS; this._container.running && Date.now() < end; ) await scheduler.wait(100);
            if (this._container.running) await this._container.destroy("did not stop on SIGTERM");
        }
        await this._ensureStarted();
        return this.status();
    }

    /** Starts the container when it is stopped, once for all the requests that find it so. */
    private _ensureStarted(): Promise<void> {
        if (this._container.running && !this._starting) return Promise.resolve();
        this._starting ??= this._start().finally(() => (this._starting = undefined));
        return this._starting;
    }

    private async _start(): Promise<void> {
        // The previous container is gone; let its monitor say so before another takes its place.
        await this._monitoring;
        this._container.start({
            image: this._container.images.broker,
            instance: this.env.INSTANCE as ContainerStartupOptions["instance"],
            enableInternet: false,
            env: {
                MCP_BROKER_HOST: "0.0.0.0",
                MCP_BROKER_PORT: String(PORT),
                MCP_BROKER_PROVIDER_SECRET: this.env.PROVIDER_SECRET,
                MCP_BROKER_PROVIDER_REQUEST_TIMEOUT_MS: this.env.PROVIDER_REQUEST_TIMEOUT_MS,
            },
        });
        await this._supervise();
        // start() does not wait for the port. Any answer will do: the broker has no health route, `/` is a 404.
        for (const end = Date.now() + READY_TIMEOUT_MS; Date.now() < end; await scheduler.wait(200)) {
            try {
                const answer = await this._container.getTcpPort(PORT).fetch("http://broker/", { signal: AbortSignal.timeout(1_000) });
                await answer.body?.cancel();
                this._startedAt = new Date().toISOString();
                return;
            } catch {
                /* not listening yet */
            }
        }
        throw new Error(`the broker did not listen on ${PORT} within ${READY_TIMEOUT_MS} ms`);
    }

    private async _supervise(): Promise<void> {
        await this._container.setInactivityTimeout(INACTIVITY_MS);
        // Only reported. Pages reconnect on their own, and the first request starts the next broker.
        this._monitoring ??= this._container
            .monitor()
            .then(
                () => console.log("broker stopped"),
                (error: unknown) => console.error("broker stopped with an error", error)
            )
            .finally(() => (this._monitoring = undefined));
        this.ctx.waitUntil(this._monitoring);
    }
}
