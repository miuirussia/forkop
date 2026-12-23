let t = require("t");
let stub = require("stub"), fixture = require("fixture"), fs = require("fs");
let common = require("core.common"), uci = require("core.uci");
let generator = require("singbox.generator"), q = require("sbconfig");
let config = require("config.warp_autopilot"), service = require("service.warp_autopilot"), api = require("singbox.clash_api");
const ORIGINAL = { address: "162.159.192.1", port: 2408, instance: "old", revision: 0 };
const SELECTED = { address: "188.114.97.5", port: 4500, instance: "old", revision: 1 };
const MANUAL = { address: "188.114.99.8", port: 500, instance: "old", revision: 2 };

function run(scenario) {
    config.paths.directory = stub.tmpdir() + "/autopilot";
    require("service.cancel").paths.generation = config.paths.directory + "/generation";
    fixture.seed({ settings: fixture.settings(), section: [ { ".name": "vpn", action: "connection" } ],
        tunnel: [ { ".name": "warp", kind: "warp", name: "WARP", section: "vpn", warp_autopilot: "1" } ] });
    let tunnel = uci.get_all("forkop", "warp");
    let state = { ...service.initial(), state: "healthy", active: SELECTED };
    let live = SELECTED, checks = 0, writes = 0, scans = 0, fail = "", race = null, healthy = true, lose_put = false, unhealthy_address = "";
    let exchange = api.exchange, controller = api.controller;
    api.controller = () => ({});
    api.exchange = (controller, method, path, options) => {
        if (method == "POST") scans++;
        let kind = method == "PUT" ? "put" : index(path, "/check?") >= 0 ? "probe" : "get";
        if (fail == kind) { fail = ""; return { status: 503, body: "{}" }; }
        if (kind == "put") {
            let request = common.parse_json(options.body);
            writes++;
            if (race != null) { live = race; race = null; }
            if (sprintf("%J", request.expected) != sprintf("%J", live)) return { status: 409, body: "{}" };
            live = { address: request.address, port: request.port, instance: live.instance, revision: live.revision + 1 };
            if (lose_put) { lose_put = false; return null; }
            return { status: 200, body: sprintf("%J", { current: live }) };
        }
        if (kind == "probe") {
            checks++;
            if (race != null) { live = race; race = null; }
            return { status: 200, body: sprintf("%J", { ok: healthy && live.address != unhealthy_address, current: live, colo: "HEL", country: "FI", latency: 50 }) };
        }
        return { status: 200, body: sprintf("%J", live) };
    };
    let step = (mode) => {
        config.write(tunnel, state);
        service.run_job("warp", mode ?? "check");
        let result = common.read_json_file(config.paths.directory + "/result.json");
        let apply = service.advance(tunnel, state, mode ?? "check", result, 200);
        config.write(tunnel, state);
        if (apply) service.apply(tunnel, state);
    };
    let pending = () => {
        state = service.initial();
        service.advance(tunnel, state, "scan", { ok: true, candidate: SELECTED, previous: ORIGINAL }, 100);
        state.active = SELECTED;
    };
    stub.commands([ [ "logger", {} ] ]);
    try {
        if (substr(scenario, 0, 17) == "rollback-boundary") {
            pending();
            t.eq(state.pending.previous_overlay, null, "first replacement has no prior overlay");
            config.write(tunnel, state);
            let stale_path = config.paths.directory + "/stale-core.json";
            t.ok(common.write_file_atomic(stale_path, sprintf("%J", generator.build({ service_address: "192.168.1.1" }))));
            let stale = q.endpoint(common.read_json_file(stale_path), "vpn/WARP");
            t.eq([ stale.address, stale.port ], [ SELECTED.address, SELECTED.port ]);
            live = { address: stale.address, port: stale.port, instance: "loaded-candidate", revision: 0 };
            unhealthy_address = SELECTED.address;
            lose_put = index(scenario, "lost") >= 0;
            step();
            t.eq([ live.address, checks, writes, state.swaps ], [ ORIGINAL.address, 1, 1, 0 ]);
            if (index(scenario, "lost") >= 0) {
                t.ok(state.restore != null, "unconfirmed PUT retains restoration");
                step();
                t.eq([ checks, writes ], [ 1, 1 ], "GET confirms rollback without probing or another PUT");
            }
            t.eq(state.restore, null);
            let restored = live;
            state = config.read(tunnel);
            let saved = state.active;
            // Respawn directly from the stale file, before any health check of the restored peer.
            stale = q.endpoint(common.read_json_file(stale_path), "vpn/WARP");
            live = { address: stale.address, port: stale.port, instance: "raw-respawn", revision: 0 };
            let manual = { ...MANUAL, instance: live.instance };
            if (index(scenario, "manual") >= 0) live = manual;
            if (index(scenario, "race") >= 0) race = manual;
            step();
            if (index(scenario, "race") >= 0) {
                t.eq([ live, state.fails, state.checks ], [ manual, 1, 1 ], "CAS conflict preserves the external peer and adds no failure");
                step();
            }
            if (index(scenario, "none") >= 0)
                t.eq([ live.address, checks, writes ], [ ORIGINAL.address, 2, 2 ], "raw respawn must hot-restore the original endpoint before probing");
            t.eq(saved, restored, "completed rollback must persist the actual restored token");
            t.eq([ live.address, state.active.address, state.swaps ],
                index(scenario, "manual") >= 0 || index(scenario, "race") >= 0 ?
                [ MANUAL.address, MANUAL.address, 0 ] : [ ORIGINAL.address, ORIGINAL.address, 0 ]);
            step();
            t.eq([ state.successes, state.fails ], [ 2, 0 ], "fresh health checks resume after recovery");
            let regenerated = q.endpoint(generator.build({ service_address: "192.168.1.1" }), "vpn/WARP");
            t.eq([ regenerated.address, regenerated.port ], [ live.address, live.port ]);
        }
        else if (scenario == "scan-manual" || scenario == "scan-respawn") {
            state.fails = 3;
            live = scenario == "scan-manual" ? MANUAL : { ...ORIGINAL, instance: "new" };
            step("scan");
            t.eq([ scans, checks, state.fails ], [ 0, 0, 0 ]);
            step(); step();
            t.eq([ state.successes, writes, state.active.address ], [ 2, scenario == "scan-manual" ? 0 : 1,
                scenario == "scan-manual" ? MANUAL.address : SELECTED.address ]);
        }
        else if (scenario == "respawn" || scenario == "respawn-lost-put") {
            live = { ...ORIGINAL, instance: "new" };
            if (scenario == "respawn-lost-put") lose_put = true; else fail = "put"; step();
            t.eq([ state.fails, state.checks, checks ], [ 0, 0, 0 ]);
            step();
            t.eq([ live.address, checks, state.successes, state.swaps ], [ SELECTED.address, 1, 1, 0 ]);
            step(); t.eq(checks, 2);
        }
        else if (scenario == "manual") {
            live = MANUAL; step(); step();
            t.eq([ writes, checks, state.active, state.fails ], [ 0, 2, MANUAL, 0 ]);
        }
        else if (scenario == "resume-conflict") {
            live = { ...ORIGINAL, instance: "new" }; race = { ...MANUAL, instance: "new" };
            step(); t.eq([ state.fails, state.checks ], [ 0, 0 ]);
            step(); step(); t.eq([ writes, checks, state.active.address ], [ 1, 2, MANUAL.address ]);
        }
        else if (scenario == "pending-stale-core") {
            pending(); live = { ...ORIGINAL, instance: "new" };
            step();
            t.eq([ writes, state.swaps, state.fails, state.pending ], [ 0, 0, 0, null ]);
            step(); step();
            t.eq([ writes, state.successes, state.active ], [ 0, 2, live ]);
        }
        else if (scenario == "probe-race") {
            pending(); race = MANUAL; step();
            t.eq([ state.swaps, state.successes, state.fails, state.pending ], [ 0, 0, 0, null ]);
            step(); t.eq([ state.successes, state.active, writes ], [ 1, MANUAL, 0 ]);
        }
        else {
            pending(); live = { ...SELECTED, instance: "new", revision: 0 };
            fail = "get"; step();
            t.ok(state.pending != null); t.eq([ state.fails, state.checks, writes ], [ 0, 0, 0 ]);
            fail = "probe"; step();
            t.ok(state.pending != null); t.eq([ state.fails, state.checks, writes ], [ 0, 0, 0 ]);
            healthy = false;
            if (scenario == "rollback-lost-put") lose_put = true; else fail = "put";
            step();
            t.ok(state.restore != null); t.eq([ state.swaps, state.fails, state.checks ], [ 0, 1, 1 ]);
            if (scenario == "rollback-conflict") live = { ...MANUAL, instance: "new" };
            if (scenario == "rollback-put-race") race = { ...MANUAL, instance: "new" };
            fail = "get"; step(); t.ok(state.restore != null);
            step();
            if (scenario == "rollback-put-race") { t.ok(state.restore != null); step(); }
            t.eq(state.restore, null);
            t.eq(live.address, index([ "rollback", "rollback-lost-put" ], scenario) >= 0 ? ORIGINAL.address : MANUAL.address);
            healthy = true; step(); step();
            t.eq([ state.successes, state.fails, state.swaps ], [ 2, 0, 0 ]);
        }
    }
    catch (e) { api.exchange = exchange; api.controller = controller; stub.restore(); die(e.message); }
    api.exchange = exchange; api.controller = controller; stub.restore();
}
for (let scenario in [ "respawn", "respawn-lost-put", "manual", "scan-manual", "scan-respawn", "resume-conflict", "pending-stale-core", "probe-race", "rollback", "rollback-lost-put", "rollback-conflict", "rollback-put-race" ])
    t.test("control consistency: " + scenario, () => run(scenario));
