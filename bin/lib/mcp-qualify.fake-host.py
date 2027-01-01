#!/usr/bin/env python3
"""A fake Hola host for bin/lib/mcp-qualify.selftest.sh: the CLI, the VM shell, the MCP route and
Authentik's API, as far as the `mcp` phase's cases use them. State is one JSON file in $QS_STATE.
$QS_BUG makes one behaviour wrong, so the selftest can prove the case that asserts it fails.

TEST-HARNESS ONLY. Usage: fake-host.py <cli|ssh|client|install|ak|curl|oauth> args...
"""
import base64
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time

STATE = os.environ["QS_STATE"]
BUG = os.environ.get("QS_BUG", "")
FREEZE = json.load(open(os.environ["MCP_FREEZE_FILE"]))


def now():
    """Real time plus what the selftest's stubbed `sleep` skipped."""
    try:
        return time.time() + int(open(os.environ["QS_STATE"] + ".clock").read() or 0)
    except FileNotFoundError:
        return time.time()


def load():
    try:
        return json.load(open(STATE))
    except FileNotFoundError:
        return {
            "deps": {}, "profiles": {}, "tokens": {}, "bindings": [], "switch": "off", "reason": "operator",
            "env": {}, "calls": {}, "unauthorized": {}, "modes": {}, "down": [], "n": 0, "backup": None,
            "catalog": [], "rate": 0, "gen": 3, "applied_env": {}, "lag": {}, "prm_stale": 0, "daemon_trusts": [],
            # Catalog sources as the server holds them: the built-in `hola` and any `source add`ed.
            # A custom source's index is read on first use and again on `refresh`, never in between
            # (the server caches it for 24 h); "published" is the catalog.json the VM serves now,
            # "pushed" the bundles in the throwaway registry.
            "sources": {"hola": {"apps": BUILTIN}}, "published": {}, "pushed": [],
            # The manifest each pushed bundle carries ("app:version" -> manifest), staged on the VM
            # before the push. The single-instance guard reads multiInstance from it.
            "staged": {}, "manifests": {},
            # Set by a restore that deletes /data under a running Traefik (see ssh()).
            "traefik_stale": False,
            # Reads of the API that come before the server answers again after a restart.
            "api_cold": 0,
            # Container start counts (for .State.StartedAt), and a started app's target that the
            # gateway has not reconnected yet: its remaining reads, by deployment.
            "starts": {}, "warming": {}, "self_restart": [],
            # Lifecycle jobs, oldest first ({deploymentId, type, status, error}); an app container's
            # exit code once it has stopped; the isolation mode the stack last came up with.
            "jobs": [], "exit": {}, "iso_up": "",
        }


def save(s):
    json.dump(s, open(STATE, "w"))


def out(v):
    print(v if isinstance(v, str) else json.dumps(v))


def fail(msg="refused", code=1):
    sys.stderr.write(msg + "\n")
    sys.exit(code)


def opt(args, name, default=None):
    return args[args.index(name) + 1] if name in args else default


ENDPOINTS = {"fixture-a": ["default"], "fixture-b": ["default"], "omnigraph": ["graphs"],
             "hindsight": ["bank1", "bank2"], "uptime-kuma": [], "fixture-bad": []}
TOOLS = {"fixture-a": ["search", "echo", "admin_secret"], "fixture-b": ["search", "echo", "admin_secret"],
         "omnigraph": ["query", "list_graphs"], "hindsight": ["list_memories", "retain"]}


# The built-in catalog's apps the phase installs from it; any version (None) is listed.
BUILTIN = {"omnigraph": None, "hindsight": None, "uptime-kuma": None}
RESERVED_SOURCES = {"hola"}


def catalog_of(s, source):
    """A source's index as the server reads it ({app: {version: oci ref} or None}), or None."""
    src = s["sources"].get(source)
    if src is None:
        return None
    if src["apps"] is None:
        src["apps"] = json.loads(json.dumps(s["published"]))
    return src["apps"]


def locate(s, source, app, ver):
    """What the server's locateApp and version lookup refuse, or None: an app is looked up in the
    one source named (`hola` when none is), and a custom source's bundle must exist to be pulled."""
    apps = catalog_of(s, source)
    if apps is None or app not in apps:
        return f"Failed [APP_NOT_FOUND]: HTTP 404: app {app} is not in catalog source {source}"
    versions = apps[app]
    if versions is None:
        return None
    if ver not in versions:
        return f"Failed [VERSION_NOT_FOUND]: HTTP 404: {app} has no version {ver or '(none)'} in {source}"
    ref = versions[ver]
    # A custom source's bundle must be in a registry its `source add` allowed (bundles.ts
    # matchesAllowlist); the fixture registry is in no default allowlist.
    allowed = s["sources"][source].get("allow", [])
    if not any(re.match("^" + re.escape(p).replace(r"\*", ".*") + "(?:$|[:/])", ref) for p in allowed):
        return f"Failed [REF_NOT_ALLOWED]: {ref} is not in a registry catalog source {source} allows"
    if ref.rsplit("/", 1)[-1] not in s["pushed"]:
        return f"Failed: could not pull {ref}: manifest unknown"
    return None


def confirmed(a, what):
    """A destructive command without a terminal refuses unless --yes (lib/confirm.ts)."""
    if "--yes" not in a and "-y" not in a:
        fail(f"Failed [CONFIRMATION_REQUIRED]: refusing to {what} non-interactively; pass --yes")


def dep_of(s, dep):
    if dep not in s["deps"]:
        fail(f"Failed [NOT_FOUND]: HTTP 404: no deployment {dep}")
    return s["deps"][dep]


def tid(dep, ep):
    return f"t{dep.replace('-', '')}{ep}"


def legacy(s):
    return s["env"].get("HOLA_APP_NETWORK_ISOLATION") == "legacy"


def effective(s):
    # An absent switch counts as on: the fake's host gate is on once the stack is up.
    return s["switch"] in ("on", "absent") and (not legacy(s) or BUG == "legacy-serves")


def active_targets(s):
    for dep, d in s["deps"].items():
        if d["state"] != "running" and BUG != "stop-keeps-tools":
            continue
        if s["warming"].get(dep, 0) > 0:
            continue
        for ep in d["consented"]:
            yield dep, ep


def principal(s, key):
    """(profile, kind) for a presented credential, or None."""
    if key is None:
        return None
    if key == "apikey" and BUG == "apikey-accepted":
        return ("qualify", "token")
    if key.startswith("jwt."):
        claims = json.loads(base64.urlsafe_b64decode(key.split(".")[1] + "=="))
        if claims["typ"] == "id" and BUG != "id-token-accepted":
            return None
        if claims["exp"] < now() and BUG != "expired-accepted":
            return None
        if not s["bindings"] and BUG != "unbind-ignored":
            return None
        return (s["bindings"][0] if s["bindings"] else "qualify", "oauth")
    t = s["tokens"].get(key)
    if not t:
        return None
    if t["revoked"] and BUG not in ("revoke-ignored", "restore-resurrects"):
        return None
    return (t["profile"], "token")


def visible(s, profile):
    grants = s["profiles"].get(profile, {})
    names = []
    for dep, ep in active_targets(s):
        allowed = grants.get(f"{dep}/{ep}")
        if allowed is None or s["lag"].get(f"{profile}|{dep}/{ep}", 0) > 0:
            continue
        for tool in TOOLS[s["deps"][dep]["app"]]:
            if allowed == "*" or tool in allowed or BUG == "ungranted-listed":
                names.append((f"{tid(dep, ep)}_{tool}", dep))
                if BUG == "same-tool-twice":
                    names.append((f"{tid(dep, ep)}_{tool}", dep))
    return names


# Response headers of the last rpc() answer (Retry-After, x-ratelimit-*).
HDR = {}


def rate_limited(s, method, params):
    """The answer over the rate limit, as agentgateway v1.8.1 gives it on an MCP route
    (mcp/mod.rs maybe_convert_mcp_error): a JSON-RPC error -32003 for a request with an id, an
    isError result for tools/call, and HTTP 429 with Retry-After only for a notification."""
    limit = int(s["applied_env"]["HOLA_MCP_RATE_LIMIT_PER_MINUTE"])
    reset = HDR["x-ratelimit-reset"]
    HDR["x-ratelimit-remaining"] = "0"
    if BUG == "rate-limit-429" or method.startswith("notifications/"):
        if BUG != "notify-not-429" or not method.startswith("notifications/"):
            HDR["retry-after"] = str(max(1, int(reset)))
            return 429, None, None
        return 202, None, None
    if method == "tools/call":
        if BUG == "rate-limit-reaches-upstream":
            dep = next((d for d in s["deps"] if params.get("name", "").startswith(tid(d, "default") + "_")), None)
            if dep:
                s["calls"][dep] = s["calls"].get(dep, 0) + 1
        return 200, {"result": {"isError": True, "content": [{"type": "text", "text":
                     f"rate limit exceeded (retry after {reset}s; limit {limit}, remaining 0)"}]}}, None
    data = {"limit": limit, "remaining": 0}
    if BUG != "rate-refusal-no-retry":
        data["retryAfterSeconds"] = int(reset)
    return 200, {"error": {"code": -32003, "message": "rate limit exceeded", "data": data}}, None


