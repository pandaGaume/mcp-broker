import type { ILimitsConfig } from "../limits/controller";
import type { IBrokerMdnsOptions } from "../discovery/mdns";
import * as fs from "fs";
import { WsTunnel } from "./ws.tunnel";
import type { AllowedOrigins, IStaticMount, IWsTunnelOptions, ProviderTakeoverMode } from "./ws.interfaces";
import type { IResourceSubscriptionLimits } from "../subscriptions/resource.subscription.registry";
import { OtlpHttpTraceExporter, type IOtlpHttpTraceExporterOptions, type IProviderTelemetryOptions } from "../telemetry/index";
import type { IBrokerRuntimeTelemetryOptions } from "../telemetry/broker.runtime.telemetry";
import type { IStdioUpstreamConfig } from "../stdio.upstream";
import type { IRemoteUpstreamConfig } from "../remote.upstream";
import {
    buildDevAuth,
    buildJwtAuth,
    ProviderTableAuthenticator,
    SharedSecretProviderAuthenticator,
    type IDevAuthOptions,
    type IJwtAuthOptions,
    type IResolvedAuth,
    type IProviderAuthenticator,
    type IProviderCredential,
} from "../auth/index";
import type { IProtectedSlot } from "../authority/declaration";
import {
    authorizationWithEngine,
    compileAuthorizationPolicy,
    type IAuthorizationPolicyConfig,
    type IPolicyAuthorization,
    type IPolicyEngine,
    type ISlotResourceResolver,
} from "../authorization/index";

/**
 * Fluent builder that constructs a configured {@link WsTunnel}.
 *
 * @example
 * ```typescript
 * const tunnel = new WsTunnelBuilder()
 *     .withPort(3000)
 *     .withHost("localhost")
 *     .withStaticMount("/", "/abs/path/to/www")
 *     .build();
 *
 * await tunnel.start();
 * console.log("Broker listening on ws://localhost:3000");
 * console.log("  Provider connects to: ws://localhost:3000/provider/<name>");
 * console.log("  Clients  connect to:  ws://localhost:3000/<name>");
 * ```
 */
export class WsTunnelBuilder {
    private _mdns?: IBrokerMdnsOptions;
    private _port = 3000;
    private _host: string | undefined;
    private _providerPath = "/provider";
    private _providersPath = "/providers";
    private _clientPath = "/";
    private _ssePath = "/sse";
    private _messagesPath = "/messages";
    private _mcpPath = "/mcp";
    private _samplesIndexPath = "/__samples_index__";
    private _allowedOrigins: AllowedOrigins | undefined = undefined;
    private _providerHeartbeatIntervalMs: number | undefined = undefined;
    private _providerTakeover: ProviderTakeoverMode | undefined = undefined;
    private _providerRequestTimeoutMs: number | undefined = undefined;
    private _slotRetentionMs: number | undefined = undefined;
    private _resourceSubscriptions: Partial<IResourceSubscriptionLimits> | undefined = undefined;
    private _telemetry: IProviderTelemetryOptions | undefined = undefined;
    private _brokerRuntimeTelemetry: IBrokerRuntimeTelemetryOptions | undefined = undefined;
    private _staticMounts: IStaticMount[] = [];
    private _stdioUpstreams: IStdioUpstreamConfig[] = [];
    private _remoteUpstreams: IRemoteUpstreamConfig[] = [];
    private _stdioClient: { providerName: string } | undefined = undefined;
    private _tls: { cert: string; key: string } | undefined = undefined;
    private _brokerLocalGrammarsDir: string | undefined = undefined;
    private _auth: IResolvedAuth | undefined = undefined;
    private _providerAuth: IProviderAuthenticator | undefined = undefined;
    private _authorization: IPolicyAuthorization | undefined = undefined;
    private _slotResourceResolver: ISlotResourceResolver | undefined = undefined;
    private _providerSecret: string | undefined = undefined;
    private _providerCredentials: readonly IProviderCredential[] | undefined = undefined;
    private _limits: ILimitsConfig | undefined;
    private _resourceLimits: readonly import("../authority/resource.limits").IResourceLimitRule[] | undefined;
    private _protectedSlots: Readonly<Record<string, IProtectedSlot>> | undefined = undefined;
    private _securityVersion: string | undefined = undefined;
    private _authorizeBatchLimit: number | undefined = undefined;
    private _authorizationResultTimeoutMs: number | undefined = undefined;
    private _declarationOfflineThresholdMs: number | undefined = undefined;
    private _domains: Readonly<Record<string, readonly import("../authority/declaration").IConfiguredDomainOwner[]>> | undefined = undefined;
    private _callerDisclosure: readonly import("../authority/disclosure").ICallerDisclosureRule[] | undefined = undefined;

