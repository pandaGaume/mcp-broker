# mcp-broker on Cloudflare

One broker in one [Cloudflare Container](https://developers.cloudflare.com/containers/), behind a Worker that decides who gets in. For tests on a real server; what to settle before production is at the end.

```
page   -- wss://<host>/provider/<slot>?ticket=... --+
                                                    +--> Worker --> Durable Object "main" --> container, broker :3000
agent  -- https://<host>/<slot>/mcp  (Bearer) ------+    tickets      the only one
```

**Why not a plain Worker.** The broker needs Node's `upgrade` event, which Workers do not have, and keeps its slots and sessions in memory, while two requests to a Worker may reach two instances. Here every request goes to the same Durable Object, which owns the only container. **Never run two**: a page on one is unknown to the other.

## Deploy

Needs the Workers Paid plan, Docker running, and the broker sources of this checkout (the image is built from them, not from npm). Running all the time, the container costs about $7 a month in `lite` and $12 in `basic`, the $5 plan included, plus CPU time and traffic: an estimate from the [price list](https://developers.cloudflare.com/containers/platform/pricing/) of December 2026.

```sh
cd deploy/cloudflare
npm ci
npx wrangler login
```

In [wrangler.jsonc](wrangler.jsonc), set `PAGE_ORIGINS` to the exact origins of your pages. Then create the two secrets, each from `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`:

```sh
npx wrangler secret put TICKET_SECRET      # signs the tickets; your page server needs it too
npx wrangler secret put PROVIDER_SECRET    # between the Worker and the broker, nobody else needs it
npm run deploy
```

Wrangler may ask to create the Worker on the first `secret put`: accept. The first deployment takes a few minutes before the container answers.

## Tickets

A browser cannot send a header with a WebSocket, so it cannot present the broker's provider secret. The Worker checks a signed ticket instead, then adds that secret itself.

| role | shown as | opens |
|---|---|---|
| `page` | `?ticket=` on `/provider/<slot>` | publishing the slots it names, from an origin in `PAGE_ORIGINS` |
| `agent` | `Authorization: Bearer` | calling the slots it names |
| `ops` | `Authorization: Bearer` | `GET /_ops/status`, `POST /_ops/restart` |

Slots are exact names, `prefix*`, or `*`. A pattern never covers `_broker` or `_all`: `_broker` lists every slot, so write it in full for whoever needs it.

```sh
npm run ticket -- page  page-42   --ttl 5m  --sub alice
npm run ticket -- agent "page-*"  --ttl 12h --sub studio
npm run ticket -- ops             --ttl 10m
```

The script signs with the `TICKET_SECRET` of the environment or of `.dev.vars`: it must be the deployed one.

A ticket is checked **when a connection or a request arrives**. An open WebSocket outlives its ticket. There is no revocation: changing `TICKET_SECRET` voids them all. A page's ticket is in a URL, so it can end up in logs: keep it to a few minutes.

### In a page

Give each tab its own slot name. Two tabs with the same name: the second is refused, and takes over silently if the first one leaves. Your page server signs the ticket, once it knows who is asking, with `signTicket` from [src/ticket.js](src/ticket.js).

```ts
const slot = `page-${crypto.randomUUID()}`;

async function connect() {
    const ticket = await (await fetch(`/my-server/ticket?slot=${slot}`)).text(); // a fresh one each time
    const transport = new DirectTransport(`wss://<host>/provider/${slot}?ticket=${ticket}`);
    // build and start the MCP server on it; on close, wait a little and connect() again
}
```

`DirectTransport` does not reconnect by itself, and a container can stop at any time: the page must. `MultiplexTransport` does, but with the ticket it started with, and `/providers` needs a ticket for `*`, since its slots come in the frames.

### In an agent

```json
{
    "mcpServers": {
        "page": {
            "type": "http",
            "url": "https://<host>/page-42/mcp",
            "headers": { "Authorization": "Bearer ${MCP_TICKET}" }
        }
    }
}
```

## Check it

```sh
(cd ../../node && npm ci && npm run build)          # once
npm run check -- https://<host> --pages 60 --agents 60
npm run check -- https://<host> --idle 180          # do silent connections survive the proxy?
npm run check -- https://<host> --restart           # drops every connection of the broker
```

It signs its own tickets, opens its own slots (`check-<random>-<n>`), and exits 1 when something is refused that should not be, let in that should not be, lost, or delivered to the wrong agent.

`npm run dev` runs the Worker and the container locally, with `.dev.vars` (copy `.dev.vars.example`). Wrangler does not run containers on Windows itself: use WSL.

## Run it

- **A deployment does not replace the running broker.** The new Worker is live at once, the new image only after `POST /_ops/restart`. That drops every connection: pages reconnect, agents open a new session, calls in flight fail with `503`.
- **Cloudflare may stop the container**, for maintenance for instance. The next request starts another, with empty memory.
- **With nobody connected**, it stops after 15 minutes (`INACTIVITY_MS` in [src/index.ts](src/index.ts)), and the next connection starts it again, with empty memory. One page or agent left open keeps it running, and billed.
- **Size**: `INSTANCE` in `wrangler.jsonc`, applied at the next restart. With 60 pages and 180 agent sessions the broker stays under 100 MB, so `lite` (256 MiB) has the memory; its 1/16 vCPU has not been tried.
- **Logs**: `npx wrangler tail`.
- **Remove everything**: `npx wrangler delete`.

## Before production

- Agents share one anonymous identity inside the broker: the Worker checks the ticket, the broker audits nobody. Per-user rights and audit need the broker's OAuth ([authorization](../../docs/authorization.md)), which this setup does not turn on.
- Agents that run in a browser are not served: no CORS preflight is answered.
- Nothing limits the request rate. Add a rate limiting rule in front of the Worker.
- One container means one point of failure, and a ceiling on load.
