let t = require("t");
let fs = require("fs");
let stub = require("stub");
let fixture = require("fixture");
let config = require("config.warp_autopilot");
let service = require("service.warp_autopilot");
let generator = require("singbox.generator");
let q = require("sbconfig");
let validation = require("validation");
let common = require("core.common");
let uloop = require("uloop");
let api = require("singbox.clash_api");

const ORIGINAL = { address: "engage.cloudflareclient.com", port: 2408, instance: "core-1" };
const CANDIDATE = { address: "188.114.97.5", port: 4500 };

function tunnel(extra) {
    return { ".name": "warp", section: "vpn", kind: "warp", name: "WARP", warp_autopilot: "1",
        warp_profile_id: "profile", warp_profile_auth_token: "token", warp_profile_private_key: "private-key", ...(extra ?? {}) };
}
function setup(extra) {
    config.paths.directory = stub.tmpdir() + "/autopilot";
    require("service.cancel").paths.generation = config.paths.directory + "/generation";
    let data = { settings: fixture.settings(), section: [ { ".name": "vpn", enabled: "1", action: "connection" } ], tunnel: [ tunnel(extra) ] };
    fixture.seed(data);
    return data;
}
function built() { return generator.build({ service_address: "192.168.1.1" }); }
function good(extra) { return { ok: true, colo: "HEL", country: "FI", latency: 85, ...(extra ?? {}) }; }

t.test("Autopilot needs no extra listener and retains the tunnel's detours", () => {
    let data = setup({ detour_section: "hop" });
    push(data.section, { ".name": "hop", enabled: "1", action: "connection" });
    data.connection_link = fixture.links("hop", [ "socks5://proxy.example:1080#Node" ]);
    data.settings.warp_profiles_via_proxy = "1";
    data.settings.warp_profiles_via_proxy_section = "hop";
    fixture.seed(data);
    let core = built(), endpoint = q.endpoint(core, "vpn/WARP");
    t.eq([ endpoint.detour, endpoint.profile.detour ], [ "hop", "hop" ]);
    t.eq(length(filter(core.inbounds, (entry) => entry.listen_port == 4537 || entry.listen_port == 4538)), 0);
    t.eq(service.api_path(data.tunnel[0]), "/warp/vpn%2FWARP");
});

t.test("an overlay changes only its matching configuration and never rewrites UCI", () => {
    let data = setup({ warp_address: "162.159.192.1", warp_port: "2408", wireguard_mode: "kernel", amnezia_jc: "7" });
    config.write(data.tunnel[0], { ...service.initial(), active: CANDIDATE });
    let endpoint = q.endpoint(built(), "vpn/WARP");
    t.eq([ endpoint.address, endpoint.port, endpoint.kernel, endpoint.amnezia.jc ], [ CANDIDATE.address, CANDIDATE.port, true, 7 ]);
    t.eq(require("core.uci").get("forkop.warp.warp_address"), "162.159.192.1");
    data.tunnel[0].warp_port = "500";
    fixture.seed(data);
    t.eq(q.endpoint(built(), "vpn/WARP").port, 500);
});

t.test("shared System/Kernel profiles keep one endpoint when Autopilot changes it", () => {
    for (let mode in [ "system", "kernel" ]) {
        let data = setup({ wireguard_mode: mode });
        push(data.section, { ".name": "second", action: "connection", enabled: "1" });
        push(data.tunnel, tunnel({ ".name": "alias", section: "second", wireguard_mode: mode, warp_autopilot: "0" }));
        fixture.seed(data);
        config.write(data.tunnel[0], { ...service.initial(), active: CANDIDATE });
        let core = built();
        t.eq(length(filter(core.endpoints, (e) => e.type == "warp")), 1);
        t.eq(q.endpoint(core, "vpn/WARP").address, CANDIDATE.address);
        data.tunnel[1].warp_autopilot = "1";
        validation.refuses(data, "single controller per WARP profile");
    }
});

for (let parent in [ { enabled: "0", action: "connection" }, { enabled: "1", action: "bypass" } ])
    t.test("inactive shared-profile controllers do not block validation: " + sprintf("%J", parent), () => {
        let data = setup();
        push(data.section, { ".name": "second", ...parent });
        push(data.tunnel, tunnel({ ".name": "alias", section: "second" }));
        fixture.seed(data);
        t.eq(map(service.all(), (entry) => entry[".name"]), [ "warp" ]);
        validation.accepts(data);
        t.eq(require("core.uci").get("forkop.alias.warp_autopilot"), "1");
    });

