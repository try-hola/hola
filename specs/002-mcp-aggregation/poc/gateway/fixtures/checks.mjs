// MCP Gateway 01 PoC — test driver. Runs inside the fixture image on the "front" network
// (the network Traefik would use), plays both the MCP client and Hola's control plane
// (renders gateway config from /templates into /cfg atomically). Every gate prints one JSON
// result line and is appended to /evidence/results-<phase>.jsonl.
//
// usage: node checks.mjs <phase>      phases: main | restart-before | restart-after | modern | admin | failclosed
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import { Client as C2, StreamableHTTPClientTransport as T2 } from '@modelcontextprotocol/client';
import { Client as C1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as T1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

import { RICH_INPUT } from './defs.mjs';
import { h12, legacyInit, logSince, readLog, rpc, sleep, toolCallsIn } from './lib.mjs';

const PHASE = process.argv[2] ?? 'main';
const GW1 = 'http://mcp01-gw-gw:3000/mcp';
const GW2 = 'http://mcp01-gw-gw2:3000/mcp';
const STATS1 = 'http://mcp01-gw-gw:15020/metrics';
const PV = '2025-06-18';
const key = (p) => readFileSync(`/sec/client-${p}.key`, 'utf8').trim();
// Every client request also carries an OAuth-looking bearer, a browser cookie and an
// Authentik identity header, so pass-through to upstreams is detectable in fixture logs.
const HOSTILE = { authorization: 'Bearer client-side-oauth-token-must-not-reach-apps', cookie: 'authentik_session=browser-cookie', 'x-authentik-username': 'akadmin', 'x-forwarded-for': '203.0.113.9' };
const H = (p, extra = {}) => ({ 'x-api-key': key(p), ...HOSTILE, ...extra });

let failures = 0;
function record(gate, desc, pass, expected, observed, evidence = {}) {
    const result = pass === null ? 'NOT RUN' : pass === 'INFO' ? 'INFO' : pass ? 'PASS' : 'FAIL';
    if (result === 'FAIL') failures++;
    const line = { gate, phase: PHASE, desc, result, expected, observed, evidence, ts: new Date().toISOString() };
    appendFileSync(`/evidence/results-${PHASE}.jsonl`, JSON.stringify(line) + '\n');
    console.log(`${result.padEnd(7)} ${gate} — ${desc}\n        observed: ${typeof observed === 'string' ? observed : JSON.stringify(observed)}`);
}
async function gate(name, fn) {
    try {
        await fn();
    } catch (e) {
        record(name, 'gate threw', false, 'no exception', String(e?.stack ?? e).slice(0, 600));
    }
}

// ------------------------------------------------------------------ config rendering
// agentgateway apiKey keyHash format: sha256:<hex of the raw key>
const KH = (p) => 'sha256:' + createHash('sha256').update(key(p)).digest('hex');

function render(template, edits = []) {
    let text = readFileSync(`/templates/${template}`, 'utf8')
        .replaceAll('__KH_FULL__', KH('full'))
        .replaceAll('__KH_LIMITED__', KH('limited'))
        .replaceAll('__KH_NOPROF__', KH('noprof'));
    for (const e of edits) text = e(text);
    return text;
}
/** Drop the line(s) tagged `# tag:<name>` */
const dropTag = (name) => (t) => t.split('\n').filter((l) => !l.includes(`# tag:${name}`)).join('\n');
/** Drop a block delimited by `# begin:<name>` ... `# end:<name>` */
const dropBlock = (name) => (t) => t.replace(new RegExp(`[^\\n]*# begin:${name}[\\s\\S]*?# end:${name}[^\\n]*\\n`), '');
const replace = (a, b) => (t) => t.replace(a, b);

let configGeneration = 0;
/** Atomic write (temp file + rename in the same directory), like Hola's runtime writer. */
function writeConfig(text, file = '/cfg/config.yaml') {
    configGeneration++;
    const tmp = `${file}.tmp-${process.pid}-${configGeneration}`;
    writeFileSync(tmp, `# hola generation ${configGeneration}\n${text}`, { mode: 0o644 });
    renameSync(tmp, file);
    return Date.now();
}
async function metric(name, url = STATS1) {
    const text = await (await fetch(url)).text();
    const line = text.split('\n').find((l) => l.startsWith(name + ' ') || l.startsWith(name + '{'));
    return line ? Number(line.split(' ').pop()) : undefined;
}
async function waitFor(pred, timeoutMs = 20000, stepMs = 100) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        if (await pred()) return Date.now() - t0;
        await sleep(stepMs);
    }
    return null;
}
const toolNames = (r) => r.response?.result?.tools?.map((t) => t.name) ?? [];
const callText = (r) => r.response?.result?.content?.[0]?.text;
const isDenied = (r) => r.status !== 200 || !!r.response?.error;
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

