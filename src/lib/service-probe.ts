// Reachability of ELIXIR Norway services, shared by the detailed status page
// (service-status.tsx) and the compact index pill (service-status-summary.tsx).
// Keep this framework-agnostic.
//
// The prober (ELIXIR-NO/elixir-no-status) checks every service once a minute
// and the proxy in front of elixir.no serves its latest round at /api/status.
// Any service that round cannot answer for is probed from the browser instead.

export type Status = 'checking' | 'ok' | 'reachable' | 'degraded' | 'error' | 'down';

export type ProbeResult = {
    status: Status;
    httpStatus: number | null;
    latency: number;
    detail: string;
};

export type ProbeTarget = { slug: string; website: string };

type ServerError = 'blocked' | 'dns' | 'timeout' | 'refused' | 'tls' | 'connection';

type ServerResult = {
    status: number | null;
    error?: ServerError;
    latency: number;
};

export type StatusRound = {
    checkedAt: string;
    services: Record<string, ServerResult>;
};

export const STATUS_ENDPOINT = '/api/status';

const errorDetail: Record<ServerError, string> = {
    blocked: 'Address not allowed',
    dns: 'DNS lookup failed',
    timeout: 'Timed out',
    refused: 'Connection refused',
    tls: 'TLS error',
    connection: 'Connection failed',
};

export function classifyHttpCode(code: number): { status: Status; detail: string } {
    if (code >= 200 && code < 300) return { status: 'ok', detail: `HTTP ${code}` };
    if (code >= 300 && code < 400) return { status: 'ok', detail: `HTTP ${code} (redirect)` };
    if (code >= 400 && code < 500) return { status: 'degraded', detail: `HTTP ${code}` };
    return { status: 'error', detail: `HTTP ${code}` };
}

function isServerResult(value: unknown): value is ServerResult {
    if (typeof value !== 'object' || value === null) return false;
    const { status, error, latency } = value as Record<string, unknown>;
    return (status === null || Number.isInteger(status))
        && typeof latency === 'number'
        && (error === undefined || (typeof error === 'string' && Object.hasOwn(errorDetail, error)));
}

// Entries that don't have the expected shape are dropped, so those services
// fall back to the browser probe rather than showing a wrong state.
export function parseStatusRound(json: unknown): StatusRound | null {
    if (typeof json !== 'object' || json === null) return null;
    const { checkedAt, services } = json as Record<string, unknown>;
    if (typeof checkedAt !== 'string' || typeof services !== 'object' || services === null) return null;
    const valid: Record<string, ServerResult> = {};
    for (const [slug, result] of Object.entries(services)) {
        if (isServerResult(result)) valid[slug] = result;
    }
    return { checkedAt, services: valid };
}

export function fromServerResult(result: ServerResult): ProbeResult {
    if (result.status !== null) {
        const { status, detail } = classifyHttpCode(result.status);
        return { status, httpStatus: result.status, latency: result.latency, detail };
    }
    return {
        status: 'down',
        httpStatus: null,
        latency: result.latency,
        detail: result.error ? errorDetail[result.error] : 'Connection failed',
    };
}

let inFlight: Promise<StatusRound | null> | null = null;

// Resolves to null when the round is unavailable: the proxy is down, answers
// 503 before the prober's first round, or is not routed yet (GitHub Pages 404).
// Callers that ask while a request is pending share it.
export function fetchStatusRound(): Promise<StatusRound | null> {
    inFlight ??= fetch(STATUS_ENDPOINT, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
        .then(res => (res.ok ? res.json() : null))
        .then(parseStatusRound)
        .catch(() => null)
        .finally(() => { inFlight = null; });
    return inFlight;
}

export async function probe(target: ProbeTarget, round: Promise<StatusRound | null> = fetchStatusRound()): Promise<ProbeResult> {
    const result = (await round)?.services[target.slug];
    return result ? fromServerResult(result) : probeClientFallback(target.website);
}

export async function probeClientFallback(url: string): Promise<ProbeResult> {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
        await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
        return { status: 'reachable', httpStatus: null, latency: elapsed(), detail: 'Checked from your browser, reachability only' };
    } catch {
        return { status: 'down', httpStatus: null, latency: elapsed(), detail: 'Connection failed' };
    }
}