t.test("runtime controller eligibility preserves parent and Autopilot defaults", () => {
    for (let entry in [
        { parent: { enabled: "1", action: "connection" }, active: true },
        { parent: { action: "connection" }, active: true },
        { parent: { action: "desync" }, active: true },
        { parent: { enabled: "0", action: "connection" }, active: false },
        { parent: { action: "bypass" }, active: false },
        { parent: {}, active: false },
        { parent: null, active: false },
        { parent: { action: "connection" }, tunnel: { kind: "wireguard" }, active: false },
        { parent: { action: "connection" }, tunnel: { warp_autopilot: "0" }, active: false },
        { parent: { action: "connection" }, tunnel: { warp_autopilot: null }, active: false }
    ]) {
        let data = setup(entry.tunnel);
        data.section = entry.parent == null ? [] : [ { ".name": "vpn", ...entry.parent } ];
        fixture.seed(data);
        t.eq(map(service.all(), (item) => item[".name"]), entry.active ? [ "warp" ] : [], sprintf("%J", entry));
    }
});

t.test("two active shared-profile controllers are rejected with explicit or default parent enablement", () => {
    for (let parent in [ { enabled: "1" }, {} ]) {
        let data = setup();
        push(data.section, { ".name": "second", action: "connection", ...parent });
        push(data.tunnel, tunnel({ ".name": "alias", section: "second" }));
        fixture.seed(data);
        t.eq(map(service.all(), (entry) => entry[".name"]), [ "warp", "alias" ]);
        validation.refuses(data, "single controller per WARP profile");
    }
});

t.test("a successful replacement is verified before it is counted", () => {
    let data = setup(), state = service.initial();
    service.advance(data.tunnel[0], state, "check", { ok: false }, 100);
    t.eq(service.advance(data.tunnel[0], state, "scan", good({ candidate: CANDIDATE, previous: ORIGINAL }), 110), true);
    t.eq([ state.swaps, state.state, state.active.address ], [ 0, "verifying", CANDIDATE.address ]);
    service.advance(data.tunnel[0], state, "check", { control_error: true, error: "WARP update unconfirmed" }, 118);
    t.eq(state.checks, 1);
    stub.commands([ [ "logger", {} ] ]);
    t.eq(service.advance(data.tunnel[0], state, "check", good(), 123), false);
    t.eq([ state.swaps, state.fails, state.successes, state.state, state.next_swap ], [ 1, 0, 1, "healthy", 230 ]);
    t.eq(state.pending, null);
    stub.restore();
});

t.test("a failed replacement restores the actual previous address and respects cooldown", () => {
    let data = setup(), state = service.initial();
    service.advance(data.tunnel[0], state, "scan", good({ candidate: CANDIDATE, previous: ORIGINAL }), 100);
    t.eq(service.advance(data.tunnel[0], state, "check", { ok: false }, 108), true);
    t.eq([ state.active, state.pending, state.swaps, state.state, state.next_swap ], [ null, null, 0, "backoff", 220 ]);
    t.eq(state.restore.target, ORIGINAL, "automatic hostname/port selection is restored too");
    for (let delay in [ 120, 300, 900, 900 ]) {
        service.advance(data.tunnel[0], state, "scan", { ok: false }, 200);
        t.eq(state.next_swap, 200 + delay);
    }
});

t.test("filters use the core's confirmed trace and preserve unlimited response time", () => {
    setup();
    let settings = config.options(tunnel({ warp_autopilot_exclude_colos: "dme, led", warp_autopilot_countries: "FI de" }));
    t.eq(service.checked(good(), settings).ok, true);
    for (let bad in [ good({ colo: "DME" }), good({ country: "RU" }), good({ latency: 2000 }), { ok: false } ])
        t.eq(service.checked(bad, settings).ok, false);
    settings.max_rtt = 0;
    t.eq(service.checked(good({ latency: 2000 }), settings).ok, true);
});