// ================================================================== phase: main
async function main() {
    writeConfig(render('main.yaml'));
    await sleep(1500);
    const DEP = 'dep-7f3c2a9e-1b4d-4e8a-9c6f-2d5b8a1e3f70';

    // ---------------------------------------------------------------- aggregation + prefixing
    await gate('AGG-1', async () => {
        const s1 = await legacyInit(H('full'));
        const l1 = await rpc('tools/list', {}, { headers: H('full'), session: s1.session, protocol: PV });
        const s2 = await legacyInit(H('full'));
        const l2 = await rpc('tools/list', {}, { headers: H('full'), session: s2.session, protocol: PV });
        const names = toolNames(l1);
        const searches = names.filter((n) => n.endsWith('_search'));
        const ra = await rpc('tools/call', { name: 'a_search', arguments: { query: 'q' } }, { headers: H('full'), session: s1.session, protocol: PV });
        const rb = await rpc('tools/call', { name: 'b_search', arguments: { query: 'q' } }, { headers: H('full'), session: s1.session, protocol: PV });
        const ok = searches.includes('a_search') && searches.includes('b_search') && JSON.stringify(names) === JSON.stringify(toolNames(l2)) && callText(ra)?.startsWith('upstream=a') && callText(rb)?.startsWith('upstream=b');
        record('AGG-1', 'Virtual MCP aggregates targets; duplicate upstream name `search` is prefixed per target and routed correctly; order stable across sessions', ok, 'a_search->a, b_search->b, identical ordering in two sessions', { searchTools: searches, routedA: callText(ra), routedB: callText(rb), totalTools: names.length });
    });

    await gate('AGG-2', async () => {
        const { session } = await legacyInit(H('full'));
        const names = toolNames(await rpc('tools/list', {}, { headers: H('full'), session, protocol: PV }));
        const longest = names.reduce((m, n) => (n.length > m.length ? n : m), '');
        const depTools = names.filter((n) => n.startsWith(DEP + '_'));
        const over64 = names.filter((n) => n.length > 64).length;
        const over128 = names.filter((n) => n.length > 128).length;
        const charsetOk = names.every((n) => /^[A-Za-z0-9_.-]+$/.test(n));
        const callLong = await rpc('tools/call', { name: longest, arguments: {} }, { headers: H('full'), session, protocol: PV });
        // Prefix with a deployment-UUID-shaped target name: legal, but eats 41 chars of a 64-char client budget.
        record('AGG-2', 'Prefix charset/length: names are `<target>_<tool>`, never truncated or hashed; long names exceed MCP 128 SHOULD-limit and common 64-char client limits', 'INFO', 'documented behaviour', {
            longestLen: longest.length,
            longestCallable: callText(callLong)?.startsWith('long ok') ?? false,
            namesOver64: over64,
            namesOver128: over128,
            charsetWithinMcp: charsetOk,
            depPrefixedExample: depTools.find((n) => n.endsWith('_search')),
            depPrefixLen: DEP.length + 1
        });
    });

    // ---------------------------------------------------------------- preservation
    await gate('PRES-1', async () => {
        const { session } = await legacyInit(H('full'));
        const tools = (await rpc('tools/list', {}, { headers: H('full'), session, protocol: PV })).response.result.tools;
        // Ground truth: ask upstream b directly is impossible from this network (isolation), so compare
        // against the fixture's own definition that the fixture logs nowhere; instead compare a_* vs b_* (same source)
        // and against the known literal schema below.
        const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
        const rich = byName['b_rich_schema'];
        const ann = byName['b_annotated'];
        const expectRichInput = RICH_INPUT;
        const inputSame = JSON.stringify(rich.inputSchema) === JSON.stringify(expectRichInput);
        const outputPresent = !!rich.outputSchema?.properties?.echo;
        const annOk = ann.annotations?.readOnlyHint === true && ann.annotations?.destructiveHint === false && ann.annotations?.openWorldHint === false && ann.annotations?.title === 'Annotated (hint title)';
        const metaOk = JSON.stringify(ann._meta) === JSON.stringify({ 'com.example.hola/fixture': { upstream: 'b', level: 1 }, 'com.example.hola/nested': { a: [1, 2, { b: null }] } });
        const titleOk = ann.title === 'Annotated tool';
        record('PRES-1', 'tools/list preserves inputSchema ($defs/$ref/oneOf/enum/format/patterns), outputSchema, title, annotations and tool _meta verbatim', inputSame && outputPresent && annOk && metaOk && titleOk, 'byte-identical JSON for schema/_meta', { inputSame, outputPresent, annOk, metaOk, titleOk, keyOrderPreserved: Object.keys(rich.inputSchema).join(',') });
    });

    await gate('PRES-2', async () => {
        const { session } = await legacyInit(H('full'));
        const args = { query: 'hello', mode: 'exact', limit: 3, at: { x: 1, y: 2 }, tags: ['a', 'b'], filter: { field: 'f' }, extra: { k: 1.5 }, nullable: null };
        const rs = await rpc('tools/call', { name: 'b_rich_schema', arguments: args }, { headers: H('full'), session, protocol: PV });
        const fe = await rpc('tools/call', { name: 'b_fail_tool', arguments: {} }, { headers: H('full'), session, protocol: PV });
        const an = await rpc('tools/call', { name: 'b_annotated', arguments: {} }, { headers: H('full'), session, protocol: PV });
        const sc = rs.response?.result?.structuredContent;
        const scOk = sc?.upstream === 'b' && JSON.stringify(sc.echo) === JSON.stringify(args);
        const errOk = fe.response?.result?.isError === true && fe.response.result._meta?.['com.example.hola/error']?.code === 'E_FIXTURE' && !fe.response.error;
        const c0 = an.response?.result?.content?.[0];
        const annOk = c0?.annotations?.priority === 0.5 && c0?._meta?.['com.example.hola/content'] === true && an.response?.result?._meta?.['com.example.hola/fixture']?.upstream === 'b';
        record('PRES-2', 'tools/call preserves structuredContent, isError results (+result _meta), content annotations and content/result _meta', scOk && errOk && annOk, 'all preserved', { scOk, errOk, annOk, isErrorTransport: fe.status });
    });

    // ---------------------------------------------------------------- upstream auth + header hygiene
    await gate('UPAUTH-1', async () => {
        const t0 = Date.now();
        const { session } = await legacyInit(H('full'));
        const r = await rpc('tools/call', { name: 'a_headers', arguments: {} }, { headers: H('full'), session, protocol: PV });
        const seen = r.response?.result?.structuredContent?.headers ?? {};
        const expected = h12(`Bearer ${readFileSync('/upstream-secrets/a.token', 'utf8').trim()}`);
        const rejects = logSince('a', t0).filter((e) => e.kind === 'auth_reject').length;
        const cfg = readFileSync('/cfg/config.yaml', 'utf8');
        const tokenInConfig = cfg.includes(readFileSync('/upstream-secrets/a.token', 'utf8').trim());
        record('UPAUTH-1', 'Target A bearer credential loaded from a scoped FILE (backendAuth.key.file); upstream A sees exactly that credential; raw value absent from config', seen.authorization === expected && rejects === 0 && !tokenInConfig, 'authorization == hash(Bearer <file>), 0 auth rejects, token not in config', { upstreamSawAuthorization: seen.authorization, expected, authRejectsAtA: rejects, tokenInConfig });
    });

    await gate('UPAUTH-2', async () => {
        const { session } = await legacyInit(H('full'));
        const f = (await rpc('tools/call', { name: 'f_headers', arguments: {} }, { headers: H('full'), session, protocol: PV })).response?.result?.structuredContent?.headers ?? {};
        const b = (await rpc('tools/call', { name: 'b_headers', arguments: {} }, { headers: H('full'), session, protocol: PV })).response?.result?.structuredContent?.headers ?? {};
        const leaked = (hdrs) => ['authorization', 'cookie', 'x-authentik-username', 'x-forwarded-for', 'x-api-key'].filter((k) => k in hdrs);
        record('UPAUTH-2a', 'DEFAULT behaviour (target f, no header policy): client Authorization/Cookie/Authentik headers are NOT stripped before upstream dispatch', leaked(f).length === 0, 'no client credentials reach upstream', { leakedToF: leaked(f), clientAuthHashMatches: f.authorization === h12(HOSTILE.authorization) });
        record('UPAUTH-2b', 'MITIGATION (target b: policies.requestHeaderModifier.remove): client credentials/identity headers stripped; x-api-key consumed by apiKey policy', leaked(b).length === 0, 'none of authorization/cookie/x-authentik-*/x-forwarded-for/x-api-key at upstream', { leakedToB: leaked(b) });
        // Host header
        record('HOST-1', 'Host header toward upstream is rewritten to the target host (client Host not forwarded); port is omitted', 'INFO', 'Host = target host', { hostSeenByB: b.host, hostSeenByF: f.host });
    });

    // ---------------------------------------------------------------- profiles / authz / conditions
    await gate('PROF-1', async () => {
        const noKey = await rpc('initialize', { protocolVersion: PV, capabilities: {}, clientInfo: { name: 'x', version: '0' } }, { headers: HOSTILE });
        const badKey = await rpc('initialize', { protocolVersion: PV, capabilities: {}, clientInfo: { name: 'x', version: '0' } }, { headers: { 'x-api-key': 'hmcp_guess' } });
        const bearerOnly = await rpc('initialize', { protocolVersion: PV, capabilities: {}, clientInfo: { name: 'x', version: '0' } }, { headers: { authorization: `Bearer ${key('full')}` } });
        const cfg = readFileSync('/cfg/config.yaml', 'utf8');
        const rawInCfg = ['full', 'limited', 'noprof'].some((p) => cfg.includes(key(p)));
        const lists = {};
        for (const p of ['full', 'limited', 'noprof']) {
            const { session } = await legacyInit(H(p));
            lists[p] = toolNames(await rpc('tools/list', {}, { headers: H(p), session, protocol: PV }));
        }
        const ok = noKey.status === 401 && badKey.status === 401 && bearerOnly.status === 401 && !rawInCfg && lists.noprof.length === 0 && lists.limited.every((n) => n.endsWith('_search')) && lists.limited.length > 0 && !lists.full.some((n) => n.endsWith('_admin_secret'));
        record('PROF-1', 'Static named keys (stored as sha256 keyHash) with per-profile default-deny: no/invalid key -> 401 before any MCP data; unknown profile sees 0 tools; limited sees only *_search', ok, '401/401/401, noprof=0 tools, limited=search only, full without admin_secret', { noKey: noKey.status, badKey: badKey.status, keyAsBearer: bearerOnly.status, rawKeyInConfig: rawInCfg, counts: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.length])), limited: lists.limited });
    });

    await gate('AUTHZ-1', async () => {
        const t0 = Date.now();
        const out = {};
        for (const [p, tool] of [['limited', 'a_rich_schema'], ['limited', 'b_admin_secret'], ['noprof', 'b_search'], ['full', 'a_admin_secret'], ['limited', 'f_search']]) {
            const { session } = await legacyInit(H(p));
            const r = await rpc('tools/call', { name: tool, arguments: { query: 'x' } }, { headers: H(p), session, protocol: PV });
            out[`${p}:${tool}`] = { status: r.status, error: r.response?.error?.message, text: callText(r) };
        }
        await sleep(300);
        const reached = Object.fromEntries(['a', 'b', 'f'].map((u) => [u, toolCallsIn(logSince(u, t0))]));
        const secretRuns = ['a', 'b', 'f'].flatMap((u) => logSince(u, t0).filter((e) => e.kind === 'admin_secret_invoked'));
        const allDenied = Object.values(out).every((o) => o.error && !o.text);
        const noneReached = Object.values(reached).every((c) => c.length === 0) && secretRuns.length === 0;
        record('AUTHZ-1', 'mcpAuthorization denies guessed/unlisted tools on tools/call; fixture logs prove denied calls never reached any upstream', allDenied && noneReached, 'all denied, zero tools/call at a/b/f', { responses: out, upstreamToolCalls: reached });
    });

    await gate('COND-1', async () => {
        const t0 = Date.now();
        for (const p of ['limited', 'noprof']) {
            const { session } = await legacyInit(H(p));
            await rpc('tools/list', {}, { headers: H(p), session, protocol: PV });
            await rpc('tools/call', { name: 'f_search', arguments: { query: 'x' } }, { headers: H(p), session, protocol: PV });
        }
        await sleep(300);
        const fLimited = logSince('f', t0).filter((e) => e.kind === 'http').length;
        const t1 = Date.now();
        const { session } = await legacyInit(H('full'));
        await rpc('tools/list', {}, { headers: H('full'), session, protocol: PV });
        await sleep(300);
        const fFull = logSince('f', t1).filter((e) => e.kind === 'http').length;
        record('COND-1', 'CEL target condition (`apiKey.profile == "full"` on target f) excludes the target BEFORE contacting it (initialize/list/call)', fLimited === 0 && fFull > 0, '0 requests at f for limited/noprof sessions; >0 for full', { fRequestsLimitedAndNoprof: fLimited, fRequestsFull: fFull });
    });

    // ---------------------------------------------------------------- failure isolation
    await gate('FAIL-1', async () => {
        const { session, init } = await legacyInit(H('full'));
        const l = await rpc('tools/list', {}, { headers: H('full'), session, protocol: PV });
        const names = toolNames(l);
        const hasC = names.some((n) => n.startsWith('c_'));
        const dDelay = 3000;
        record('FAIL-1', 'failureMode=failOpen: unreachable target c (NXDOMAIN) is omitted, others served; slow target d (3s) delays the WHOLE fan-out tools/list (head-of-line)', init.status === 200 && !hasC && names.some((n) => n.startsWith('a_')), 'init 200, no c_* tools, list latency ≈ max(target latency)', { initStatus: init.status, cTools: hasC, listMs: l.ms, slowTargetDelayMs: dDelay, dPresent: names.some((n) => n.startsWith('d_')) });
    });

    await gate('TIME-1', async () => {
        const { session } = await legacyInit(H('full'));
        const t0 = Date.now();
        const slowP = rpc('tools/call', { name: 'a_slow', arguments: { ms: 9000 } }, { headers: H('full'), session, protocol: PV });
        await sleep(200);
        const fast = await rpc('tools/call', { name: 'b_search', arguments: { query: 'during-slow' } }, { headers: H('full'), session, protocol: PV });
        const slow = await slowP;
        record('TIME-1', 'Per-target timeout (a: policies.http.requestTimeout=5s) bounds a 9s streamed (SSE) tool call; a concurrent call to b on the SAME session is not blocked', slow.ms < 7000 && isDenied(slow) && fast.ms < 1500 && callText(fast)?.includes('during-slow'), 'slow call fails ≈5s, fast call <1.5s', { slowMs: slow.ms, slowStatus: slow.status, slowError: slow.response?.error ?? slow.text.slice(0, 200), fastMs: fast.ms, totalMs: Date.now() - t0 });
    });

    await gate('CANCEL-1', async () => {
        // SDK client: AbortSignal -> notifications/cancelled
        const c = new C1({ name: 'cancel', version: '1' });
        const t = new T1(new URL(GW1), { requestInit: { headers: H('full') } });
        await c.connect(t);
        const ac = new AbortController();
        const t0 = Date.now();
        const p = c.callTool({ name: 'b_slow', arguments: { ms: 6000 } }, undefined, { signal: ac.signal }).catch((e) => e);
        await sleep(800);
        ac.abort('user cancelled');
        await p;
        await sleep(1500);
        const entries = logSince('b', t0);
        const cancelSeen = entries.some((e) => e.kind === 'http' && e.rpc.some((r) => r.method === 'notifications/cancelled'));
        const upstreamAborted = entries.some((e) => e.kind === 'slow_cancelled');
        // Raw: client drops the HTTP request mid-call (no cancel notification)
        const ac2 = new AbortController();
        const { session } = await legacyInit(H('full'));
        const t1 = Date.now();
        const p2 = rpc('tools/call', { name: 'b_slow', arguments: { ms: 4000 } }, { headers: H('full'), session, protocol: PV, signal: ac2.signal }).catch((e) => e);
        await sleep(800);
        ac2.abort();
        await p2;
        await sleep(4500);
        const e2 = logSince('b', t1);
        record('CANCEL-1', 'Cancellation: SDK notifications/cancelled forwarded to the owning upstream and its handler aborts; raw HTTP disconnect behaviour recorded', cancelSeen && upstreamAborted, 'upstream receives notifications/cancelled and aborts', { cancelForwarded: cancelSeen, upstreamHandlerAborted: upstreamAborted, rawDisconnect: { upstreamAborted: e2.some((e) => e.kind === 'slow_cancelled'), upstreamRanToCompletion: e2.some((e) => e.kind === 'slow_done') } });
        await c.close();
    });

    await gate('CONC-1', async () => {
        const { session } = await legacyInit(H('full'));
        const t0 = Date.now();
        const N = 20;
        const rs = await Promise.all(Array.from({ length: N }, () => rpc('tools/call', { name: 'b_slow', arguments: { ms: 1500 } }, { headers: H('full'), session, protocol: PV })));
        const wall = Date.now() - t0;
        await sleep(200);
        const done = logSince('b', t0).filter((e) => e.kind === 'slow_done').length;
        record('CONC-1', 'Concurrency: 20 parallel 1.5s calls on one session all reach upstream concurrently (no native per-target/per-session concurrency cap in v1.8.1; only rate limits/timeouts)', 'INFO', 'documented', { parallel: N, ok: rs.filter((r) => !isDenied(r)).length, wallMs: wall, upstreamCompleted: done });
    });

    await gate('MULTI-1', async () => {
        const t0 = Date.now();
        let errors = 0;
        for (let i = 0; i < 8; i++) {
            const { session } = await legacyInit(H('full'));
            for (let j = 0; j < 3; j++) {
                const r = await rpc('tools/call', { name: 'e_search', arguments: { query: `s${i}-${j}` } }, { headers: H('full'), session, protocol: PV });
                if (isDenied(r)) errors++;
            }
        }
        await sleep(300);
        const hits = { e1: logSince('e1', t0).filter((e) => e.kind === 'http').length, e2: logSince('e2', t0).filter((e) => e.kind === 'http').length };
        const unknown = ['e1', 'e2'].flatMap((n) => logSince(n, t0).filter((e) => e.kind === 'unknown_session')).length;
        record('MULTI-1', 'One target, two endpoints (two containers sharing a Docker DNS alias): stateful upstream sessions stay on one endpoint (or fail)', errors === 0 && unknown === 0, '0 errors, 0 upstream unknown-session', { callErrors: errors, requestsPerEndpoint: hits, upstreamUnknownSession: unknown });
    });

    await gate('SESS-1', async () => {
        const c = new C1({ name: 'v1-sdk', version: '1.32.2' });
        let notified = 0;
        c.setNotificationHandler(ToolListChangedNotificationSchema, () => notified++);
        const t = new T1(new URL(GW1), { requestInit: { headers: H('full') } });
        await c.connect(t);
        const sid = t.sessionId ?? '';
        let decoded = null;
        try {
            decoded = JSON.parse(Buffer.from(sid, 'base64url').toString('utf8'));
        } catch {
            /* encrypted */
        }
        record('SESS-1', 'Legacy client (TS SDK v1.32.2): initialize negotiates, gateway issues Mcp-Session-Id', !!sid && t.protocolVersion != null, 'session id issued', { negotiated: t.protocolVersion, sessionIdLen: sid.length, sessionIdIsPlaintextJson: !!decoded, decodedShape: decoded ? { t: decoded.t, targets: decoded.s?.map((x) => x.t), upstreamSessionIdsVisible: decoded.s?.some((x) => !!x.s) } : null });
        // upstream list_changed propagation
        writeFileSync('/evidence/toggle-request', `b ${Date.now()}\n`);
        const ms = await waitFor(() => notified > 0, 15000);
        const after = (await c.listTools()).tools.map((x) => x.name);
        record('SESS-2', 'Upstream notifications/tools/list_changed (fixture b) reaches an existing legacy session via the GET SSE stream; re-list shows the new tool', ms !== null && after.includes('b_dynamic_extra'), 'notified within 15s', { notifiedAfterMs: ms, newToolListed: after.includes('b_dynamic_extra') });
        globalThis.__v1client = { c, notifiedRef: () => notified };
    });

    // ---------------------------------------------------------------- reload / revocation
    await gate('RELOAD-1', async () => {
        // Remove target f via atomic config rewrite; measure time until a NEW session no longer lists it.
        const { c, notifiedRef } = globalThis.__v1client;
        const before = notifiedRef();
        const old = await legacyInit(H('full'));
        const t0 = writeConfig(render('main.yaml', [dropBlock('target-f')]));
        // fine-grained: a NEW session can no longer route to f; coarse: a new session's list (fan-out incl. slow d)
        const ms = await waitFor(async () => {
            const s = await legacyInit(H('full'));
            return isDenied(await rpc('tools/call', { name: 'f_search', arguments: { query: 'probe' } }, { headers: H('full'), session: s.session, protocol: PV }));
        });
        const s2 = await legacyInit(H('full'));
        const listGone = !toolNames(await rpc('tools/list', {}, { headers: H('full'), session: s2.session, protocol: PV })).some((n) => n.startsWith('f_'));
        const listMs = Date.now() - t0;
        const fStart = Date.now();
        const stale = await rpc('tools/call', { name: 'f_search', arguments: { query: 'stale' } }, { headers: H('full'), session: old.session, protocol: PV });
        await sleep(300);
        const fReached = toolCallsIn(logSince('f', fStart));
        await sleep(2000);
        record('RELOAD-1', 'Target removal by atomic config rewrite (file watch, no restart): new sessions can no longer route to it and stop listing it', ms !== null && ms <= 10000 && listGone && listMs <= 10000, '≤10s', { newSessionRoutingGoneMs: ms, newSessionListGone: listGone, listCheckedByMs: listMs, writtenAt: new Date(t0).toISOString() });
        record('SESS-3', 'Stale session created BEFORE removal: tools/call to removed target fails closed and never reaches it', isDenied(stale) && fReached.length === 0, 'denied, 0 calls at f', { status: stale.status, error: stale.response?.error ?? stale.text.slice(0, 200), fToolCalls: fReached });
        record('SESS-4', 'Target-set change invalidates EXISTING legacy sessions (HTTP 404 session not found) instead of sending notifications/tools/list_changed; reloads that keep the target set do not', stale.status === 404 && notifiedRef() === before, 'stale session 404, no list_changed', { notificationsBefore: before, notificationsAfter: notifiedRef(), staleStatus: stale.status });
        const recover = await c.listTools().then((l) => `ok: ${l.tools.length} tools`, (e) => `error: ${e.message.slice(0, 120)}`);
        record('SESS-5', 'Official TS SDK client (v1.32.2) re-initializes transparently after the 404 (MCP spec: client MUST start a new session)', recover.startsWith('ok'), 'transparent re-initialize', { afterInvalidation: recover });
        await c.close();
        writeConfig(render('main.yaml'));
        await sleep(1500);
    });

    await gate('REVOKE-1', async () => {
        // Withdraw a key (limited) and a permission (full loses b_search) and time denial; 5 trials each.
        const keyTrials = [];
        const permTrials = [];
        const sessionResults = [];
        for (let i = 0; i < 5; i++) {
            writeConfig(render('main.yaml'));
            await waitFor(async () => (await legacyInit(H('limited'))).init.status === 200, 15000);
            const existing = await legacyInit(H('limited'));
            const t0 = writeConfig(render('main.yaml', [dropTag('key-limited')]));
            const ms = await waitFor(async () => (await rpc('tools/call', { name: 'b_search', arguments: { query: 'r' } }, { headers: H('limited'), session: existing.session, protocol: PV })).status === 401, 15000, 50);
            keyTrials.push(ms);
            sessionResults.push(ms !== null);
            void t0;
        }
        for (let i = 0; i < 5; i++) {
            writeConfig(render('main.yaml'));
            await sleep(1200);
            const { session } = await legacyInit(H('full'));
            const ok0 = !isDenied(await rpc('tools/call', { name: 'b_search', arguments: { query: 'x' } }, { headers: H('full'), session, protocol: PV }));
            writeConfig(render('main.yaml', [replace('mcp.tool.name != "admin_secret"', 'mcp.tool.name != "admin_secret" && !(mcp.tool.target == "b" && mcp.tool.name == "search")')]));
            const ms = await waitFor(async () => isDenied(await rpc('tools/call', { name: 'b_search', arguments: { query: 'x' } }, { headers: H('full'), session, protocol: PV })), 15000, 50);
            permTrials.push(ok0 ? ms : -1);
        }
        writeConfig(render('main.yaml'));
        await sleep(1200);
        const allUnder10 = [...keyTrials, ...permTrials].every((m) => m !== null && m >= 0 && m <= 10000);
        record('REVOKE-1', 'Permission withdrawal latency (config write -> denial), measured on an EXISTING session: key removal and per-tool rule removal', allUnder10 && sessionResults.every(Boolean), '≤10s every trial; existing sessions affected', { keyRemovalMs: keyTrials, keyRemovalMedianMs: median(keyTrials), toolRuleRemovalMs: permTrials, toolRuleMedianMs: median(permTrials) });
    });

    await gate('RELOAD-2', async () => {
        // Bad config that ALSO revokes the limited key: does the gateway fail closed or keep old config?
        writeConfig(render('main.yaml'));
        await sleep(1500);
        const syncBefore = await metric('agentgateway_config_synchronized');
        writeConfig(render('main.yaml', [dropTag('key-limited'), replace('failureMode: failOpen', 'failureMode: failOpen\n  bogusField: [')]));
        await sleep(3000);
        const stillWorks = (await legacyInit(H('limited'))).init.status === 200;
        const syncBad = await metric('agentgateway_config_synchronized');
        writeConfig(render('main.yaml', [replace("condition: 'apiKey.profile == \"full\"'", "condition: 'apiKey.profile == '")]));
        await sleep(3000);
        const syncBadCel = await metric('agentgateway_config_synchronized');
        const fStillListed = toolNames(await rpc('tools/list', {}, { headers: H('full'), session: (await legacyInit(H('full'))).session, protocol: PV })).some((n) => n.startsWith('f_'));
        writeConfig(render('main.yaml'));
        await sleep(2000);
        const syncAfter = await metric('agentgateway_config_synchronized');
        record('RELOAD-2', 'Invalid config on reload is REJECTED and the previous config keeps serving (not fail-closed): a revocation carried by a bad config does NOT take effect; agentgateway_config_synchronized drops to 0 (observable), returns to 1 after a good write', 'INFO', 'documented: keeps old config + metric signal', { syncBefore, revokedKeyStillWorksAfterBadConfig: stillWorks, syncAfterBadYaml: syncBad, syncAfterBadCel: syncBadCel, oldConditionStillApplied: fStillListed, syncAfterGoodConfig: syncAfter });
    });

    await gate('SECRET-1', async () => {
        // Rotate target A's credential file in place (Hola writes the new secret; the app is reconfigured).
        writeFileSync('/evidence/rotate-request', `a ${Date.now()}\n`);
        const rotated = await waitFor(() => {
            try {
                return readFileSync('/evidence/rotate-done', 'utf8').length > 0;
            } catch {
                return false;
            }
        }, 20000);
        const t0 = Date.now();
        const ms = await waitFor(async () => {
            const { session } = await legacyInit(H('full'));
            const r = await rpc('tools/call', { name: 'a_search', arguments: { query: 'rot' } }, { headers: H('full'), session, protocol: PV });
            return callText(r)?.startsWith('upstream=a');
        }, 20000, 200);
        record('SECRET-1', 'Backend credential file rotation is picked up without restart (referenced files are watched)', rotated !== null && ms !== null, 'calls to a succeed with the rotated token', { rotationSignalled: rotated !== null, recoveredAfterMs: ms, at: new Date(t0).toISOString() });
    });

    await gate('FAILC-1', async () => {
        writeConfig(render('main.yaml', [replace('failureMode: failOpen', 'failureMode: failClosed')]));
        await sleep(2000);
        const s = await legacyInit(H('full'));
        const l = s.session ? await rpc('tools/list', {}, { headers: H('full'), session: s.session, protocol: PV }) : null;
        const lim = await legacyInit(H('limited'));
        writeConfig(render('main.yaml'));
        await sleep(1500);
        record('FAILC-1', 'failureMode=failClosed (the default): ONE unreachable target (c) breaks initialize for the whole aggregate', 'INFO', 'documented', { fullInitStatus: s.init.status, fullInitError: s.init.response?.error?.message ?? s.init.text.slice(0, 160), listStatus: l?.status, limitedInitStatus: lim.init.status });
    });

    await gate('SESS-6', async () => {
        // Mitigation candidate: gateway statefulMode=stateless (no Mcp-Session-Id to invalidate; per-request upstream sessions).
        const stateless = (extra = []) => render('main.yaml', [replace('failureMode: failOpen', 'failureMode: failOpen\n  statefulMode: stateless'), ...extra]);
        writeConfig(stateless());
        await sleep(1500);
        const c = new C1({ name: 'v1-stateless', version: '1.32.2' });
        const t = new T1(new URL(GW1), { requestInit: { headers: H('full') } });
        await c.connect(t);
        const n0 = (await c.listTools()).tools.length;
        writeConfig(stateless([dropBlock('target-f')]));
        await sleep(1500);
        const n1 = await c.listTools().then((l) => l.tools.length, (e) => `error: ${e.message.slice(0, 100)}`);
        writeConfig(stateless());
        await sleep(1500);
        const t0 = Date.now();
        let multiErrors = 0;
        for (let i = 0; i < 8; i++) if (isDenied(await rpc('tools/call', { name: 'e_search', arguments: { query: `st${i}` } }, { headers: H('full'), protocol: PV }))) multiErrors++;
        const t1 = Date.now();
        await c.callTool({ name: 'b_search', arguments: { query: 'overhead' } });
        await sleep(300);
        const perCall = logSince('b', t1).filter((e) => e.kind === 'http').map((e) => e.method + ':' + (e.rpc[0]?.method ?? ''));
        await c.close();
        writeConfig(render('main.yaml'));
        await sleep(1500);
        record('SESS-6', 'MITIGATION statefulMode=stateless: no gateway session id; a legacy SDK client keeps working across target-set changes; cost = per-call upstream initialize/initialized/DELETE; does NOT fix multi-endpoint stateful upstreams', !t.sessionId && typeof n1 === 'number', 'no session id, list works after a target-set change', { sessionId: t.sessionId ?? null, toolsBefore: n0, toolsAfterTargetRemoval: n1, multiEndpointErrors: multiErrors, upstreamRequestsForOneToolCall: perCall, eHits: { e1: logSince('e1', t0).length, e2: logSince('e2', t0).length } });
    });
}