def rpc(s, key, params, headers, host, version, method, url_key):
    """(status, body-dict or None, www-authenticate)"""
    HDR.clear()
    if s.get("traefik_stale"):
        # Traefik lost its file-provider watch: the route it still holds names the gateway's old
        # address, and nothing it was given after the restore is loaded.
        return 502, None, None
    if host and BUG != "foreign-host-routed":
        return 404, None, None
    if headers.get("origin") and BUG != "origin-accepted":
        return 403, None, None
    forged = "x-hola-profile" in headers
    if forged and BUG == "forged-headers-trusted":
        key = next(iter(s["tokens"]), None)
    who = principal(s, key)
    self_restart(s)
    warm(s)
    if "gateway" in s["down"] or "adapter" in s["down"] and BUG != "adapter-down-serves":
        return 502, None, None
    if not who:
        return (200, {"result": {"tools": []}}, None) if BUG == "no-auth-open" else (401, None, "Bearer realm=\"mcp\"")
    if not effective(s):
        return 503, None, None
    if s["env"].get("HOLA_MCP_PRIVATE_SOURCES") and BUG != "sources-ignored":
        return 403, None, None
    # One bucket for the route, refilled whole every 60 s from the generation that set the limit.
    window = s.get("rate_window") or now()
    while now() >= window + 60:
        window += 60
        s["rate"] = 0
    s["rate_window"] = window
    s["rate"] += 1
    limit = s["applied_env"].get("HOLA_MCP_RATE_LIMIT_PER_MINUTE")
    if limit:
        HDR["x-ratelimit-limit"] = limit
        HDR["x-ratelimit-remaining"] = str(max(0, int(limit) - s["rate"]))
        HDR["x-ratelimit-reset"] = str(max(0, int(window + 60 - now())))
    allowed = int(limit) + (1 if BUG == "rate-limit-off-by-one" else 0) if limit else 0
    if limit and s["rate"] > allowed and BUG != "no-rate-limit":
        return rate_limited(s, method, params)
    if method.startswith("notifications/"):
        return 202, None, None
    if version and version > "2026" and BUG != "version-breaks":
        return 404, {"error": {"message": "method not found"}}, None
    if version and BUG == "version-breaks":
        return 500, None, None
    names = visible(s, who[0])
    # A widened grant is served from the gateway's next generation: one read later.
    for k in s["lag"]:
        s["lag"][k] = max(0, s["lag"][k] - 1)
    if method == "tools/list":
        return 200, {"result": {"tools": [{"name": n} for n, _ in names]}}, None
    name = params.get("name")
    target = dict(names).get(name)
    dep_of = next((d for d in s["deps"] if any(name.startswith(tid(d, e) + "_") for e in s["deps"][d]["consented"])), None)
    if target is None:
        if BUG == "ungranted-served" and dep_of:
            target = dep_of
        elif BUG == "denied-counted" and dep_of:
            s["calls"][dep_of] = s["calls"].get(dep_of, 0) + 1
            return 400, {"error": {"message": "unknown tool"}}, None
        else:
            return 400, {"error": {"message": "unknown tool"}}, None
    if target in s["down"] and BUG != "upstream-down-serves":
        return 502, None, None
    mode = s["modes"].get(target, {}).get("mode", "ok")
    s["calls"][target] = s["calls"].get(target, 0) + (2 if BUG == "retried" and mode == "slow" else 1)
    if mode == "redirect" and BUG != "redirect-passed":
        return 500, {"error": {"message": "failed to send message"}}, None
    if mode == "redirect":
        return 302, None, None
    idle = s["applied_env"].get("HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS")
    if mode == "slow" and idle and s["modes"][target].get("delayMs", 0) > int(idle) * 1000 and BUG != "no-idle-timeout":
        return 500, None, None
    if mode == "exact":
        # #816: the pinned gateway's bound on an upstream JSON answer is 2,097,152 bytes.
        size = s["modes"][target].get("bytes", 0)
        bound = 2097151 if BUG == "bound-lower" else 2097152
        if size > bound and BUG != "oversize-served":
            if BUG == "huge-wedges":
                s["down"].append(target)
            if BUG == "oversize-bare-500":
                return 500, None, None
            code = -32000 if BUG == "oversize-other-code" else -32603
            return 500, {"jsonrpc": "2.0", "id": 1, "error": {"code": code, "message": "failed to send message"}}, None
    return 200, {"result": {"content": []}}, None


def client(args):
    s = load()
    cmd, rest = args[0], args[1:]
    key_file = opt(rest, "--key-file")
    key = open(key_file).read().strip() if key_file else None
    if key and key == os.environ.get("QS_API_KEY"):
        key = "apikey"
    if cmd == "sdk":
        if BUG == "sdk-fails":
            fail("sdk: connect failed")
        out({"tools": 3, "called": True})
        return
    if cmd == "burst":
        n = int(opt(rest, "--count"))
        cap = int(s["env"].get("HOLA_MCP_MAX_IN_FLIGHT") or 64)
        accepted = n if BUG == "no-cap" else min(n, cap)
        out({"n": n, "accepted": accepted, "refused429": n - accepted, "other": 0, "slowestMs": 5})
        return
    if cmd == "sequence":
        answers = []
        for step in opt(rest, "--steps").split(","):
            method = {"list": "tools/list", "call": "tools/call", "notify": "notifications/initialized"}[step]
            params = {"name": opt(rest, "--tool"), "arguments": {}} if step == "call" else {}
            status, body, _ = rpc(s, key, params, {}, None, None, method, key_file)
            result = (body or {}).get("result")
            error = (body or {}).get("error") or {}
            answers.append({
                "step": step, "status": status,
                "served": result is not None and result.get("isError") is not True,
                "errorCode": error.get("code"), "errorMessage": error.get("message"),
                "retryAfterSeconds": (error.get("data") or {}).get("retryAfterSeconds"),
                "isError": bool(result and result.get("isError") is True),
                "text": " ".join(c.get("text", "") for c in (result or {}).get("content", [])),
                "retryAfter": HDR.get("retry-after"), "rateLimitRemaining": HDR.get("x-ratelimit-remaining"),
                "rateLimitReset": HDR.get("x-ratelimit-reset"),
            })
        save(s)
        out({"answers": answers})
        return
    headers = {}
    for i, a in enumerate(rest):
        if a == "--header":
            k, v = rest[i + 1].split(":", 1)
            headers[k.strip().lower()] = v.strip()
    params = json.loads(opt(rest, "--params", "{}"))
    status, body, www = rpc(s, key, params, headers, opt(rest, "--host"), opt(rest, "--version"),
                            opt(rest, "--method", "tools/list"), key_file)
    save(s)
    tools = [t["name"] for t in body["result"]["tools"]] if body and "tools" in body.get("result", {}) else None
    text = "" if body is None else json.dumps(body)
    if status == 401 and BUG == "401-leaks-tools":
        text = '{"tools":[]}'
    if status == 401 and BUG == "no-www-authenticate":
        www = None
    out({"status": status, "ms": 1, "bytes": len(text), "wwwAuthenticate": www, "tools": tools,
         "ok": bool(body and "result" in body), "error": ((body or {}).get("error") or {}).get("message"),
         "errorCode": ((body or {}).get("error") or {}).get("code"), "body": text})