t.test("search calls the core without running curl or an additional sing-box process", () => {
    let data = setup(), real = api.exchange, calls = [];
    config.write(data.tunnel[0], service.initial());
    api.controller = () => ({ endpoint: "127.0.0.1:9090", secret: "test" });
    api.exchange = (controller, method, path, options) => {
        push(calls, { method, path, body: common.parse_json(options.body) });
        t.eq(options.cancelled(), false);
        return { status: 200, body: sprintf("%J", method == "GET" ? ORIGINAL : good({ candidate: CANDIDATE })) };
    };
    service.run_job("warp", "scan");
    let result = common.read_json_file(config.paths.directory + "/result.json");
    t.eq(result.previous, ORIGINAL);
    t.eq(result.candidate, CANDIDATE);
    t.eq(calls, [ { method: "GET", path: "/warp/vpn%2FWARP", body: null },
        { method: "POST", path: "/warp/vpn%2FWARP/scan", body: { candidates: 24, max_rtt: 1500, exclude_colos: [], countries: [] } } ]);
    api.exchange = real;
});

t.test("endpoint changes and rollbacks use compare-and-swap and never reload", () => {
    let data = setup(), state = service.initial(), current = { ...ORIGINAL };
    let real = api.exchange, writes = [];
    api.exchange = (controller, method, path, options) => {
        if (method == "PUT") {
            let request = common.parse_json(options.body);
            t.eq(request.expected, current);
            let previous = current;
            current = { address: request.address, port: request.port, instance: current.instance };
            push(writes, request);
            return { status: 200, body: sprintf("%J", { previous, current }) };
        }
        return { status: 200, body: sprintf("%J", current) };
    };
    service.advance(data.tunnel[0], state, "scan", good({ candidate: CANDIDATE, previous: ORIGINAL }), 100);
    service.apply(data.tunnel[0], state);
    t.eq(current.address, CANDIDATE.address);
    service.advance(data.tunnel[0], state, "check", { ok: false }, 108);
    service.apply(data.tunnel[0], state);
    t.eq(current, ORIGINAL);
    t.eq(length(writes), 2);
    t.eq(state.restore, null);
    let report = sprintf("%J", service.status("warp"));
    t.eq(index(report, "private-key"), -1);
    t.eq(index(report, "identity"), -1);
    api.exchange = real;
});

t.test("a new core instance invalidates the search instead of changing its endpoint", () => {
    let data = setup(), state = service.initial(), real = api.exchange, writes = 0;
    api.exchange = (controller, method) => {
        if (method == "PUT") writes++;
        return { status: 200, body: sprintf("%J", { ...ORIGINAL, instance: "new-core" }) };
    };
    service.advance(data.tunnel[0], state, "scan", good({ candidate: CANDIDATE, previous: ORIGINAL }), 100);
    service.apply(data.tunnel[0], state);
    t.eq(writes, 0);
    t.matches(state.error, /changed/);
    api.exchange = real;
});

t.test("verification after a core restart rolls back using the new instance", () => {
    let data = setup(), state = service.initial(), real = api.exchange, writes = 0;
    service.advance(data.tunnel[0], state, "scan", good({ candidate: CANDIDATE, previous: ORIGINAL }), 100);
    config.write(data.tunnel[0], state);
    t.eq(q.endpoint(built(), "vpn/WARP").address, CANDIDATE.address);
    let current = { ...CANDIDATE, instance: "restarted-core" };
    api.exchange = (controller, method, path, options) => {
        if (method == "PUT") {
            let request = common.parse_json(options.body);
            t.eq(request.expected, current);
            current = { address: request.address, port: request.port, instance: current.instance };
            writes++;
            return { status: 200, body: sprintf("%J", { current }) };
        }
        return { status: 200, body: sprintf("%J", index(path, "/check?") >= 0 ? { ok: false, current } : current) };
    };
    service.run_job("warp", "check");
    let result = common.read_json_file(config.paths.directory + "/result.json");
    t.eq(service.advance(data.tunnel[0], state, "check", result, 110), true);
    service.apply(data.tunnel[0], state);
    t.eq(writes, 1);
    t.eq(current, { ...ORIGINAL, instance: "restarted-core" });
    t.eq([ state.restore, state.pending, state.active, state.swaps ], [ null, null, current, 0 ]);
    api.exchange = real;
});