    /** Sets the TCP port the broker listens on. */
    withPort(port: number): this {
        this._port = port;
        return this;
    }

    /** Announce an introspection entry point on explicitly named LAN interfaces. Off by default. */
    withMdns(options: IBrokerMdnsOptions): this {
        this._mdns = options;
        return this;
    }

    /**
     * Sets the host/interface to bind to.
     * @default "0.0.0.0" (all interfaces)
     */
    withHost(host: string): this {
        this._host = host;
        return this;
    }

    /**
     * Sets the URL path the MCP provider connects to.
     * @default "/provider"
     */
    withProviderPath(path: string): this {
        this._providerPath = path;
        return this;
    }

    /**
     * Sets the URL path for multiplexed provider connections.
     * Multiple providers share a single WebSocket using the envelope protocol.
     * @default "/providers"
     */
    withProvidersPath(path: string): this {
        this._providersPath = path;
        return this;
    }

    /**
     * Sets the URL path MCP clients connect to.
     * @default "/"
     */
    withClientPath(path: string): this {
        this._clientPath = path;
        return this;
    }

    /**
     * Sets the URL path for the SSE stream (legacy Claude transport, GET).
     * @default "/sse"
     */
    withSsePath(path: string): this {
        this._ssePath = path;
        return this;
    }

    /**
     * Sets the URL path for JSON-RPC POST requests (legacy Claude transport).
     * @default "/messages"
     */
    withMessagesPath(path: string): this {
        this._messagesPath = path;
        return this;
    }

    /**
     * Sets the URL path for the Streamable HTTP transport (MCP 2025-03-26).
     * MCP Inspector and other 2025+ clients POST JSON-RPC here.
     * @default "/mcp"
     */
    withMcpPath(path: string): this {
        this._mcpPath = path;
        return this;
    }

    /**
     * Sets the URL path that returns a `{ files: string[] }` listing of the
     * `samples/` subdirectory under the root static mount.
     * @default "/__samples_index__"
     */
    withSamplesIndexPath(path: string): this {
        this._samplesIndexPath = path;
        return this;
    }

    /**
     * Allows browser origins to reach `/<slot>/mcp` and to open a WebSocket.
     *
     * Without this call no browser origin is accepted, which is the safe
     * default: a request carrying an `Origin` is refused with `403`, while one
     * carrying none (any non-browser client) always passes. Call it only when a
     * web page really has to talk to the broker. A page this broker serves on
     * loopback may publish as a provider without it.
     *
     * @example
     * ```typescript
     * builder.withAllowedOrigins(["https://app.example.com"]);
     * builder.withAllowedOrigins(/^https:\/\/[a-z0-9-]+\.example\.com$/);
     * builder.withAllowedOrigins((origin) => origin.endsWith(".example.com"));
     * ```
     */
    withAllowedOrigins(allowed: AllowedOrigins): this {
        this._allowedOrigins = allowed;
        return this;
    }

    /**
     * Sets how often the broker pings each connected provider socket to check
     * it is still there. Pass `0` to disable the heartbeat.
     *
     * A provider that misses a full interval is terminated and its slot freed,
     * which is what stops a half-open socket (a killed tab, a slept laptop, a
     * dropped VPN) from holding a slot for the ~2 hours it takes the OS to give
     * up on the TCP connection, refusing every reconnect in the meantime.
     *
     * Honest about what it proves: a pong is answered by the peer's network
     * stack, not by the page's JavaScript. It detects a dead process, machine or
     * network path, not a provider that is connected and simply not serving.
     * For that, see {@link withProviderRequestTimeout}.
     *
     * @default 30000
     */
    withProviderHeartbeat(intervalMs: number): this {
        this._providerHeartbeatIntervalMs = intervalMs;
        return this;
    }

    /**
     * Sets what happens when a provider connects to a slot another socket
     * already holds.
     *
     * - `"reject"`: the incumbent always keeps the slot.
     * - `"liveness"` (default): the incumbent keeps it only while it answers the
     *   heartbeat; a socket that missed its last ping is terminated.
     * - `"always"`: the newcomer wins, but **only** when
     *   {@link withProviderSecret} / {@link withProviderAuth} is configured and
     *   it authenticated as the same principal as the incumbent. Without that,
     *   the broker falls back to `"liveness"` and logs why: with provider auth
     *   off, unconditional takeover would let anyone who can reach the URL evict
     *   the real provider.
     */
    withProviderTakeover(mode: ProviderTakeoverMode): this {
        this._providerTakeover = mode;
        return this;
    }