def install(args):
    s = load()
    ref, name = args[0], opt(args, "--name", args[0].split("@")[0])
    app, _, ver = ref.partition("@")
    source = opt(args, "--source", "hola")
    refused = locate(s, source, app, ver)
    if refused:
        save(s)
        fail(refused)
    sets = dict(a.split("=", 1) for i, a in enumerate(args) if i and args[i - 1] == "--set")
    # The single-instance guard (deployment.ts assertInstanceAllowed, run by preflight): a second copy
    # of an app needs its manifest's multiInstance or --allow-multiple. `hola install --json` names
    # the failed check since the CLI fix; before it, the answer was only "Preflight failed.".
    manifest = s["manifests"].get(f"{app}:{ver}", {}) if source != "hola" else {}
    copy = next((d for d in s["deps"].values() if d["app"] == app), None)
    if copy and manifest.get("multiInstance") is not True and "--allow-multiple" not in args:
        save(s)
        fail(f"Preflight failed: instance: '{app}' is already installed as '{copy['name']}' and follows "
             "'stable'. This app is single-instance.")
    # Hindsight's default LLM provider (anthropic) exits at start without a key; the job fails.
    if app == "hindsight" and not sets.get("LLM_API_KEY") and sets.get("LLM_PROVIDER", "anthropic") == "anthropic":
        save(s)
        fail("Failed: the install job failed: hindsight-api exited (1): LLM API key is required")
    s["n"] += 1
    dep = f"{name}-{s['n']}" if name != "fixture-a2" or BUG != "same-deployment" else next(iter(s["deps"]))
    consentable = [] if app == "fixture-bad" and BUG != "bad-manifest-accepted" else ENDPOINTS[app]
    if app == "fixture-bad" and BUG == "bad-manifest-accepted":
        consentable = ["default"]
    bank = {"digest": ""}
    for b in FREEZE["bundles"]:
        if b["app"] == app and b["version"] == ver and isinstance(b.get("oci"), str):
            bank["digest"] = b["oci"].split("@")[1]
    if BUG == "wrong-digest" and app in ("omnigraph", "hindsight"):
        bank["digest"] = "sha256:" + "0" * 64
    pre_pilot = (app, ver) in (("omnigraph", "0.1.1"), ("hindsight", "0.2.1"))
    s["deps"][dep] = {"app": app, "name": name, "version": ver, "declared": consentable if not pre_pilot else [],
                      "consented": [], "state": "running", "digest": bank["digest"], "sets": sets,
                      "direct": "open" if pre_pilot else "closed", "source": source}
    save(s)
    print(dep)
    print(f"https://{name}.apps.test")


def cli(args):
    s = load()
    in_progress(s)
    a = [x for x in args if x != "--json"]
    if s.get("api_cold", 0) > 0:
        # The server is starting: the CLI reaches no API, and `mcp status` names no provider.
        s["api_cold"] = 10 ** 6 if BUG == "api-never-ready" else s["api_cold"] - 1
        save(s)
        if a[:2] == ["mcp", "status"]:
            out({"error": {"code": "API_UNREACHABLE", "message": "could not reach the Hola API"}})
        fail("Failed [API_UNREACHABLE]: could not reach the Hola API")
    if a[:2] == ["mcp", "status"]:
        if "apply_after" in s:
            if s["apply_after"] > 0:
                s["apply_after"] -= 1
            else:
                del s["apply_after"]
                s["gen"] += 1
                s["applied_env"] = {k: s["env"].get(k, "") for k in GATEWAY_LIMITS}
        counts = {"targets": {"active": len(list(active_targets(s))), "pending": 0, "degraded": 0, "withdrawn": 0},
                  "bindings": len(s["bindings"]), "activeTokens": sum(not t["revoked"] for t in s["tokens"].values())}
        state = "denied" if legacy(s) and BUG != "legacy-allowed" else "ready"
        out({"effective": "on" if s["switch"] in ("on", "absent") else "off",
             "operatorSwitch": {"state": s["switch"], "reason": s["reason"]},
             "provider": {"state": state},
             "exposure": {"mode": "public" if BUG == "exposure-public" else "private"},
             "gateway": {"state": "stuck" if BUG == "gateway-stuck" else "healthy", "desiredGeneration": s["gen"],
                         "appliedGeneration": s["gen"], "limits": limits(s),
                         "concurrencyBound": "none" if BUG == "no-bound" else "ingress"},
             "auth": {"oauth": {"state": "ready", "issuer": "https://auth.apps.test/application/o/hola-mcp/",
                                "clientId": "" if BUG == "no-oauth" else "hola-mcp-client"}},
             "endpoint": {"route": "emitted"}, "counts": counts})
    elif a[:2] == ["mcp", "enable"]:
        if BUG == "enable-fails":
            fail()
        # The #820 fault, MCP on by the host gate and no switch written, three ways: a candidate that
        # predates the fix (the frozen rc.22; its answer has neither `changed` nor `recorded`, and the
        # harness accepts it), and two with the new answer that must fail: one that says it recorded
        # nothing, and one that claims a record it never wrote.
        unrecorded = BUG in ("pre-820-candidate", "enable-unrecorded", "enable-claims-recorded")
        changed = s["switch"] == "off"
        s["switch"], s["reason"] = ("absent" if unrecorded else "on"), "operator"
        answer = {"effective": "on", "operatorSwitch": {"state": s["switch"], "reason": s["reason"]}}
        if BUG != "pre-820-candidate":
            answer.update(changed=changed, recorded=BUG == "enable-claims-recorded" or not unrecorded)
        out(answer)
        # The OAuth resource is provisioned after the switch, and the gateway serves the metadata only
        # from the generation after that: the first reads still answer from the one before.
        s["prm_stale"] = 2
    elif a[:2] == ["mcp", "disable"]:
        confirmed(a, "disable MCP aggregation")
        s["switch"] = "off"
    elif a[:3] == ["mcp", "target", "list"]:
        self_restart(s)
        warm(s)
        rows = []
        for dep, d in s["deps"].items():
            for ep in d["declared"]:
                on = ep in d["consented"] and (d["state"] == "running")
                state = "active" if on else "pending-consent"
                if on and (dep in s["down"] and BUG != "app-exits-after-enforce" or s["warming"].get(dep, 0) > 0):
                    state = "pending"   # the app's container is not (yet) serving the gateway
                rows.append({"deploymentId": dep, "endpointId": ep, "targetId": tid(dep, ep),
                             "target": {"state": state}})
        out(rows)
    elif a[:3] == ["mcp", "target", "enable"]:
        d = dep_of(s, a[3])
        named = [x for x in a[4:] if not x.startswith("-")]
        if ("--all-declared" in a) == bool(named):
            fail("Usage: hola mcp target enable <deploymentId> (<endpointId>… | --all-declared)")
        waiting = [ep for ep in d["declared"] if ep not in d["consented"]]
        if not named and not waiting:
            fail(f"Failed [NO_CONSENTABLE_ENDPOINTS]: {a[3]} has no declared MCP endpoint waiting for consent.")
        if any(ep not in d["declared"] for ep in named):
            fail(f"Failed [MCP_ENDPOINT_UNKNOWN]: {a[3]} does not declare {named}")
        d["consented"] = sorted(set(d["consented"]) | set(named or waiting))
    elif a[:3] == ["mcp", "target", "disable"]:
        confirmed(a, f"withdraw every MCP endpoint on {a[3]}")
        dep_of(s, a[3])["consented"] = []
    elif a[:3] == ["mcp", "profile", "create"]:
        s["profiles"].setdefault(a[3], {})
    elif a[:3] == ["mcp", "profile", "grant"]:
        if a[3] not in s["profiles"]:
            fail(f"Failed [MCP_PROFILE_NOT_FOUND]: There is no connection profile {a[3]}.")
        dep, _, ep = a[4].partition("/")
        if dep not in s["deps"] or ep not in s["deps"][dep]["consented"]:
            fail(f"Failed [MCP_GRANT_TARGET_UNKNOWN]: {a[4]} is not a consented MCP endpoint, "
                 "so it has no target to grant.")
        grant = "*" if "--all-tools" in a else opt(a, "--tools").split(",")
        if s["profiles"][a[3]].get(a[4]) != grant:
            s["lag"][f"{a[3]}|{a[4]}"] = 10 ** 6 if BUG == "grant-unapplied" else 1
        s["profiles"][a[3]][a[4]] = grant
    elif a[:3] == ["mcp", "profile", "revoke"]:
        if a[3] not in s["profiles"]:
            fail(f"Failed [MCP_PROFILE_NOT_FOUND]: There is no connection profile {a[3]}.")
        if a[4] not in s["profiles"][a[3]]:
            fail(f"Failed [MCP_GRANT_NOT_FOUND]: {a[3]} holds no grant for {a[4]}.")
        if BUG != "grant-revoke-ignored":
            s["profiles"][a[3]].pop(a[4], None)
    elif a[:3] == ["mcp", "profile", "delete"]:
        confirmed(a, f"delete connection profile {a[3]}")
        if a[3] not in s["profiles"]:
            fail(f"Failed [MCP_PROFILE_NOT_FOUND]: There is no connection profile {a[3]}.")
        if BUG != "profile-delete-ignored":
            s["profiles"].pop(a[3], None)
    elif a[:3] == ["mcp", "token", "create"]:
        if opt(a, "--profile") not in s["profiles"]:
            fail(f"Failed [MCP_PROFILE_NOT_FOUND]: There is no connection profile {opt(a, '--profile')}.")
        s["n"] += 1
        value = f"hola_mcp_selftest_{s['n']:04d}_abcdefgh"
        s["tokens"][value] = {"id": f"id{s['n']}", "profile": opt(a, "--profile"), "revoked": False}
        open(opt(a, "--token-file"), "w").write(value)
        out({"id": f"id{s['n']}"})
    elif a[:3] == ["mcp", "token", "revoke"]:
        confirmed(a, f"revoke token {a[3]}")
        if not any(t["id"] == a[3] for t in s["tokens"].values()):
            fail(f"Failed [MCP_TOKEN_NOT_FOUND]: HTTP 404: no token {a[3]}")
        for t in s["tokens"].values():
            if t["id"] == a[3]:
                t["revoked"] = True
    elif a[:3] == ["mcp", "binding", "add"]:
        if opt(a, "--profile") not in s["profiles"]:
            fail(f"Failed [MCP_PROFILE_NOT_FOUND]: There is no connection profile {opt(a, '--profile')}.")
        s["bindings"] = [opt(a, "--profile")]
    elif a[:3] == ["mcp", "binding", "remove"]:
        confirmed(a, f"remove the binding of {a[3]}")
        s["bindings"] = []
    elif a[:2] == ["source", "add"]:
        sid, url = a[2], opt(a, "--url")
        if sid in RESERVED_SOURCES:
            fail("Failed [SOURCE_ID_RESERVED]")
        if not re.match(r"^[a-z0-9][a-z0-9-]*$", sid):
            fail("Failed [SOURCE_ID_INVALID]")
        if not url or not re.match(r"^https?://", url):
            fail("Failed [SOURCE_URL_INVALID]")
        if sid in s["sources"]:
            fail("Failed [SOURCE_ID_EXISTS]")
        allow = [p.strip() for p in (opt(a, "--allow-registry") or "").split(",") if p.strip()]
        s["sources"][sid] = {"url": url, "apps": None, "allow": allow}
    elif a[0] == "refresh":
        # The server re-reads every source; --source only picks the one reported (refresh.ts).
        if opt(a, "--source") is not None and opt(a, "--source") not in s["sources"]:
            fail(f"Unknown catalog source '{opt(a, '--source')}'. Known: {', '.join(s['sources'])}")
        for sid, src in s["sources"].items():
            if sid not in RESERVED_SOURCES:
                src["apps"] = json.loads(json.dumps(s["published"]))
    elif a[0] == "doctor":
        leak = next(iter(s["tokens"]), "") if BUG == "bundle-leaks" else ""
        open(opt(a, "--export"), "w").write(json.dumps({"doctor": "ok", "x": leak}))
    elif a[0] in ("upgrade", "rollback", "stop", "start", "restart", "uninstall") and len(a) > 1 and pending(s, a[1]):
        # The server runs one operation per deployment at a time (the rc.26 bench's upgrade.log).
        fail("Another operation is already running for this deployment; promote was not started.")
    elif a[0] == "upgrade":
        d = dep_of(s, a[1])
        app, ver = d["app"], opt(a, "--app-version")
        # The target is looked up in the source the deployment was installed from (#340).
        refused = locate(s, d["source"], app, ver)
        if refused:
            save(s)
            fail(refused)
        if app == "fixture-a" and ver == "1.1.0" and BUG != "widened-stays":
            d["consented"] = []
        if (app, d["version"]) in (("omnigraph", "0.1.1"), ("hindsight", "0.2.1")):
            d["declared"] = ENDPOINTS[app]
            d["direct"] = "closed" if BUG == "upgrade-closes-direct" else "open"
        d["version"] = ver
    elif a[0] == "rollback":
        dep_of(s, a[1])
        if BUG == "rollback-fails":
            fail()
    elif a[0] in ("stop", "start", "restart"):
        if BUG == f"{a[0]}-fails" or (BUG == "start-loses-tools" and a[0] == "start"):
            return save(s)
        dep_of(s, a[1])["state"] = "stopped" if a[0] == "stop" else "running"
        job(s, a[1], a[0])
    elif a[0] == "uninstall":
        dep_of(s, a[1])
        confirmed(a, f"uninstall {a[1]}")
        if BUG == "uninstall-keeps":
            return save(s)
        s["deps"].pop(a[1])
    elif a[0] == "deployments":
        out({"items": [{"id": k, "url": f"https://{k}.apps.test", "status": d["state"]} for k, d in s["deps"].items()]})
    elif a[0] == "show":
        out({"id": a[1], "signature": {"digest": dep_of(s, a[1])["digest"]}})
    else:
        fail(f"fake cli: unknown {a}")
    save(s)


