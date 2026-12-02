import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchStatusRound, fromServerResult, parseStatusRound, probe, STATUS_ENDPOINT } from './service-probe';

const galaxy = { slug: 'galaxy', website: 'https://usegalaxy.no' };
const round = {
    checkedAt: '2026-11-30T05:00:00Z',
    services: {
        galaxy: { url: 'https://usegalaxy.no/', status: 200, statusText: 'OK', latency: 84 },
        portal: { url: 'https://old.example.org/', status: null, error: 'dns', latency: 3 },
    },
};

function stubFetch(statusResponse: () => Promise<Response>) {
    const fetchMock = vi.fn((input: string, init?: RequestInit) =>
        input === STATUS_ENDPOINT
            ? statusResponse()
            : init?.mode === 'no-cors'
                ? Promise.resolve(new Response(null, { status: 200 }))
                : Promise.reject(new Error(`unexpected fetch ${input}`)),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

const json = (body: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe('fromServerResult', () => {
    it.each([
        [200, 'ok', 'HTTP 200'],
        [301, 'ok', 'HTTP 301 (redirect)'],
        [404, 'degraded', 'HTTP 404'],
        [502, 'error', 'HTTP 502'],
    ])('classifies HTTP %i as %s', (code, status, detail) => {
        expect(fromServerResult({ status: code, latency: 84 })).toEqual({ status, httpStatus: code, latency: 84, detail });
    });

    it('reports a failed check as down with the error as the detail', () => {
        expect(fromServerResult({ status: null, error: 'dns', latency: 3 })).toEqual({
            status: 'down', httpStatus: null, latency: 3, detail: 'DNS lookup failed',
        });
    });

    it('falls back to a generic detail when no error is given', () => {
        expect(fromServerResult({ status: null, latency: 3 }).detail).toBe('Connection failed');
    });
});

describe('parseStatusRound', () => {
    it.each([null, 'ok', [], { services: {} }, { checkedAt: '2026-11-30T05:00:00Z' }])('rejects %j', (body) => {
        expect(parseStatusRound(body)).toBeNull();
    });

    it('drops malformed entries and keeps the rest', () => {
        const parsed = parseStatusRound({
            checkedAt: round.checkedAt,
            services: {
                ...round.services,
                broken: { status: '200', latency: 1 },
                nolatency: { status: 200 },
                unknownerror: { status: null, error: 'constructor', latency: 1 },
            },
        });
        expect(Object.keys(parsed!.services).sort()).toEqual(['galaxy', 'portal']);
    });
});

describe('probe', () => {
    it('uses the server result for a known slug', async () => {
        const fetchMock = stubFetch(json(round));
        expect(await probe(galaxy)).toEqual({ status: 'ok', httpStatus: 200, latency: 84, detail: 'HTTP 200' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('matches by slug, not by URL', async () => {
        stubFetch(json(round));
        expect((await probe({ slug: 'portal', website: 'https://usegalaxy.no' })).status).toBe('down');
    });

    it.each([
        ['the request throws', () => Promise.reject(new TypeError('Failed to fetch'))],
        ['the prober has no round yet (503)', json({ error: 'no round yet' }, 503)],
        ['the proxy is not routed yet (404)', () => Promise.resolve(new Response('<html>404</html>', { status: 404 }))],
        ['the body is not JSON', () => Promise.resolve(new Response('<html>ok</html>', { status: 200 }))],
        ['the body has the wrong shape', json({ status: 'ok' })],
    ])('falls back to the browser when %s', async (_, response) => {
        const fetchMock = stubFetch(response);
        expect(await probe(galaxy)).toMatchObject({ status: 'reachable', httpStatus: null });
        expect(fetchMock).toHaveBeenCalledWith(galaxy.website, expect.objectContaining({ mode: 'no-cors' }));
    });

    it('falls back for a slug missing from the round', async () => {
        const fetchMock = stubFetch(json(round));
        const unibind = { slug: 'unibind', website: 'https://unibind.uio.no' };
        expect((await probe(unibind)).status).toBe('reachable');
        expect(fetchMock).toHaveBeenCalledWith(unibind.website, expect.objectContaining({ mode: 'no-cors' }));
    });

    it('reports down when the browser fallback fails too', async () => {
        vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
        expect(await probe(galaxy)).toMatchObject({ status: 'down', detail: 'Connection failed' });
    });
});

describe('fetchStatusRound', () => {
    it('shares one request between callers while it is pending', async () => {
        const fetchMock = stubFetch(json(round));
        const results = await Promise.all([
            probe(galaxy),
            probe({ slug: 'portal', website: 'https://old.example.org' }),
            fetchStatusRound(),
        ]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(results[2]?.checkedAt).toBe(round.checkedAt);
    });

    it('starts a new request once the previous one settled', async () => {
        const fetchMock = stubFetch(json(round));
        await fetchStatusRound();
        await fetchStatusRound();
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
