#!/usr/bin/env python3
"""A fake Hola host for bin/lib/mcp-qualify.selftest.sh: the CLI, the VM shell, the MCP route and
Authentik's API, as far as the `mcp` phase's cases use them. State is one JSON file in $QS_STATE.
$QS_BUG makes one behaviour wrong, so the selftest can prove the case that asserts it fails.

TEST-HARNESS ONLY. Usage: fake-host.py <cli|ssh|client|install|ak|curl|oauth> args...
"""
import base64
import json
import os
import re
import shlex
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


def rpc(s, key, params, headers, host, version, method, url_key):
    """(status, body-dict or None, www-authenticate)"""
    if host and BUG != "foreign-host-routed":
        return 404, None, None
    if headers.get("origin") and BUG != "origin-accepted":
        return 403, None, None
    forged = "x-hola-profile" in headers
    if forged and BUG == "forged-headers-trusted":
        key = next(iter(s["tokens"]), None)
    who = principal(s, key)
    if "gateway" in s["down"] or "adapter" in s["down"] and BUG != "adapter-down-serves":
        return 502, None, None
    if not who:
        return (200, {"result": {"tools": []}}, None) if BUG == "no-auth-open" else (401, None, "Bearer realm=\"mcp\"")
    if not effective(s):
        return 503, None, None
    if s["env"].get("HOLA_MCP_PRIVATE_SOURCES") and BUG != "sources-ignored":
        return 403, None, None
    s["rate"] += 1
    limit = s["applied_env"].get("HOLA_MCP_RATE_LIMIT_PER_MINUTE")
    if limit and s["rate"] > int(limit) and BUG != "no-rate-limit":
        return 429, None, None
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
    if mode == "huge" and BUG == "huge-wedges":
        s["down"].append(target)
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
         "ok": bool(body and "result" in body), "error": None, "body": text})


def install(args):
    s = load()
    ref, name = args[0], opt(args, "--name", args[0].split("@")[0])
    app, _, ver = ref.partition("@")
    s["n"] += 1
    dep = f"{name}-{s['n']}" if name != "fixture-a2" or BUG != "same-deployment" else next(iter(s["deps"]))
    sets = dict(a.split("=", 1) for i, a in enumerate(args) if i and args[i - 1] == "--set")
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
    s["deps"][dep] = {"app": app, "version": ver, "declared": consentable if not pre_pilot else [],
                      "consented": [], "state": "running", "digest": bank["digest"], "sets": sets,
                      "direct": "open" if pre_pilot else "closed"}
    save(s)
    print(dep)
    print(f"https://{name}.apps.test")


def cli(args):
    s = load()
    a = [x for x in args if x != "--json"]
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
        s["switch"] = "off"
    elif a[:3] == ["mcp", "target", "list"]:
        rows = []
        for dep, d in s["deps"].items():
            for ep in d["declared"]:
                on = ep in d["consented"] and (d["state"] == "running")
                rows.append({"deploymentId": dep, "endpointId": ep, "targetId": tid(dep, ep),
                             "target": {"state": "active" if on else "pending-consent"}})
        out(rows)
    elif a[:3] == ["mcp", "target", "enable"]:
        d = s["deps"][a[3]]
        d["consented"] = list(d["declared"])
    elif a[:3] == ["mcp", "target", "disable"]:
        s["deps"][a[3]]["consented"] = []
    elif a[:3] == ["mcp", "profile", "create"]:
        s["profiles"].setdefault(a[3], {})
    elif a[:3] == ["mcp", "profile", "grant"]:
        grant = "*" if "--all-tools" in a else opt(a, "--tools").split(",")
        if s["profiles"][a[3]].get(a[4]) != grant:
            s["lag"][f"{a[3]}|{a[4]}"] = 10 ** 6 if BUG == "grant-unapplied" else 1
        s["profiles"][a[3]][a[4]] = grant
    elif a[:3] == ["mcp", "profile", "revoke"]:
        if BUG != "grant-revoke-ignored":
            s["profiles"][a[3]].pop(a[4], None)
    elif a[:3] == ["mcp", "profile", "delete"]:
        if BUG != "profile-delete-ignored":
            s["profiles"].pop(a[3], None)
    elif a[:3] == ["mcp", "token", "create"]:
        s["n"] += 1
        value = f"hola_mcp_selftest_{s['n']:04d}_abcdefgh"
        s["tokens"][value] = {"id": f"id{s['n']}", "profile": opt(a, "--profile"), "revoked": False}
        open(opt(a, "--token-file"), "w").write(value)
        out({"id": f"id{s['n']}"})
    elif a[:3] == ["mcp", "token", "revoke"]:
        for t in s["tokens"].values():
            if t["id"] == a[3]:
                t["revoked"] = True
    elif a[:3] == ["mcp", "binding", "add"]:
        s["bindings"] = [opt(a, "--profile")]
    elif a[:3] == ["mcp", "binding", "remove"]:
        s["bindings"] = []
    elif a[0] in ("refresh", "source"):
        pass
    elif a[0] == "doctor":
        leak = next(iter(s["tokens"]), "") if BUG == "bundle-leaks" else ""
        open(opt(a, "--export"), "w").write(json.dumps({"doctor": "ok", "x": leak}))
    elif a[0] == "upgrade":
        d = s["deps"][a[1]]
        app, ver = d["app"], opt(a, "--app-version")
        if app == "fixture-a" and ver == "1.1.0" and BUG != "widened-stays":
            d["consented"] = []
        if (app, d["version"]) in (("omnigraph", "0.1.1"), ("hindsight", "0.2.1")):
            d["declared"] = ENDPOINTS[app]
            d["direct"] = "closed" if BUG == "upgrade-closes-direct" else "open"
        d["version"] = ver
    elif a[0] == "rollback":
        if BUG == "rollback-fails":
            fail()
    elif a[0] in ("stop", "start", "restart"):
        if BUG == f"{a[0]}-fails" or (BUG == "start-loses-tools" and a[0] == "start"):
            return save(s)
        s["deps"][a[1]]["state"] = "stopped" if a[0] == "stop" else "running"
    elif a[0] == "uninstall":
        if BUG == "uninstall-keeps":
            return save(s)
        s["deps"].pop(a[1], None)
    elif a[0] == "deployments":
        out({"items": [{"id": k, "url": f"https://{k}.apps.test", "status": d["state"]} for k, d in s["deps"].items()]})
    elif a[0] == "show":
        out({"id": a[1], "signature": {"digest": s["deps"][a[1]]["digest"]}})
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