t.test("missing core support is explicit and never falls back to reloading", () => {
    let data = setup(), real = api.exchange;
    config.write(data.tunnel[0], service.initial());
    api.exchange = () => ({ status: 404, body: "{}" });
    service.run_job("warp", "scan");
    t.matches(common.read_json_file(config.paths.directory + "/result.json").error, /Update sing-box-forkop/);
    api.exchange = real;
});

t.test("Autopilot settings reject invalid numbers, filters and missing core support", () => {
    let data = setup();
    validation.accepts(data);
    for (let key, value in { interval: "0", failures: "1.5", cooldown: "-1", max_rtt: "10001", candidates: "129", countries: "FIN", exclude_colos: "FI" }) {
        let changed = json(sprintf("%J", data));
        changed.tunnel[0]["warp_autopilot_" + key] = value;
        validation.refuses(changed, "WARP Autopilot");
    }
    validation.refuses(data, "warp-autopilot-v1 is required", { core_tags: [ "with_wireguard", "with_gvisor", "with_clash_api" ], warp_autopilot: false });
});

t.test("the coordinator stops during a probe and discards results from changed tunnel settings", () => {
    let data = setup();
    uloop.__reset();
    let definitions = require("service.worker");
    let announce = definitions.announce, retire = definitions.retire;
    definitions.announce = () => true;
    definitions.retire = () => true;
    uloop.__on_run(() => {
        uloop.__fire("interval");
        t.eq(uloop.__processes()[0].args, [ "warp_autopilot_job", "warp", "check" ]);
        fs.writefile(config.paths.directory + "/result.json", sprintf("%J", { ...good(), identity: config.identity(data.tunnel[0]) }));
        data.tunnel[0].warp_port = "500";
        fixture.seed(data);
        uloop.__exit(0, 0);
        t.eq(config.read(data.tunnel[0]), null);
        uloop.__fire("interval");
        uloop.__raise("SIGTERM");
        t.ok(fs.access(config.paths.directory + "/cancel"));
        uloop.__exit(1, 0);
    });
    t.eq(service.monitor(), 0);
    definitions.announce = announce; definitions.retire = retire;
    uloop.__reset();
});
t.test("verification control errors retain pending state until a confirmed probe permits guarded rollback", () => {
    let real = api.exchange;
    try {
        for (let failure in [ null, { status: 503, body: "{}" }, { status: 200, body: "invalid JSON" } ])
            for (let race in [ "none", "before-get", "before-put", "new-instance" ]) {
                let data = setup(), state = service.initial(), writes = [], applied = 0;
                service.advance(data.tunnel[0], state, "scan", good({ candidate: CANDIDATE, previous: ORIGINAL }), 100);
                config.write(data.tunnel[0], state);
                t.eq(q.endpoint(built(), "vpn/WARP").address, CANDIDATE.address);
                let observed = { ...CANDIDATE, instance: "restarted-core" }, current = observed, restoring = false, reachable = false;
                let concurrent = race == "new-instance" ? { ...observed, instance: "another-core", revision: 1 } :
                    { address: "188.114.99.9", port: 500, instance: observed.instance };
                api.exchange = (controller, method, path, options) => {
                    if (index(path, "/check?") >= 0) return reachable ? { status: 200, body: sprintf("%J", { ok: false, current }) } : failure;
                    if (restoring && method == "GET" && index([ "before-get", "new-instance" ], race) >= 0) current = concurrent;
                    if (method == "PUT") {
                        let request = common.parse_json(options.body);
                        push(writes, request);
                        if (race == "before-put") current = concurrent;
                        if (sprintf("%J", request.expected) != sprintf("%J", current)) return { status: 409, body: "{}" };
                        current = { address: request.address, port: request.port, instance: current.instance };
                        applied++;
                        return { status: 200, body: sprintf("%J", { current }) };
                    }
                    return { status: 200, body: sprintf("%J", current) };
                };
                service.run_job("warp", "check");
                let result = common.read_json_file(config.paths.directory + "/result.json");
                t.eq(result.control_error, true);
                t.eq(service.advance(data.tunnel[0], state, "check", result, 105), false);
                t.ok(state.pending != null);
                t.eq([ state.fails, state.checks, state.swaps ], [ 0, 0, 0 ]);
                config.write(data.tunnel[0], state);
                reachable = true;
                service.run_job("warp", "check");
                result = common.read_json_file(config.paths.directory + "/result.json");
                t.eq(service.advance(data.tunnel[0], state, "check", result, 110), true);
                t.eq(state.restore.expected, observed);
                restoring = true;
                service.apply(data.tunnel[0], state);
                if (race == "none") {
                    t.eq(writes, [ { address: ORIGINAL.address, port: ORIGINAL.port, expected: observed } ]);
                    t.eq([ applied, current, state.restore ], [ 1, { ...ORIGINAL, instance: observed.instance }, null ]);
                }
                else {
                    t.eq([ applied, current ], [ 0, concurrent ], "a concurrent update must survive rollback");
                    t.eq(length(writes), race == "before-put" ? 1 : 0);
                    service.run_job("warp", "check");
                    result = common.read_json_file(config.paths.directory + "/result.json");
                    t.eq(result.conflict, true);
                    service.advance(data.tunnel[0], state, "check", result, 115);
                    t.eq(state.restore, null);
                }
                t.eq([ state.pending, state.swaps ], [ null, 0 ]);
                t.eq(state.active, race == "none" ? current : concurrent);
            }
    }
    catch (e) { api.exchange = real; die(e.message); }
    api.exchange = real;
});