# The limits rendered into the gateway's config (the in-flight cap is the ingress's, not the gateway's).
GATEWAY_LIMITS = ("HOLA_MCP_RATE_LIMIT_PER_MINUTE", "HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS")


def limits(s):
    env = s["env"]
    return {"rateLimitPerMinute": int(env.get("HOLA_MCP_RATE_LIMIT_PER_MINUTE") or 600),
            "responseIdleTimeoutSeconds": int(env.get("HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS") or 120),
            "maxInFlightRequests": int(env.get("HOLA_MCP_MAX_IN_FLIGHT") or 64)}


# The VM's SSH user is not root (uid 1000, in the docker group): a write under these paths is refused
# unless the command runs through `sudo -n`, or through q_ssh_root's `$S` (S='sudo -n' off root).
PRIVILEGED = ("/etc/", "/var/lib/docker", "/usr/", "/root/")
WRITERS = {"mkdir", "tee", "cp", "install", "mv", "rm", "chmod", "chown", "ln", "touch", "truncate", "dd"}
SEPARATORS = {";", "&&", "||", "|", "&", "(", ")"}


def unprivileged_write(script, root=False, sudo_var=False):
    """The refusal a real non-root host gives this command line, or None."""
    lex = shlex.shlex(script.replace("\n", " ; "), posix=True, punctuation_chars=";&|()<>")
    lex.whitespace_split = True
    try:
        tokens = list(lex)
    except ValueError as e:
        return f"fake ssh: cannot parse {script[:120]!r}: {e}"
    command = []
    for tok in tokens + [";"]:
        if tok not in SEPARATORS:
            command.append(tok)
            continue
        words = command
        command = []
        while words and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
            if words[0] == "S=sudo -n":
                sudo_var = True
            elif words[0] == "S=":
                sudo_var = False
            words = words[1:]
        if not words:
            continue
        here = root
        if words[0] == "sudo" or (words[0] == "$S" and sudo_var):
            if BUG == "sudo-denied":
                return "sudo: a password is required"
            here = True
            words = [w for w in words[1:] if w != "-n"]
        elif words[0] == "$S":
            words = words[1:]
        if not words:
            continue
        if words[0] in ("sh", "bash") and "-c" in words:
            denied = unprivileged_write(words[words.index("-c") + 1], here, sudo_var)
            if denied:
                return denied
            continue
        if here:
            continue
        for i, w in enumerate(words):
            if w in (">", ">>") and i + 1 < len(words) and words[i + 1].startswith(PRIVILEGED):
                return f"bash: {words[i + 1]}: Permission denied"
        if words[0] in WRITERS or (words[0] == "sed" and "-i" in words):
            for w in words[1:]:
                if w.startswith(PRIVILEGED):
                    return f"{words[0]}: cannot write '{w}': Permission denied"
        if words[0] == "systemctl" and len(words) > 1 and words[1] not in ("status", "is-active", "show", "cat"):
            return "Failed to " + words[1] + ": Interactive authentication required."
    return None


def vm_dir():
    return STATE + ".vm"


def restore(s, cmd):
    """The hola-data restore: tokens and bindings come back from the archive, and the server then
    revokes and quarantines them (MCP off, reason restore). Traefik mounts hola-data and watches
    /data/runtime/traefik: a delete under a running Traefik ends the watch, so it keeps serving what
    it had and loads nothing new until it is restarted (the third real-host run)."""
    s["tokens"], s["bindings"] = s["backup"]["tokens"], s["backup"]["bindings"]
    if BUG != "restore-resurrects":
        for t in s["tokens"].values():
            t["revoked"] = True
        s["bindings"] = []
        s["switch"], s["reason"] = "off", "restore"
    whole = "scripts/down.sh" in cmd and "scripts/up.sh" in cmd
    cycled = re.search(r"docker stop [^;&|]*\btraefik\b", cmd) and re.search(r"docker start [^;&|]*\btraefik\b", cmd)
    s["traefik_stale"] = not (whole or cycled) or BUG == "restore-traefik-stale"