// ================================================================== restart phases
async function restartBefore() {
    writeConfig(render('main.yaml'));
    await sleep(1500);
    const { session } = await legacyInit(H('full'));
    const ok = callText(await rpc('tools/call', { name: 'b_search', arguments: { query: 'pre' } }, { headers: H('full'), session, protocol: PV }));
    writeFileSync('/evidence/pre-restart-session', session);
    const label = process.argv[3] ?? 'plain';   // one record per restart variant (was a bare RESTART-0 twice)
    record(`RESTART-0-${label}`, `Session created before gateway restart (${label})`, !!ok, 'call ok', { callOk: !!ok });
}
async function restartAfter() {
    const label = process.argv[3] ?? 'plain';
    const session = readFileSync('/evidence/pre-restart-session', 'utf8');
    const t0 = Date.now();
    const r = await rpc('tools/call', { name: 'b_search', arguments: { query: 'post' } }, { headers: H('full'), session, protocol: PV });
    await sleep(300);
    const bEntries = logSince('b', t0).filter((e) => e.kind === 'http');
    const fresh = await legacyInit(H('full'));
    const l = await rpc('tools/list', {}, { headers: H('full'), session: fresh.session, protocol: PV });
    record(`RESTART-1-${label}`, `After gateway restart (${label}): config re-applied from file; behaviour of a pre-restart Mcp-Session-Id recorded`, fresh.init.status === 200 && toolNames(l).length > 0, 'fresh sessions work; old session either resumes or fails cleanly', { oldSessionStatus: r.status, oldSessionResult: callText(r) ?? r.response?.error?.message ?? r.text.slice(0, 160), upstreamRequestsForOldSession: bEntries.length, freshTools: toolNames(l).length });
}