    /**
     * Sets how long the broker waits for a provider to answer one request before
     * failing it with a JSON-RPC error naming the slot. Pass `0` to disable.
     *
     * Without a deadline, a provider that stays connected and never answers (a
     * browser tab throttled in the background is the ordinary case) leaves the
     * caller waiting forever with nothing to release it. Raise it if you host
     * genuinely long-running tools.
     *
     * @default 60000
     */
    withProviderRequestTimeout(timeoutMs: number): this {
        this._providerRequestTimeoutMs = timeoutMs;
        return this;
    }

    /**
     * Sets how long a slot nobody uses any more is remembered. Pass `0` to
     * remember every name until the broker stops.
     *
     * @default 600000
     */
    withSlotRetention(retentionMs: number): this {
        this._slotRetentionMs = retentionMs;
        return this;
    }

    /**
     * Bounds what `resources/subscribe` can make the broker hold. Fields left
     * out keep their default: 64 URIs per client, 1024 client subscriptions per
     * slot, URIs of at most 2048 characters.
     */
    withResourceSubscriptionLimits(limits: Partial<IResourceSubscriptionLimits>): this {
        this._resourceSubscriptions = { ...this._resourceSubscriptions, ...limits };
        return this;
    }

    /** Consumes provider telemetry notifications through a bounded exporter pipeline. */
    withTelemetry(options: IProviderTelemetryOptions): this {
        this._telemetry = options;
        return this;
    }

    /** Enables bounded, non-blocking OTLP/HTTP JSON process and broker-state metrics. */
    withBrokerRuntimeTelemetry(options: IBrokerRuntimeTelemetryOptions): this {
        this._brokerRuntimeTelemetry = options;
        return this;
    }

    /** Configures the dependency-free OTLP/HTTP JSON trace exporter. */
    withOtlpHttpTelemetry(options: IOtlpHttpTraceExporterOptions, limits: Omit<IProviderTelemetryOptions, "exporter"> = {}): this {
        this._telemetry = { ...limits, exporter: new OtlpHttpTraceExporter(options) };
        return this;
    }

    /**
     * Adds a static-file mount served over plain HTTP.
     * Can be called multiple times; longest-prefix match wins at runtime.
     *
     * @param urlPrefix  URL prefix that triggers this mount (e.g. `"/"` or `"/bundle"`).
     * @param dir        Absolute path to the directory to serve.
     */
    withStaticMount(urlPrefix: string, dir: string): this {
        this._staticMounts.push({ urlPrefix, dir });
        return this;
    }

    /**
     * Registers a stdio upstream provider. The broker spawns the configured
     * command and bridges its stdin/stdout as an MCP transport. Clients reach
     * it using `config.name` directly (e.g. `/<name>/mcp`).
     *
     * Can be called multiple times to register multiple providers.
     */
    withStdioUpstream(config: IStdioUpstreamConfig): this {
        this._stdioUpstreams.push(config);
        return this;
    }

    /**
     * Registers a remote MCP server reached by URL. The broker connects out to
     * it and exposes it as a provider slot named `config.name`, bridging the
     * Streamable HTTP / SSE / WebSocket transport for the slot's clients.
     *
     * Can be called multiple times to register multiple servers.
     */
    withRemoteUpstream(config: IRemoteUpstreamConfig): this {
        this._remoteUpstreams.push(config);
        return this;
    }

    /**
     * Enables the stdio client transport. The broker will read JSON-RPC from
     * `process.stdin` and write responses to `process.stdout`, bridging Claude
     * Desktop (or any stdio MCP client) to the named provider.
     *
     * All console output is automatically redirected to stderr in this mode so
     * stdout stays clean for the JSON-RPC stream.
     *
     * @param providerName  The provider the stdio client maps to.
     */
    withStdioClient(providerName: string): this {
        this._stdioClient = { providerName };
        return this;
    }

    /**
     * Enables HTTPS/WSS mode by supplying PEM-encoded certificate and key strings directly.
     * Call this when you already have the PEM content in memory.
     */
    withTls(cert: string, key: string): this {
        this._tls = { cert, key };
        return this;
    }

    /**
     * Enables HTTPS/WSS mode by reading the certificate and key from the given file paths.
     * Files are read synchronously at call time.
     *
     * @param certPath  Path to the PEM certificate file (e.g. `fullchain.pem`).
     * @param keyPath   Path to the PEM private-key file (e.g. `privkey.pem`).
     */
    withTlsFiles(certPath: string, keyPath: string): this {
        return this.withTls(fs.readFileSync(certPath, "utf8"), fs.readFileSync(keyPath, "utf8"));
    }