def caller_probe(s, cmd):
    """Run the harness's own caller script with a stub wget answering as the gateway's front rule
    does: networkAuthorization closes the connection (a reset). The variants answer otherwise."""
    words = shlex.split(cmd)
    i = words.index("-c")
    mode = {"caller-served": "200", "caller-401": "401", "caller-timeout": "timeout", "caller-403": "403",
            "caller-refused": "refused", "caller-reaches-upstream": "reset-after-upstream"}.get(BUG, "reset")
    if mode in ("200", "reset-after-upstream"):
        dep = dep_in(cmd, s)
        s["calls"][dep] = s["calls"].get(dep, 0) + 1
    stub = os.path.join(vm_dir(), "wget-stub")
    os.makedirs(stub, exist_ok=True)
    open(os.path.join(stub, "wget"), "w").write(WGET_STUB)
    os.chmod(os.path.join(stub, "wget"), 0o755)
    env = dict(os.environ, PATH=stub + ":" + os.environ["PATH"], QS_WGET=mode)
    r = subprocess.run(["sh", "-c", words[i + 1], *words[i + 2:]], stdin=sys.stdin, capture_output=True, text=True, env=env)
    sys.stdout.write(r.stdout)


def app_net(dep):
    """An app's own network and the third and fourth octets of its subnet (10.x.y.0/24)."""
    h = hashlib.sha1(dep.encode()).digest()
    return f"hola-{dep}_default", f"{h[0]}.{h[1]}"


def networks(s, who):
    """The model's network attachments (network -> address) of a container: an app's container (by
    id) sits on its own network; the gateway on the platform's MCP network and on every app's; the
    token adapter on the MCP network; the control plane on that and the shared `hola` network."""
    if who == "hola-server":
        return {"hola": "172.18.0.2", "hola-mcp": "172.19.0.4"}
    if who == "hola-mcp-auth":
        return {"hola-mcp": "172.19.0.3"}
    if who == "hola-mcp-gateway":
        nets = {"hola-mcp": "172.19.0.2"}
        for dep in s["deps"]:
            net, sub = app_net(dep)
            nets[net] = f"10.{sub}.9"
        return nets
    for dep in s["deps"]:
        if who == cid(dep) and runs(s, dep):
            net, sub = app_net(dep)
            return {net: f"10.{sub}.7"}
    return {}


def inspected(cmd):
    m = re.search(r"docker inspect (?:--format '[^']*' )?(\S+)(?: --format|$)", cmd)
    return m.group(1) if m else ""


def reach_probe(s, cmd):
    """The core harness's isolation probe (ISO_SCRIPT) in an app's network namespace: every target
    is blocked, as the front rule and the per-app networks make it, unless a variant opens one."""
    dep = dep_in(cmd, s)
    targets = cmd.rsplit("' sh ", 1)[1].split()
    owner = {}
    for who in ("hola-server", "hola-mcp-auth", "hola-mcp-gateway") + tuple(cid(d) for d in s["deps"]):
        for net, ip in networks(s, who).items():
            owner[ip] = (who, net)
    a_net = app_net(dep)[0] if dep else ""
    b = next((d for d in s["deps"] if "fixture-b" in d), None)

    def opened(t):
        host, port = t.rsplit(":", 1)
        who, net = owner.get(host, (host, None))
        return ((BUG == "reach-open" and t == "hola-mcp-auth:9001")
                or (BUG == "adapter-ip-open" and who == "hola-mcp-auth" and net is not None)
                or (BUG == "server-ip-open" and who == "hola-server" and net is not None)
                or (BUG == "gw-admin-second-net" and who == "hola-mcp-gateway" and net not in (None, a_net) and port == "15000")
                or (BUG == "fixture-b-name-open" and b is not None and t == f"{b}:8080"))
    print("CONTROL=ok")
    for t in targets:
        print(("REACH " if opened(t) else "BLOCKED ") + t)


WGET_STUB = r"""#!/bin/sh
case "$QS_WGET" in
  200) printf '  HTTP/1.1 200 OK\n  content-type: application/json\n' >&2; exit 0 ;;
  401|403) printf '  HTTP/1.1 %s Denied\nwget: server returned error: HTTP/1.1 %s Denied\n' "$QS_WGET" "$QS_WGET" >&2; exit 1 ;;
  timeout) echo 'wget: download timed out' >&2; exit 1 ;;
  refused) echo 'wget: can'"'"'t connect to remote host (172.30.0.9): Connection refused' >&2; exit 1 ;;
  *) echo 'wget: error getting response: Connection reset by peer' >&2; exit 1 ;;
esac
"""

DOCKER_STUB = r"""#!/bin/sh
case "$1" in
  logs) cat "$QS_MODEL/logs/$2.log" ;;
  exec) cat "$QS_MODEL/rendered" ;;
  run) for a; do case "$a" in *:/out) o=${a%:/out} ;; esac; done; tar czf "$o/backup.tgz" -C "$QS_MODEL/data" . ;;
  *) echo "stub docker: $*" >&2; exit 1 ;;
esac
"""


def sweep(s, cmd):
    """Run the harness's own sweep script over a model of the VM: container logs, the rendered
    gateway config and hola-data. Hola keeps fixture-b's FIXTURE_TOKEN where it keeps every app's
    configuration (release manifest, runtime .env, the draft); nothing else holds a secret unless a
    variant puts one there."""
    vm = vm_dir()
    model = os.path.join(vm, "model")
    subprocess.run(["rm", "-rf", model, os.path.join(vm, "sweep")], check=True)
    deps = {d["app"]: k for k, d in s["deps"].items()}
    b, a = deps["fixture-b"], deps["fixture-a"]
    app_token = s["deps"][b]["sets"]["FIXTURE_TOKEN"]
    bearer = next(iter(s["tokens"]))
    files = {
        "logs/hola-server.log": "server: listening\n" + (app_token + "\n" if BUG == "app-token-logged" else ""),
        "logs/hola-mcp-gateway.log": "gateway: generation applied\n",
        "logs/hola-mcp-auth.log": "adapter: decision allow token=id1\n",
        "logs/traefik.log": "traefik: started\n" + (bearer + "\n" if BUG == "log-leaks" else ""),
        "rendered": "" if BUG == "empty-surface" else "routes: []\n",
        f"data/deployments/{b}/releases/r1/manifest.json":
            json.dumps({"appEnv": [{"key": "FIXTURE_TOKEN", "value": app_token}],
                        "note": bearer if BUG == "bearer-in-store" else ""}),
        f"data/deployments/{b}/releases/r1/metadata.json": json.dumps({"id": "r1"}),
        f"data/deployments/{b}/runtime/.env": f"FIXTURE_TOKEN={app_token}\n",
        f"data/deployments/{b}/metadata.json": json.dumps({"id": b}),
        f"data/deployments/{a}/runtime/.env": f"FIXTURE_TOKEN={app_token}\n" if BUG == "app-token-in-foreign-store" else "",
        "data/drafts/d1/draft.json": json.dumps({"appEnv": [{"key": "FIXTURE_TOKEN", "value": app_token}]}),
        "data/drafts/d1/finalized/manifest.json": json.dumps({"appEnv": [{"key": "FIXTURE_TOKEN", "value": app_token}]}),
        "data/logs/hola.log": "info: deployed\n" + (app_token + "\n" if BUG == "app-token-in-backup-log" else ""),
        "data/runtime/mcp/gateway/hola.yaml": "routes: []\n",
        "data/runtime/traefik/core.yml": "http: {}\n",
    }
    for rel, text in files.items():
        path = os.path.join(model, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "w").write(text)
    stub = os.path.join(vm, "docker-stub")
    os.makedirs(stub, exist_ok=True)
    open(os.path.join(stub, "docker"), "w").write(DOCKER_STUB)
    os.chmod(os.path.join(stub, "docker"), 0o755)
    env = dict(os.environ, PATH=stub + ":" + os.environ["PATH"], QS_MODEL=model)
    r = subprocess.run(["bash", "-c", cmd.replace("/tmp/mcpq", vm)], capture_output=True, text=True, env=env)
    if r.returncode:
        fail(f"fake ssh: the sweep failed: {r.stderr[-400:]}")
    sys.stdout.write(r.stdout)