// ================================================================== phase: modern (gw2, all-modern upstreams)
async function modern() {
    writeConfig(render('modern.yaml'), '/cfg2/config.yaml');
    await sleep(1500);
    const url = new URL(GW2);
    const c2 = new C2({ name: 'v2', version: '2.5.0' }, { versionNegotiation: { mode: 'auto' } });
    const t2 = new T2(url, { requestInit: { headers: H('full') } });
    await c2.connect(t2);
    const disc = c2.getDiscoverResult();
    const list = await c2.listTools();
    record('ERA-1', 'v2 SDK client (auto) vs gateway with ALL-modern upstreams: negotiates 2026-07-28 via server/discover, no Mcp-Session-Id; aggregate list cache hints', c2.getNegotiatedProtocolVersion() === '2026-07-28' && !t2.sessionId, '2026-07-28, stateless', { negotiated: c2.getNegotiatedProtocolVersion(), sessionId: t2.sessionId ?? null, supportedVersions: disc?.supportedVersions, listTtlMs: list.ttlMs, listCacheScope: list.cacheScope, upstreamTtlMs: 60000, tools: list.tools.map((t) => t.name) });
    const c1 = new C1({ name: 'v1', version: '1.32.2' });
    const t1 = new T1(url, { requestInit: { headers: H('full') } });
    await c1.connect(t1);
    record('ERA-2', 'v1 SDK client vs same gateway: legacy initialize still served (dual-era)', !!t1.sessionId, 'legacy session', { negotiated: t1.protocolVersion, sessionIssued: !!t1.sessionId });
    // revocation in the modern era: per-request auth, no session to invalidate
    const before = await c2.callTool({ name: 'm_search', arguments: { query: 'pre' } }).then(() => 'ok', (e) => e.message);
    const t0 = writeConfig(render('modern.yaml', [dropTag('key-full')]), '/cfg2/config.yaml');
    const ms = await waitFor(async () => (await c2.callTool({ name: 'm_search', arguments: { query: 'x' } }).then(() => false, () => true)), 15000, 50);
    const legacyDenied = await c1.callTool({ name: 'm_search', arguments: { query: 'x' } }).then(() => false, () => true);
    const cachedList = await c2.listTools().then((l) => `served ${l.tools.length} tools`, (e) => `error: ${e.message.slice(0, 80)}`);
    record('ERA-3', 'Revocation applies to modern (stateless) clients on the next request and to existing legacy sessions; aggregate tools/list is not client-cached (ttlMs=0)', ms !== null && ms <= 10000 && legacyDenied, '≤10s, both denied', { beforeRevocation: before, modernDeniedAfterMs: ms, legacySessionDenied: legacyDenied, listAfterRevocation: cachedList, writtenAt: new Date(t0).toISOString() });
    writeConfig(render('modern.yaml'), '/cfg2/config.yaml');
    await sleep(1500);
    {
        const cm = new C2({ name: 'v2m', version: '2.5.0' }, { versionNegotiation: { mode: 'auto' } });
        await cm.connect(new T2(url, { requestInit: { headers: H('full') } }));
        const cl = new C1({ name: 'v1l', version: '1.32.2' });
        await cl.connect(new T1(url, { requestInit: { headers: H('full') } }));
        await cm.listTools();
        writeConfig(render('modern.yaml', [dropBlock('target-m2')]), '/cfg2/config.yaml');
        await sleep(1500);
        const ml = await cm.listTools().then((l) => l.tools.map((x) => x.name), (e) => `error: ${e.message.slice(0, 80)}`);
        const ll = await cl.listTools().then((l) => l.tools.length, (e) => `error: ${e.message.slice(0, 80)}`);
        record('ERA-5', 'Target-set change: a 2026-07-28 (stateless) client sees the new set on its next list with no reconnect; a legacy session on the same gateway is invalidated (404)', Array.isArray(ml) && !ml.includes('m2_search'), 'modern list updated', { modernListAfterRemoval: ml, legacyListAfterRemoval: ll });
        writeConfig(render('modern.yaml'), '/cfg2/config.yaml');
        await sleep(1500);
    }
    // Mixed fleet: gw1 has legacy-only upstreams -> auto client falls back to legacy initialize
    const c3 = new C2({ name: 'v2-mixed', version: '2.5.0' }, { versionNegotiation: { mode: 'auto' } });
    const t3 = new T2(new URL(GW1), { requestInit: { headers: H('full') } });
    let neg3;
    try {
        await c3.connect(t3);
        neg3 = c3.getNegotiatedProtocolVersion();
    } catch (e) {
        neg3 = `error: ${e.message}`;
    }
    const raw = await rpc('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': {} } }, { headers: { ...H('full'), 'mcp-method': 'tools/list' }, protocol: '2026-07-28' });
    record('ERA-4', 'v2 client (auto) vs gateway whose upstreams are 2025-era only: server/discover fans out, fails, client falls back to legacy; a forced 2026-07-28 request is forwarded as-is and fails upstream', 'INFO', 'documented', { negotiated: neg3, sessionIssued: !!t3.sessionId, forced2026ListStatus: raw.status, forced2026ListError: raw.response?.error?.message ?? raw.text.slice(0, 160) });
    process.exit(failures ? 1 : 0);
}