    /**
     * Sets the path to a user-supplied grammars directory whose
     * `<userAgent>/<locale>.json` files are merged on top of the packaged
     * grammars used by the embedded broker server (the reserved `_broker`
     * provider slot). Typically pointed at `.mcp-broker/grammars/`.
     */
    withBrokerLocalGrammarsDir(dir: string): this {
        this._brokerLocalGrammarsDir = dir;
        return this;
    }

    /**
     * Enables OAuth 2.1 resource-server authorization with a pre-resolved config
     * (e.g. a custom {@link IResolvedAuth} carrying your own `ITokenValidator`).
     * Prefer {@link withJwtAuth} for the standard JWKS-backed setup.
     */
    withAuth(auth: IResolvedAuth): this {
        this._auth = auth;
        return this;
    }

    /**
     * Enables OAuth 2.1 authorization with the default stateless JWT validator:
     * the broker verifies each bearer token's signature against the authorization
     * server's JWKS and its audience against the slot's canonical resource URI.
     *
     * @throws if `publicBaseUrl`, `authorizationServers`, or `jwksUri` are missing.
     */
    withJwtAuth(options: IJwtAuthOptions): this {
        this._auth = buildJwtAuth(options);
        return this;
    }

    /**
     * Enables development authorization: static bearer tokens bound to
     * subjects, accepted from loopback clients only, in front of the same
     * hierarchical policy as {@link withJwtAuth}. For a bench or a demo with
     * no authorization server; never for a deployment.
     *
     * @throws if no caller is given.
     */
    withDevAuth(options: IDevAuthOptions): this {
        this._auth = buildDevAuth(options);
        return this;
    }

    /** Installs a custom policy engine behind the broker's transport-neutral API. */
    withPolicyEngine(engine: IPolicyEngine): this {
        this._authorization = authorizationWithEngine(engine, {
            slotResourceResolver: this._slotResourceResolver,
        });
        return this;
    }

    /** Compiles and validates roles, assignments, denies, mappings, and paths. */
    withAuthorizationPolicy(config: IAuthorizationPolicyConfig): this {
        this._authorization = compileAuthorizationPolicy(config);
        return this;
    }

    /** Overrides the technical slot to hierarchical resource resolution strategy. */
    withSlotResourceResolver(resolver: ISlotResourceResolver): this {
        this._slotResourceResolver = resolver;
        return this;
    }

    /**
     * Authenticates providers (engines) with a custom {@link IProviderAuthenticator}.
     * Prefer {@link withProviderSecret} for the standard shared-secret setup.
     */
    withProviderAuth(authenticator: IProviderAuthenticator): this {
        this._providerAuth = authenticator;
        this._providerSecret = undefined;
        this._providerCredentials = undefined;
        return this;
    }

    /**
     * Gives every provider its own secret and identity: id, the subjects it
     * holds when it calls the broker as a client, and the resources it may
     * publish into. Combines with {@link withProviderSecret}, which keeps
     * yielding the legacy `"shared-secret"` principal.
     *
     * Needed for anything that must tell providers apart: declaring an
     * authorization domain, protecting a slot, restricting who publishes it.
     */
    withProviderPrincipals(credentials: readonly IProviderCredential[]): this {
        this._providerCredentials = [...credentials];
        this._providerAuth = new ProviderTableAuthenticator(this._providerCredentials, this._providerSecret);
        return this;
    }

    /**
     * Protects slots: only the subjects of `declaredBy` may call one, only
     * `publishedBy` may publish into it, and it never joins `_all`. Enforced
     * from startup; the declaring provider confirms it with its declaration.
     */
    withLimits(config: ILimitsConfig): this {
        this._limits = config;
        return this;
    }

    /** Operator engineering limits, intersected with every applicable provider limit. */
    withResourceLimits(rules: readonly import("../authority/resource.limits").IResourceLimitRule[]): this {
        this._resourceLimits = rules;
        return this;
    }

    withProtectedSlots(slots: Readonly<Record<string, IProtectedSlot>>): this {
        this._protectedSlots = { ...slots };
        return this;
    }

    /**
     * Fixes the owners of authorization domains, as `authorization.domains`
     * does in the security file: a listed domain may only be declared by its
     * listed identities, each on its subtree or below.
     */
    withDomains(domains: Readonly<Record<string, readonly import("../authority/declaration").IConfiguredDomainOwner[]>>): this {
        this._domains = { ...domains };
        return this;
    }