PLATFORM = {"hola-server": "server", "hola-web": "web", "traefik": "traefik", "authentik-server": "authentik",
            "authentik-worker": "authentikWorker", "hola-mcp-gateway": "agentgateway", "hola-mcp-auth": "server"}


def cid(dep):
    """The id of an app's container."""
    return "c" + hashlib.sha1(dep.encode()).hexdigest()[:12]


def runs(s, dep):
    """Whether the app's container is running: what `docker ps -q` lists."""
    return dep in s["deps"] and s["deps"][dep]["state"] == "running" and dep not in s["down"]


def dep_in(cmd, s):
    for dep in sorted(s["deps"], key=len, reverse=True):
        if f"name=hola-{dep} " in cmd or re.search(rf"\b{cid(dep)}\b", cmd):
            return dep
    return None


def docker_ps(s, cmd):
    """The VM's shell evaluates `$(docker ps -q --filter name=hola-<dep> | head -1)`: the running
    container's id, or nothing once it is stopped."""
    def one(m):
        dep = m.group(1)
        return cid(dep) if runs(s, dep) else ""
    return re.sub(r"\$\(docker ps -q --filter name=hola-([A-Za-z0-9-]+) \| head -1\)", one, cmd)


def started(s, key):
    """A container starts: a new start time; an app's target is pending for a few reads while the
    gateway reconnects to it (the rc.23 bench: 36-46 s)."""
    s["starts"][key] = s["starts"].get(key, 0) + 1
    if key in s["deps"]:
        s["warming"][key] = 10 ** 6 if BUG == "target-never-active" else 2


def job(s, dep, kind, status="completed", error=None, reads=0, then=None, comes_up=False):
    """A lifecycle job. A pending one (queued or running) settles to `then` ({status, error}) after
    `reads` reads of its deployment's jobs; one that comes_up starts the app's container as it
    completes, the way a recovery start does."""
    j = {"deploymentId": dep, "type": kind, "status": status, "error": error}
    if reads:
        j.update(reads=reads, then=then or {"status": "completed", "error": None}, comesUp=comes_up)
    s.setdefault("jobs", []).append(j)


def advance(s, dep):
    """One read of a deployment's jobs: each pending job is one read closer to settling."""
    for j in s.get("jobs", []):
        if j["deploymentId"] != dep or not j.get("reads"):
            continue
        j["reads"] -= 1
        if j["reads"] == 0:
            j.update(j.pop("then"))
            if j.pop("comesUp") and j["status"] == "completed" and dep in s["down"]:
                s["down"].remove(dep)
                s.get("exit", {}).pop(dep, None)
                s["starts"][dep] = s["starts"].get(dep, 0) + 1
                if s["deps"][dep]["state"] == "error":
                    s["deps"][dep]["state"] = "running"


def pending(s, dep):
    return any(j["deploymentId"] == dep and j["status"] in ("queued", "running") for j in s.get("jobs", []))


def fixture(s, app):
    """The deployment of the first install of a fixture (not fixture-a's second install)."""
    return next((d for d in s["deps"] if s["deps"][d]["app"] == app and "fixture-a2" not in d), None)


# A case that starts while the fixtures' operations are still in progress: a running start job for
# each, settling after a few reads (operation-in-progress) or never (operation-stuck). Made once, at
# the first command of the case.
IN_PROGRESS = {"operation-in-progress": 3, "operation-stuck": 10 ** 6}


def in_progress(s):
    if BUG in PILOT_DOWN and not s.get("pilot_down_made"):
        s["pilot_down_made"] = True
        pilot_down(s, late=BUG == "pilot-late")
        save(s)
    if BUG not in IN_PROGRESS or s.get("in_progress_made"):
        return
    s["in_progress_made"] = True
    for app in ("fixture-a", "fixture-b"):
        dep = fixture(s, app)
        if dep:
            job(s, dep, "start", "running", reads=IN_PROGRESS[BUG])
    save(s)


def isolation_restarts(s):
    """scripts/up.sh with a changed HOLA_APP_NETWORK_ISOLATION: the server restarts every app onto
    its networks, one restart job each. app-exits-after-enforce is the rc.24 real-host failure: the
    restarts the legacy server began are interrupted by the switch, the enforce server re-runs and
    completes them, and fixture-a's container is later found exited (137) while its target still
    reads active."""
    mode = s["env"].get("HOLA_APP_NETWORK_ISOLATION", "")
    before, s["iso_up"] = s.get("iso_up", ""), mode
    if mode == before:
        return
    for dep in s["deps"]:
        if BUG == "app-exits-after-enforce" and mode == "enforce" and before == "legacy":
            job(s, dep, "restart", "failed", "interrupted by a server restart (connect ECONNREFUSED "
                "172.18.0.2:3001 via hola.apps.test)")
        job(s, dep, "restart")
    if BUG == "app-exits-after-enforce" and mode == "enforce" and before == "legacy":
        dep = next(d for d in s["deps"] if s["deps"][d]["app"] == "fixture-a" and "fixture-a2" not in d)
        if dep not in s["down"]:
            s["down"].append(dep)
        s.setdefault("exit", {})[dep] = 137
    if BUG in RECOVERY and mode == "enforce" and before == "legacy":
        recovery(s)
    if BUG in ("pilot-stays-down", "pilot-recovers-late") and mode == "enforce" and before == "legacy":
        pilot_down(s, late=BUG == "pilot-recovers-late")


# The rc.26 second real-host run: the switch back to enforce cuts short the restart the legacy server
# began for Omnigraph, the pilot app whose shutdown is slowest. Its server drained and exited 0, its
# one-shot init had exited 0, and the deployment reads error with the interrupted job failed and
# nothing queued after it: it stays down (pilot-stays-down, and pilot-down at the pilot checks). A
# product that queues the interrupted restart again brings it up a few reads later
# (pilot-recovers-late, pilot-late).
PILOT_DOWN = ("pilot-down", "pilot-late")


def pilot_down(s, late):
    dep = next((d for d, v in s["deps"].items() if v["app"] == "omnigraph" and v["name"] == "omnigraph"), None)
    if dep is None:
        return
    job(s, dep, "start", "failed", "Interrupted by server restart (connect ECONNREFUSED 172.18.0.2:3001 "
        "via omnigraph.apps.test)")
    s["deps"][dep]["state"] = "error"
    if dep not in s["down"]:
        s["down"].append(dep)
    s.setdefault("exit", {})[dep] = 0
    if late:
        job(s, dep, "start", "queued", reads=3, comes_up=True)


# The rc.26 real-host run: the switch to enforce interrupts fixture-b's start (its container killed,
# 137) and the server queues a recovery start for it, while fixture-a's recovery start is still
# running. recovery-queued: both settle after a few reads and fixture-b runs again;
# recovery-fails: fixture-b's recovery fails; recovery-never-settles: it stays queued.
RECOVERY = ("recovery-queued", "recovery-fails", "recovery-never-settles")


def recovery(s):
    a, b = fixture(s, "fixture-a"), fixture(s, "fixture-b")
    job(s, a, "start", "running", reads=3)
    job(s, b, "start", "failed", "Interrupted by server restart")
    if b not in s["down"]:
        s["down"].append(b)
    s.setdefault("exit", {})[b] = 137
    if BUG == "recovery-fails":
        then = {"status": "failed", "error": "The start finished, but none of the app's containers is running "
                "(upstream: Exited (1): connect ECONNREFUSED 172.18.0.7:8080 via fixture-b.apps.test)"}
        job(s, b, "start", "queued", reads=3, then=then)
    else:
        job(s, b, "start", "queued", reads=10 ** 6 if BUG == "recovery-never-settles" else 3, comes_up=True)


def ctr_states(s, cmd):
    """The harness's container snapshot: `docker inspect` of every container in each named Compose
    project, running or not, as `<label> /<name> <status> <exit code> <started at>`."""
    for dep, label in re.findall(r"label=com\.docker\.compose\.project=hola-(\S+)\); do docker inspect --format '(\S+) ", cmd):
        if dep not in s["deps"]:
            continue
        up = runs(s, dep)
        code = 0 if up else s.get("exit", {}).get(dep, 0)
        policy = " unless-stopped" if "RestartPolicy" in cmd else ""
        print(f"{label} /hola-{dep}-app-1 {'running' if up else 'exited'} {code} "
              f"2026-12-29T00:00:{s['starts'].get(dep, 0):02d}Z{policy}")
        # Omnigraph's one-shot init (restart: "no") exits 0 once it has prepared the cluster root. Only
        # the variants that model Omnigraph list it: the healthy model keeps one container per app,
        # which is what the selftest's all-running checks read.
        if s["deps"][dep]["app"] == "omnigraph" and BUG in PILOT_DOWN + ("pilot-stays-down", "pilot-recovers-late"):
            print(f"{label} /hola-{dep}-omnigraph-init-1 exited 0 2026-12-29T00:00:00Z{' no' if policy else ''}")