for (let interval in [ 10, 30, 59, 60, 61, 119, 120, 121, 299, 300, 301, 899, 900, 901, 3600 ])
    for (let failures in [ 1, 3, 10 ])
        t.test("failed searches resume health checks: interval=" + interval + ", failures=" + failures, () => {
            let data = setup({ warp_autopilot_interval: "" + interval, warp_autopilot_failures: "" + failures });
            let definitions = require("service.worker");
            let announce = definitions.announce, retire = definitions.retire, exchange = api.exchange, now_seconds = common.now_seconds;
            let now = 100, recovered = false, scans = 0, probes = 0;
            uloop.__reset();
            definitions.announce = () => true;
            definitions.retire = () => true;
            common.now_seconds = () => now;
            api.exchange = (controller, method, path) => {
                if (method == "POST") { scans++; return { status: 503, body: "{}" }; }
                if (index(path, "/check?") >= 0) {
                    probes++;
                    return { status: 200, body: sprintf("%J", recovered ? good({ current: ORIGINAL }) : { ok: false, current: ORIGINAL }) };
                }
                return { status: 200, body: sprintf("%J", ORIGINAL) };
            };
            let cleanup = () => {
                definitions.announce = announce; definitions.retire = retire;
                api.exchange = exchange; common.now_seconds = now_seconds;
                uloop.__reset();
            };
            try {
                uloop.__on_run(() => {
                    let state = service.initial();
                    let step = () => {
                        now = max(now, state.next_check);
                        let index = length(uloop.__processes());
                        uloop.__fire("interval");
                        t.eq(length(uloop.__processes()), index + 1);
                        let mode = uloop.__processes()[index].args[2];
                        if (mode == "scan") {
                            t.ok(now >= state.next_swap, "search must respect backoff/cooldown");
                            t.ok(state.fails >= failures, "search must respect the failure threshold");
                        }
                        service.run_job("warp", mode);
                        uloop.__exit(index, 0);
                        state = config.read(data.tunnel[0]);
                        return mode;
                    };
                    for (let i = 0; i < failures; i++) t.eq(step(), "check");
                    for (let delay in [ 60, 120, 300, 900, 900 ]) {
                        let jobs = 0;
                        while (step() != "scan") t.ok(++jobs <= 100, "search must eventually retry");
                        t.eq(state.next_swap, now + delay);
                        t.eq(step(), "check", "a failed search must be followed by a fresh health check");
                    }
                    t.eq(scans, 5);
                    recovered = true;
                    // A scan may already be eligible; recovery still needs a bounded fresh probe.
                    if (step() == "scan") t.eq(step(), "check");
                    t.eq([ state.state, state.fails, state.backoff, state.successes ], [ "healthy", 0, 0, 1 ]);
                    let searches = scans, checks = probes;
                    t.eq(step(), "check");
                    t.eq([ scans, probes, state.successes ], [ searches, checks + 1, 2 ]);
                    uloop.__raise("SIGTERM");
                });
                t.eq(service.monitor(), 0);
            }
            catch (e) { cleanup(); die(e.message); }
            cleanup();
        });
t.done();