function register_boundary(reply, concurrent) {
    let scenario = "rollback-boundary-" + reply + "-" + concurrent;
    t.test("rollback persists across immediate respawn: " + reply + "/" + concurrent, () => run(scenario));
}
for (let reply in [ "ok", "lost" ])
    for (let concurrent in [ "none", "manual", "race" ])
        register_boundary(reply, concurrent);
function lost_replacement(outcome, boundary, revision) {
    config.paths.directory = stub.tmpdir() + "/lost-replacement";
    require("service.cancel").paths.generation = config.paths.directory + "/generation";
    fixture.seed({ settings: fixture.settings(), section: [ { ".name": "vpn", action: "connection" } ],
        tunnel: [ { ".name": "warp", kind: "warp", name: "WARP", section: "vpn", warp_autopilot: "1" } ] });
    let tunnel = uci.get_all("forkop", "warp"), state = service.initial();
    let original = { ...ORIGINAL, revision }, live = original;
    let candidate = boundary == "noop" ? { address: original.address, port: original.port } :
        { address: SELECTED.address, port: SELECTED.port };
    let exchange = api.exchange, controller = api.controller;
    let puts = 0, checks = 0, lose_reply = true, injected = false, foreign = null, unavailable = false;
    let external_update = () => {
        live = { ...MANUAL, revision: live.revision + 1 };
        if (index(boundary, "aba") >= 0)
            live = { ...candidate, instance: original.instance, revision: live.revision + 1 };
        foreign = live;
        injected = true;
    };
    api.controller = () => ({});
    api.exchange = (controller, method, path, options) => {
        if (method == "PUT") {
            puts++;
            let request = common.parse_json(options.body);
            if (!injected && index(boundary, "put-race") >= 0) external_update();
            if (!service.same_endpoint(request.expected, live) || request.expected.instance != live.instance ||
                (request.expected.revision ?? 0) != live.revision) return { status: 409, body: "{}" };
            if (boundary == "not-committed" && lose_reply) { lose_reply = false; return null; }
            if (!service.same_endpoint(request, live))
                live = { address: request.address, port: request.port, instance: live.instance, revision: live.revision + 1 };
            if (lose_reply) { lose_reply = false; return null; }
            return { status: 200, body: sprintf("%J", { current: live }) };
        }
        if (index(path, "/check?") >= 0) {
            checks++;
            if (boundary == "probe-unavailable" && !unavailable) {
                unavailable = true;
                return { status: 503, body: "{}" };
            }
            if (!injected && index(boundary, "probe-race") >= 0) external_update();
            return { status: 200, body: sprintf("%J", { ok: outcome == "healthy", current: live, colo: "HEL", country: "FI", latency: 50 }) };
        }
        if (!injected && index(boundary, "apply-get") >= 0) external_update();
        return { status: 200, body: sprintf("%J", live) };
    };
    let step = () => {
        state = config.read(tunnel);
        service.run_job("warp", "check");
        let result = common.read_json_file(config.paths.directory + "/result.json");
        let changed = service.advance(tunnel, state, "check", result, 110);
        config.write(tunnel, state);
        if (changed) service.apply(tunnel, state);
        state = config.read(tunnel);
        return result;
    };
    stub.commands([ [ "logger", {} ] ]);
    try {
        service.advance(tunnel, state, "scan", { ok: true, candidate, previous: original }, 100);
        config.write(tunnel, state);
        service.apply(tunnel, state);
        state = config.read(tunnel);
        t.ok(state.pending != null, "an unverified replacement must remain pending");
        if (index(boundary, "before-get") >= 0) external_update();
        if (boundary == "not-committed") t.eq(live, original);
        else if (foreign == null) t.eq([ live.address, live.revision ], [ candidate.address, revision + (boundary == "noop" ? 0 : 1) ]);
        if (boundary == "probe-unavailable") {
            t.eq(step().control_error, true);
            t.ok(state.pending != null, "a failed control request must retain pending verification");
            t.eq([ state.swaps, state.checks, puts ], [ 0, 0, 1 ]);
        }
        let result = step();
        if (foreign != null) {
            t.eq(result.conflict, true);
            t.eq([ state.pending, state.restore, state.swaps, live ], [ null, null, 0, foreign ]);
            let expected_puts = index(boundary, "apply-get") >= 0 ? 0 : 1;
            t.eq(puts, expected_puts, "recovery must not overwrite an external update");
            step();
            t.eq([ live, puts, state.active ], [ foreign, expected_puts, foreign ]);
        }
        else {
            t.eq(result.conflict, null, "our committed replacement must reach verification");
            t.eq(checks, unavailable ? 2 : 1, "the replacement must be probed even if the PUT reply was lost");
            t.eq(result.current, { ...candidate, instance: original.instance, revision: revision + (boundary == "noop" ? 0 : 1) }, "verification must identify the live token");
            t.eq([ state.pending, state.restore ], [ null, null ]);
            if (outcome == "healthy") {
                t.eq([ live, state.active, state.swaps ], [ result.current, result.current, 1 ]);
                step();
                t.eq([ state.swaps, state.successes, checks ], [ 1, 2, unavailable ? 3 : 2 ]);
            }
            else {
                t.eq([ live.address, live.port, state.active, state.swaps ], [ original.address, original.port, live, 0 ]);
                t.eq(live.revision, revision + (boundary == "noop" ? 0 : 2));
                step();
                t.eq([ checks, state.swaps, live.address ], [ unavailable ? 3 : 2, 0, original.address ]);
            }
            t.eq(puts, (boundary == "noop" ? 0 : 1) + (boundary == "not-committed" ? 1 : 0) + (outcome == "unhealthy" && boundary != "noop" ? 1 : 0));
        }
    }
    catch (e) { api.exchange = exchange; api.controller = controller; stub.restore(); die(e.message); }
    api.exchange = exchange; api.controller = controller; stub.restore();
}
function register_lost_replacement(outcome, boundary, revision) {
    t.test("lost replacement reply: " + outcome + "/" + boundary + "/revision=" + revision,
        () => lost_replacement(outcome, boundary, revision));
}
for (let outcome in [ "healthy", "unhealthy" ])
    for (let revision in [ 0, 7 ])
        for (let boundary in [ "committed", "not-committed", "noop", "probe-unavailable", "manual-before-get", "aba-before-get", "manual-apply-get", "aba-apply-get", "manual-probe-race", "aba-probe-race", "manual-put-race", "aba-put-race" ])
            register_lost_replacement(outcome, boundary, revision);
t.done();