def server_log(s, cmd):
    """`docker logs hola-server | grep -F <deployment> | tail`: the server's log lines naming one
    deployment, with the addresses and host names a real log carries."""
    dep = re.search(r"grep -F -- '([A-Za-z0-9_-]+)'", cmd).group(1)
    if dep not in s["deps"]:
        return
    lines = [{"level": "info", "message": "Executing deployment action", "context": {"deploymentId": dep}},
             {"level": "info", "message": "Platform attachment", "context": {"deploymentId": dep,
              "address": "10.4.2.7", "url": f"https://{dep}.apps.test"}}]
    if s["deps"][dep]["state"] == "error":
        lines.append({"level": "warn", "message": "Reconciled an interrupted deployment at startup",
                      "context": {"deploymentId": dep, "previous": "installing", "status": "error"}})
    for line in lines:
        print(json.dumps(line))


def warm(s):
    """One read of the targets: a reconnecting target is one read closer to active."""
    for k in list(s["warming"]):
        s["warming"][k] = max(0, s["warming"][k] - 1)


def self_restart(s):
    """Hola's own recovery starts a stopped app again before the next read (the variants)."""
    for key in list(s["self_restart"]):
        s["self_restart"].remove(key)
        if key in s["down"]:
            s["down"].remove(key)
            started(s, key)


def ssh(cmd):
    s = load()
    in_progress(s)
    cmd = docker_ps(s, cmd)
    denied = unprivileged_write(cmd)
    if denied:
        fail(denied)
    m = re.search(r"sed -i '/\^([A-Z_]+)=/d' /opt/hola/\.env && printf '%s\\n' '[A-Z_]+=([^']*)'", cmd)
    if m:
        if BUG != "env-not-applied":
            s["env"][m.group(1)] = m.group(2)
            # A limit the gateway carries re-renders its config, applied as the next generation: a
            # status read later. Until then status still reads healthy at the generation before.
            if m.group(1) in GATEWAY_LIMITS:
                s["apply_after"] = 10 ** 6 if BUG == "limits-unapplied" else 1
        s["rate"] = 0
        s["rate_window"] = now()
    elif cmd in ("docker compose version --short", "docker exec hola-server docker compose version --short"):
        # The Compose inside hola-server, which Hola runs every `up` with, and the host's: the round
        # trip records both (#854). They differ here on purpose, so a case that records one in the
        # other's place fails. compose-version-unreadable is a host where neither can be asked.
        if BUG == "compose-version-unreadable":
            fail("docker: 'compose' is not a docker command.")
        out("5.8.1" if cmd.startswith("docker exec hola-server") else "5.7.1")
    elif cmd == "cat /opt/hola/.env":
        # The VM's .env: a secret the VM's installer generated, which only this file names.
        out("HOLA_DOMAIN=apps.test\nAUTHENTIK_SECRET_KEY=selftest-vm-generated-secret-key\nHOLA_AUTHENTIK_API_TOKEN=")
    elif m := re.fullmatch(r"\{ docker logs --timestamps --since (\d+) --until (\d+) ([a-z-]+) 2>&1 \|\| "
                           r"echo \"\[vm-qualify\] docker logs \3 exited \$\?\"; \} \| tail -n (\d+)", cmd):
        # A container's log over the window asked for, with the secrets a real one can carry.
        since, until, ctr, _ = m.groups()
        os.makedirs(vm_dir(), exist_ok=True)
        with open(os.path.join(vm_dir(), "log-windows"), "a") as f:
            f.write(f"{ctr} {since} {until}\n")
        if BUG == "evidence-no-worker" and ctr == "authentik-worker":
            out(f"Error response from daemon: No such container: {ctr}\n[vm-qualify] docker logs {ctr} exited 1")
        elif BUG == "evidence-ssh-fails":
            fail("ssh: connect to host: Connection timed out", 255)
        else:
            out(f"2026-12-29T00:00:00.000000000Z {ctr} window {since}-{until}\n"
                f"2026-12-29T00:00:01.000000000Z {ctr} Authorization: Bearer {os.environ.get('QS_API_KEY', '')}\n"
                f"2026-12-29T00:00:02.000000000Z {ctr} secret_key=selftest-vm-generated-secret-key")
    elif "grep -m1 '^COMPOSE_PROFILES='" in cmd:
        out("authentik")
    elif "AUTHENTIK_BOOTSTRAP_PASSWORD" in cmd:
        out("AUTHENTIK_BOOTSTRAP_PASSWORD=selftest-akadmin-password")
    elif "find /data -mindepth 1 -delete" in cmd:
        restore(s, cmd)
        s["api_cold"] = 1
    elif "tar czf /b/hola-data.tgz" in cmd:
        s["backup"] = {"tokens": json.loads(json.dumps(s["tokens"])), "bindings": list(s["bindings"])}
        s["api_cold"] = 1   # hola-server was stopped and started around the archive
    elif "scripts/up.sh" in cmd:
        if BUG == "up-fails":
            fail()
        # The stack is recreated: the first read of the API comes before the server answers.
        s["api_cold"] = 1
        isolation_restarts(s)
    elif re.fullmatch(r"docker ps -q --filter name=hola-[A-Za-z0-9-]+ \| head -1", cmd):
        dep = re.search(r"name=hola-([A-Za-z0-9-]+) ", cmd).group(1)
        out(cid(dep) if runs(s, dep) else "")
    elif "docker ps -aq --filter label=com.docker.compose.project=" in cmd:
        ctr_states(s, cmd)
    elif "{{.State.Running}} {{.State.StartedAt}}" in cmd:
        what = cmd.rsplit(" ", 1)[1]
        key = {"hola-mcp-gateway": "gateway", "hola-mcp-auth": "adapter"}.get(what) or dep_in(what, s)
        if key is None:
            fail(f"Error: No such object: {what}")
        self_restart(s)
        out(f"{'false' if key in s['down'] else 'true'} 2026-12-29T00:00:{s['starts'].get(key, 0):02d}Z")
    elif "docker image inspect --format '{{json .RepoDigests}}'" in cmd:
        ctr = re.search(r"'\{\{\.Image\}\}' ([a-z-]+)\)", cmd).group(1)
        ref = FREEZE["platformImages"][PLATFORM[ctr]]
        digest = ref.split("@")[1]
        wrong = (BUG == "wrong-server-image" and ctr == "hola-server") or (BUG == "wrong-gateway-image" and ctr == "hola-mcp-gateway")
        out(json.dumps(["x@sha256:" + "0" * 64 if wrong else "x@" + digest]))
    elif "docker inspect --format '{{.State.Running}}" in cmd:
        down = BUG == "container-unhealthy" or s["env"].get("HOLA_MCP_ENABLED") != "true"
        out("false none" if down else "true healthy")
    elif "__control/stats" in cmd:
        if BUG == "stats-unreadable":
            fail()
        dep = dep_in(cmd, s)
        headers = [{"authorization": "present" if BUG == "credential-forwarded" and "fixture-a" in dep else "absent",
                    "names": ["host"]}]
        out({"requests": 1, "toolCalls": {"search": s["calls"].get(dep, 0)},
             "unauthorized": 0, "seenHeaders": headers if "fixture-a" in dep else []})
    elif "__control/" in cmd:
        dep = dep_in(cmd, s)
        if "/__control/reset" in cmd:
            s["calls"][dep] = 0
            s["modes"].pop(dep, None)
        else:
            s["modes"][dep] = json.loads(re.search(r"'(\{.*\})'", cmd.split("process.argv[1]")[1]).group(1))
    elif "--validate-only" in cmd:
        if BUG == "validator-accepts":
            fail()
    elif "docker inspect --format '{{.Config.Image}}' hola-mcp-gateway" in cmd:
        out("cr.agentgateway.dev/agentgateway:v1.8.1")
    elif "com.docker.compose.config-hash" in cmd:
        out("hash-changed" if BUG == "render-changes" and s["switch"] == "off" else "hash-1")
    elif re.search(r"docker (stop|start|restart) ", cmd):
        m = re.search(r"docker (stop|start|restart) (\S+) >/dev/null", cmd)
        if not m:
            fail(f'"docker {re.search(r"docker (stop|start|restart)", cmd).group(1)}" requires at least 1 argument.')
        verb, what = m.groups()
        key = {"hola-mcp-gateway": "gateway", "hola-mcp-auth": "adapter", "authentik-server": "authentik",
               "hola-server": "server", "traefik": "traefik"}.get(what) or dep_in(what, s)
        if key is None:
            fail(f"Error response from daemon: No such container: {what}")
        if key == "traefik" and verb in ("start", "restart"):
            s["traefik_stale"] = False   # a fresh Traefik watches the directory again
        if key == "server":
            s["api_cold"] = 1
        if verb == "stop" and key not in s["down"]:
            s["down"].append(key)
            # Hola starts a stopped app again by itself: once, or after every stop.
            if key in s["deps"] and (BUG == "upstream-restarts-always" or
                                     (BUG == "upstream-self-restart" and not s.get("self_restarted"))):
                s["self_restart"].append(key)
                s["self_restarted"] = True
        elif verb == "start" and BUG != "no-recovery":
            s.get("exit", {}).pop(key, None)
            if key in s["down"]:
                started(s, key)
            s["down"] = [d for d in s["down"] if d != key]
        elif verb == "restart" and BUG == "restart-loses-withdrawal":
            s["profiles"].setdefault("rf", {})[next(f"{d}/default" for d in s["deps"] if "fixture-a" in d)] = ["search"]
    elif "--network container:" in cmd and "CONTROL=ok" in cmd:
        reach_probe(s, cmd)
    elif "hola-mcp-gateway" in cmd and "index .NetworkSettings.Networks" in cmd:
        dep = dep_in(cmd, s)
        out(networks(s, "hola-mcp-gateway").get(app_net(dep)[0], "") if dep and runs(s, dep) else "")
    elif "}}={{" in cmd:   # q_ip_targets: a container's network=address pairs
        out("".join(f"{n}={ip} " for n, ip in networks(s, inspected(cmd)).items()))
    elif "{{$k}} {{end}}" in cmd:   # q_ip_targets: the probed container's network names
        out("".join(f"{n} " for n in networks(s, inspected(cmd))))
    elif "IPAddress" in cmd:
        out("".join(f"{ip} " for ip in networks(s, inspected(cmd)).values()))
    elif "--network container:" in cmd and "read -r K" in cmd:
        caller_probe(s, cmd)
    elif re.search(r"cat > /tmp/mcpq/(values|app-values)$", cmd):
        os.makedirs(vm_dir(), exist_ok=True)
        open(os.path.join(vm_dir(), cmd.rsplit("/", 1)[1]), "w").write(sys.stdin.read())
    elif "grep -rlFf values sweep" in cmd:
        sweep(s, cmd)
    elif "docker stats" in cmd:
        out("20MiB / 2GiB\n12MiB / 2GiB")
    elif "docker logs --since" in cmd:
        out("")
    elif re.match(r"docker logs --tail \d+ hola-server 2>&1 \| grep -F -- ", cmd):
        server_log(s, cmd)
    elif "/etc/docker/certs.d/" in cmd:
        sys.stdin.read()
        s["daemon_trusts"].append(re.search(r"/etc/docker/certs\.d/([^/ ]+)/ca\.crt", cmd).group(1))
    elif "docker push" in cmd:
        registry = re.search(r"docker push -q ([^/ ]+)/", cmd).group(1)
        if registry not in s["daemon_trusts"]:
            fail(f"Get \"https://{registry}/v2/\": tls: failed to verify certificate: "
                 "x509: certificate signed by unknown authority")
    elif cmd == "cat > /tmp/mcpq/catalog/catalog.json":
        index = json.loads(sys.stdin.read())
        s["published"] = {a["id"]: {v["version"]: v["refs"]["oci"] for v in a["versions"]} for a in index["apps"]}
    elif " oras push " in cmd:
        ref = re.search(r" oras push [^/ ]+/(\S+) ", cmd).group(1)
        s["pushed"].append(ref)
        s["manifests"][ref] = s["staged"].get(ref, {})
    elif re.search(r"cat > /tmp/mcpq/bundles/\S+-\d+\.\d+\.\d+/manifest\.json$", cmd):
        app, ver = re.search(r"/tmp/mcpq/bundles/(\S+)-(\d+\.\d+\.\d+)/manifest\.json$", cmd).groups()
        s["staged"][f"{app}:{ver}"] = json.loads(sys.stdin.read())
    elif cmd.startswith("cat > ") or " cat > " in cmd or "&& cat >" in cmd:
        sys.stdin.read()
    elif any(k in cmd for k in ("rm -rf /tmp/mcpq", "docker build", "docker run -d", "docker tag", "docker rm -f",
                                "docker inspect mcpq-catalog", "docker exec hola-server")):
        pass
    else:
        fail(f"fake ssh: unknown command: {cmd[:200]}")
    save(s)