// ================================================================== phase: admin (unix-socket admin, stats off)
async function admin() {
    const r = await fetch('http://mcp01-gw-gw3:3000/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' }).then((x) => x.status, (e) => e.cause?.code);
    const ports = {};
    for (const p of [15000, 15020, 15021]) ports[p] = await fetch(`http://mcp01-gw-gw3:${p}/`).then((x) => x.status, (e) => e.cause?.code ?? e.message);
    const G3 = 'http://mcp01-gw-gw3:3000/mcp';
    const { session } = await legacyInit({ 'x-api-key': key('full') }, PV, G3);
    const t0 = Date.now();
    const slowP = rpc('tools/call', { name: 'slow', arguments: { ms: 9000 } }, { headers: { 'x-api-key': key('full') }, session, protocol: PV, url: G3 }).catch((e) => ({ thrown: e.cause?.code ?? e.message, ms: Date.now() - t0 }));
    await sleep(300);
    const fast = await rpc('tools/call', { name: 'search', arguments: { query: 'f' } }, { headers: { 'x-api-key': key('full') }, session, protocol: PV, url: G3 });
    const slow = await slowP;
    await sleep(6000);
    const bl = logSince('b', t0);
    record('TIME-2', 'Route timeout.responseIdleTimeout=4s bounds a 9s streamed tool call — by dropping the HTTP stream (no JSON-RPC error), the upstream handler is not cancelled', (slow.thrown !== undefined || slow.status !== 200) && (slow.ms ?? 0) < 6000, 'call ends ≈4s', { slow: slow.thrown ? { thrown: slow.thrown, ms: slow.ms } : { status: slow.status, ms: slow.ms, text: slow.text?.slice(0, 120) }, fastMs: fast.ms, upstreamCancelled: bl.some((e) => e.kind === 'slow_cancelled'), upstreamRanToCompletion: bl.some((e) => e.kind === 'slow_done') });
    const names = toolNames(await rpc('tools/list', {}, { headers: { 'x-api-key': key('full') }, session, protocol: PV, url: G3 }));
    record('AGG-3', 'Default prefixMode=conditional: with ONE target names are NOT prefixed, so every tool name changes when a second app is installed (set prefixMode: always in Hola)', 'INFO', 'documented', { singleTargetNames: names.slice(0, 4) });
    const t1 = Date.now();
    const out = [];
    for (let i = 0; i < 15; i++) {
        const r = await rpc('tools/call', { name: 'search', arguments: { query: `rl${i}` } }, { headers: { 'x-api-key': key('full') }, session, protocol: PV, url: G3 });
        out.push(r.status === 200 && r.response?.result?.isError && /rate limit/.test(callText(r) ?? '') ? 'limited' : r.status === 200 ? 'ok' : r.status);
    }
    const list = await rpc('tools/list', {}, { headers: { 'x-api-key': key('full') }, session, protocol: PV, url: G3 });
    await sleep(300);
    const reached = toolCallsIn(logSince('b', t1)).length;
    const limited = out.filter((x) => x === 'limited').length;
    record('RATE-1', 'localRateLimit (route, 10 requests/60s) bounds tools/call; rejections are returned as an isError tool RESULT (HTTP 200), never reach the upstream; initialize is not counted', limited > 0 && reached === out.filter((x) => x === 'ok').length, 'some limited, limited calls absent upstream', { outcomes: out, upstreamToolCalls: reached, toolsListAfterExhaustion: list.status === 200 ? (list.response?.result?.tools ? 'served' : JSON.stringify(list.response).slice(0, 120)) : list.status });
    record('ADMIN-2', 'Hardened listener config (adminAddr/statsAddr/readinessAddr on unix sockets in a shared volume): no TCP admin/stats/readiness reachable from any network; data plane still serves', ports[15000] === 'ECONNREFUSED' && ports[15020] === 'ECONNREFUSED' && ports[15021] === 'ECONNREFUSED' && typeof r === 'number', 'ECONNREFUSED on 15000/15020/15021', { dataPlaneStatus: r, tcp: ports });
}

const phases = { main, 'restart-before': restartBefore, 'restart-after': restartAfter, modern, admin };
await phases[PHASE]();
console.log(`phase ${PHASE}: ${failures} FAIL`);
process.exit(failures ? 1 : 0);