    /**
     * Caller disclosure, as `authorization.callerDisclosure` does in the
     * security file: each rule tells a named provider identity (on its slots)
     * or a declared upstream who is calling it, and every disclosure is
     * audited. See `docs/caller-disclosure.md`.
     */
    withCallerDisclosure(rules: readonly import("../authority/disclosure").ICallerDisclosureRule[]): this {
        this._callerDisclosure = [...rules];
        return this;
    }

    /** Stamps every `policyVersion` with this identifier of the security configuration. */
    withSecurityVersion(version: string): this {
        this._securityVersion = version;
        return this;
    }

    /** Caps the number of checks in one `broker/authorize` request. */
    withAuthorizeBatchLimit(limit: number): this {
        this._authorizeBatchLimit = limit;
        return this;
    }

    /** How long an awaited `broker/audit/result` may take before `broker_diagnose` reports it overdue. */
    withAuthorizationResultTimeout(ms: number): this {
        this._authorizationResultTimeoutMs = ms;
        return this;
    }

    /** How long a declaring provider may stay disconnected before `broker_diagnose` reports it (`declaration-owner-offline`). */
    withDeclarationOfflineThreshold(ms: number): this {
        this._declarationOfflineThresholdMs = ms;
        return this;
    }

    /**
     * Requires every provider connecting to `/provider/<slot>` or `/providers` to
     * present the given shared secret (via `X-Provider-Token` or `Authorization:
     * Bearer`). Closes off slot occupation by strangers.
     */
    withProviderSecret(secret: string): this {
        this._providerSecret = secret;
        this._providerAuth = this._providerCredentials ? new ProviderTableAuthenticator(this._providerCredentials, secret) : new SharedSecretProviderAuthenticator(secret);
        return this;
    }

    /** Constructs and returns a configured {@link WsTunnel}. */
    build(): WsTunnel {
        const baseAuthorization = this._authorization ?? this._auth?.authorization;
        const authorization = baseAuthorization && this._slotResourceResolver ? { ...baseAuthorization, slotResourceResolver: this._slotResourceResolver } : baseAuthorization;
        const options: IWsTunnelOptions = {
            mdns: this._mdns,
            port: this._port,
            host: this._host,
            providerPath: this._providerPath,
            providersPath: this._providersPath,
            clientPath: this._clientPath,
            ssePath: this._ssePath,
            messagesPath: this._messagesPath,
            mcpPath: this._mcpPath,
            samplesIndexPath: this._samplesIndexPath,
            allowedOrigins: this._allowedOrigins,
            providerHeartbeatIntervalMs: this._providerHeartbeatIntervalMs,
            providerTakeover: this._providerTakeover,
            providerRequestTimeoutMs: this._providerRequestTimeoutMs,
            slotRetentionMs: this._slotRetentionMs,
            resourceSubscriptions: this._resourceSubscriptions,
            telemetry: this._telemetry,
            brokerRuntimeTelemetry: this._brokerRuntimeTelemetry,
            staticMounts: this._staticMounts.length > 0 ? [...this._staticMounts] : undefined,
            stdioUpstreams: this._stdioUpstreams.length > 0 ? [...this._stdioUpstreams] : undefined,
            remoteUpstreams: this._remoteUpstreams.length > 0 ? [...this._remoteUpstreams] : undefined,
            stdioClient: this._stdioClient,
            tls: this._tls,
            brokerLocalGrammarsDir: this._brokerLocalGrammarsDir,
            auth: this._auth,
            providerAuth: this._providerAuth,
            authorization,
            slotResourceResolver: this._slotResourceResolver ?? authorization?.slotResourceResolver ?? this._auth?.slotResourceResolver,
            protectedSlots: this._protectedSlots,
            resourceLimits: this._resourceLimits,
            limits: this._limits,
            knownProviderPrincipals: this._providerCredentials?.map((c) => ({
                id: c.id,
                ...(c.subjects ? { subjects: [...c.subjects] } : {}),
                ...(c.allowedResources ? { allowedResources: [...c.allowedResources] } : {}),
            })),
            securityVersion: this._securityVersion,
            authorizeBatchLimit: this._authorizeBatchLimit,
            authorizationResultTimeoutMs: this._authorizationResultTimeoutMs,
            declarationOfflineThresholdMs: this._declarationOfflineThresholdMs,
            domains: this._domains,
            callerDisclosure: this._callerDisclosure,
        };
        return new WsTunnel(options);
    }
}