def ak(args):
    s = load()
    method, path = args[0], args[1]
    if "access_tokens" in path:
        live = [{"provider": {"client_id": "hola-mcp-client"}}] if BUG == "tokens-remain" else []
        print("200 " + json.dumps({"results": live}))
    elif method == "GET":
        print("200 " + json.dumps({"results": [{"uuid": "0f0f0f0f-0000-4000-8000-000000000001", "pk": 4}]}))
    save(s)


def curl(args):
    s = load()
    in_progress(s)
    url = next(a for a in reversed(args) if a.startswith("https://"))
    if s.get("traefik_stale"):
        sys.stdout.write("404")
        return
    if "/api/jobs?" in url:
        # GET /api/jobs?deploymentId=&limit=: newest first, with the dashboard key only.
        if f"Authorization: Bearer {os.environ['QS_API_KEY']}" not in args:
            out({"error": {"code": "UNAUTHORIZED"}})
            return
        q = dict(p.split("=", 1) for p in url.split("?", 1)[1].split("&"))
        advance(s, q.get("deploymentId"))
        save(s)
        items = [dict(j, id=f"j{i}", startedAt=f"2026-12-29T00:01:{i:02d}Z", finishedAt=f"2026-12-29T00:01:{i:02d}Z")
                 for i, j in enumerate(s.get("jobs", [])) if j["deploymentId"] == q.get("deploymentId")]
        items = [{k: v for k, v in j.items() if v is not None and k not in ("reads", "then", "comesUp")}
                 for j in reversed(items)][:int(q.get("limit", 20))]
        out({"items": items, "page": 1, "limit": int(q.get("limit", 20)), "total": len(items)})
        return
    if "oauth-protected-resource" in url:
        if s["prm_stale"] > 0 or BUG == "prm-stays-stale":
            s["prm_stale"] = max(0, s["prm_stale"] - 1)
            save(s)
            out("404 page not found")
            return
        resource = "https://mcp.apps.test/mcp" if BUG != "prm-wrong" else "http://mcp.apps.test/mcp"
        out({"resource": resource, "authorization_servers": ["https://auth.apps.test/application/o/hola-mcp/"]})
        return
    if "/mcp" in url and "-X" in args:
        dep = url.split("//")[1].split(".")[0]
        d = s["deps"][dep]
        header_file = next((a[1:] for a in args if a.startswith("@")), None)
        key = open(header_file).read().split()[-1]
        good = key in d["sets"].values()
        if d["direct"] == "open" or BUG == "fresh-direct-open":
            sys.stdout.write("200" if good else "401")
        else:
            sys.stdout.write("404")
        return
    sys.stdout.write("200")


def http(args):
    """at_http_code: an app's URL through Traefik."""
    s = load()
    if BUG == "app-unreachable":
        out("000")
    elif s.get("traefik_stale"):
        out("404")
    else:
        out("200")


def oauth():
    def jwt(typ):
        body = {"typ": typ, "exp": int(now()) + 600,
                "iss": "https://auth.apps.test/", "aud": "hola-mcp-client", "n": time.time()}
        return "jwt." + base64.urlsafe_b64encode(json.dumps(body).encode()).decode().rstrip("=") + ".sig"
    if BUG == "signin-fails":
        fail("mcp-oauth: denied")
    open(os.environ["MCP_ACCESS_FILE"], "w").write(jwt("access"))
    open(os.environ["MCP_ID_FILE"], "w").write(jwt("id"))
    out({"iss": "https://auth.apps.test/", "aud": "hola-mcp-client"})


if __name__ == "__main__":
    cmd, rest = sys.argv[1], sys.argv[2:]
    if cmd == "ssh":
        ssh(" ".join(rest))
    elif cmd == "oauth":
        oauth()
    else:
        {"cli": cli, "client": client, "install": install, "ak": ak, "curl": curl, "http": http}[cmd](rest)