PLATFORM = {"hola-server": "server", "hola-web": "web", "traefik": "traefik", "authentik-server": "authentik",
            "authentik-worker": "authentikWorker", "hola-mcp-gateway": "agentgateway", "hola-mcp-auth": "server"}


def dep_in(cmd, s):
    for dep in sorted(s["deps"], key=len, reverse=True):
        if f"name=hola-{dep} " in cmd:
            return dep
    return None


def ssh(cmd):
    s = load()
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
    elif "grep -m1 '^COMPOSE_PROFILES='" in cmd:
        out("authentik")
    elif "AUTHENTIK_BOOTSTRAP_PASSWORD" in cmd:
        out("AUTHENTIK_BOOTSTRAP_PASSWORD=selftest-akadmin-password")
    elif "scripts/up.sh" in cmd:
        if BUG == "up-fails":
            fail()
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
    elif "docker stop hola-server hola-mcp-gateway hola-mcp-auth" in cmd:
        if "tar czf" in cmd:
            s["backup"] = {"tokens": json.loads(json.dumps(s["tokens"])), "bindings": list(s["bindings"])}
        else:
            s["tokens"], s["bindings"] = s["backup"]["tokens"], s["backup"]["bindings"]
            if BUG != "restore-resurrects":
                for t in s["tokens"].values():
                    t["revoked"] = True
                s["bindings"] = []
                s["switch"], s["reason"] = "off", "restore"
    elif re.search(r"docker (stop|start|restart) ", cmd):
        verb, what = re.search(r"docker (stop|start|restart) (.+?) >/dev/null", cmd).groups()
        key = {"hola-mcp-gateway": "gateway", "hola-mcp-auth": "adapter", "authentik-server": "authentik",
               "hola-server": "server"}.get(what) or dep_in(what, s)
        if verb == "stop" and key not in s["down"]:
            s["down"].append(key)
        elif verb == "start" and BUG != "no-recovery":
            s["down"] = [d for d in s["down"] if d != key]
        elif verb == "restart" and BUG == "restart-loses-withdrawal":
            s["profiles"].setdefault("rf", {})[next(f"{d}/default" for d in s["deps"] if "fixture-a" in d)] = ["search"]
    elif "hola-mcp-gateway" in cmd and "index .NetworkSettings.Networks" in cmd:
        out("172.30.0.9")
    elif "IPAddress" in cmd:
        out("172.30.0.7 ")
    elif "--network container:" in cmd and "read -r K" in cmd:
        sys.stdin.read()
        out("CODE 200" if BUG == "caller-served" else "CODE 403")
    elif "cat > /tmp/mcpq/values" in cmd:
        sys.stdin.read()
    elif "grep -rlFf values sweep" in cmd:
        out("sweep/traefik.log" if BUG == "log-leaks" else ("MISSING-SURFACE" if BUG == "empty-surface" else ""))
    elif "docker stats" in cmd:
        out("20MiB / 2GiB\n12MiB / 2GiB")
    elif "docker logs --since" in cmd:
        out("")
    elif "/etc/docker/certs.d/" in cmd:
        sys.stdin.read()
        s["daemon_trusts"].append(re.search(r"/etc/docker/certs\.d/([^/ ]+)/ca\.crt", cmd).group(1))
    elif "docker push" in cmd:
        registry = re.search(r"docker push -q ([^/ ]+)/", cmd).group(1)
        if registry not in s["daemon_trusts"]:
            fail(f"Get \"https://{registry}/v2/\": tls: failed to verify certificate: "
                 "x509: certificate signed by unknown authority")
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
    url = next(a for a in reversed(args) if a.startswith("https://"))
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
        {"cli": cli, "client": client, "install": install, "ak": ak, "curl": curl}[cmd](rest)
