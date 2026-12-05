let t = require("t");
let fs = require("fs");
let stub = require("stub");
let fixture = require("fixture");
let common = require("core.common");
let features = require("singbox.features");
let d = require("service.desync");
let uloop = require("uloop");
let ubus = require("ubus");
let uci = require("uci");
let core_uci = require("core.uci");
let c = require("singbox.constants");

function setup() {
    d.paths.jobs = stub.tmpdir() + "/jobs";
    fixture.seed({ settings: fixture.settings({ output_network_interface: "wan0" }),
        section: [ { ".name": "dpi", label: "DPI exit", action: "desync", desync_options: '{"preset":"split"}' } ] });
    features.version = () => "1.14.4-r30";
    features.desync_capabilities = () => json(fs.readfile(require("repo").path("tests/fixtures/desync_capabilities.json")));
    features.paths.binary = "/test/sing-box";
    uloop.__reset();
    ubus.__reset();
    stub.commands([
        [ "/test/sing-box desync check", (argv) => ({ stdout: argv[3] }) ],
        [ "/test/sing-box desync import preset=auto auto_tune=true", { stdout: '{"preset":"auto","auto_tune":true}' } ],
        [ "/usr/bin/forkop desync_tune_worker", { status: 0 } ],
        [ "kill", { status: 0 } ]
    ]);
}
function call(method, request, session) { return d.dispatch("desync_" + method, sprintf("%J", request ?? {}), session); }
function start(extra) { return call("tune_start", { section: "dpi", target: "example.org:443", candidates: [ { preset: "split", auto_tune: false } ], ...(extra ?? {}) }); }
function sweep_report(argv, report) {
    fs.writefile(argv[2], sprintf("%J", report));
    fs.writefile(argv[index(argv, "--output") + 1], sprintf("%J", report));
}

t.test("a bounded job checks candidates using the core, starts separately and never commits or reloads UCI", () => {
    setup();
    let before = sprintf("%J", uci.__sections("forkop"));
    let job = start({ repetitions: 2 });
    t.eq(job.success, true, job.message);
    t.eq([ job.state, job.completed, job.total ], [ "running", 0, 2 ]);
    t.eq(call("tune_progress", { id: job.id }).id, job.id);
    t.eq(uci.__commits(), []);
    t.eq(sprintf("%J", uci.__sections("forkop")), before);
    let commands = stub.command_lines();
    t.contains(commands[0], "sing-box desync check");
    t.contains(commands[1], "forkop desync_tune_worker " + job.id);
    t.eq(start().success, false, "one job at a time");
    stub.restore();
});

t.test("an unsaved section can finish isolated probes without creating or changing UCI", () => {
    setup();
    let before = sprintf("%J", uci.__sections("forkop"));
    let job = start({ section: "draft_section" });
    t.eq(job.success, true, job.message);
    if (!job.success) { stub.restore(); return; }
    t.eq(job.section, "draft_section");
    uloop.__on_run(() => {
        let process = uloop.__processes()[0];
        fs.writefile(process.args[2], '{"success":true,"protocol":"tls","latency_ms":7}');
        uloop.__exit(0, 0);
    });
    d.worker(job.id);
    let done = call("tune_progress", { id: job.id });
    t.eq([ done.state, done.completed, done.results[0].success ], [ "completed", 1, true ]);
    t.eq(uci.__commits(), []);
    t.eq(sprintf("%J", uci.__sections("forkop")), before);
    t.eq(call("diagnostics", { section: "draft_section" }).diagnostics, { outbounds: {} }, "a draft has no active outbound");
    t.eq(call("clear_cache", { section: "draft_section" }).success, false);
    t.eq(call("apply_custom", { section: "draft_section", options: { preset: "split" } }, "session").success, false);
    stub.restore();
});

t.test("invalid requests cannot spawn unbounded probes or treat adaptive as a fixed candidate", () => {
    setup();
    for (let extra in [ { timeout: 0 }, { timeout: 16 }, { repetitions: 6 }, { max_duration: 121 }, { max_bytes: 1048577 },
        { concurrency: 2 }, { target: "example.org:443;reboot" }, { target: "example.org:443\n" }, { protocol: "ftp" },
        { candidates: [] }, { candidates: [ { preset: "auto" } ] }, { candidates: [ { detour: "proxy" } ] },
        { unknown_limit: 1 },
        { protocol: "http", target: "https://u:p@example.org/" }, { section: "../dpi" } ]) {
        let result = start(extra);
        t.eq(result.success, false, sprintf("%J", extra));
    }
    t.eq(stub.command_lines(), []);
    let embedded = start({ candidates: [ { strategy: "preset=auto auto_tune=true" } ] });
    t.eq(embedded.success, false);
    t.contains(embedded.message, "Tuner candidates must be fixed manual strategies");
    t.eq(stub.command_lines(), [ "/test/sing-box desync import preset=auto auto_tune=true" ], "only core parsing is allowed; no probes start");
    t.eq(call("tune_progress", { id: "../../config/forkop" }).success, false);
    t.eq(call("apply_custom", { section: "dpi", options: {} }).success, false, "session required");
    stub.restore();
});

t.test("worker executes the same engine with bypass mark, interface and limits, records metrics and removes temporary files", () => {
    setup();
    let job = start({ repetitions: 2, protocol: "http", target: "https://example.org/test", max_bytes: 4096, timeout: 2 });
    t.ok(job.success, job.message);
    uloop.__on_run(() => {
        for (let i = 0; i < 2; i++) {
            let process = uloop.__processes()[i];
            t.eq(process.executable, "/bin/sh");
            let argv = process.args;
            t.contains(argv, "/test/sing-box");
            t.eq(argv[index(argv, "--routing-mark") + 1], "" + c.OUTBOUND_MARK);
            t.eq(argv[index(argv, "--interface") + 1], "wan0");
            t.eq(argv[index(argv, "--dns-server") + 1], "udp://1.1.1.1:53");
            t.eq(argv[index(argv, "--timeout") + 1], "2s");
            t.eq(argv[index(argv, "--max-bytes") + 1], "4096");
            fs.writefile(argv[2], sprintf("%J", { success: true, protocol: "http", latency_ms: 5 + i, bytes: 4096, throughput_bps: 1000, unrelated: "not exposed" }));
            uloop.__exit(i, 0);
        }
    });
    d.worker(job.id);
    let done = call("tune_progress", { id: job.id });
    t.eq([ done.state, done.completed, length(done.results) ], [ "completed", 2, 2 ]);
    t.eq(done.results[0].success, true);
    t.eq(done.results[1].latency_ms, 6);
    t.eq(done.results[0].unrelated, null);
    t.eq(fs.glob(d.paths.jobs + "/" + job.id + "/*"), [ d.paths.jobs + "/" + job.id + "/job.json" ]);
    t.eq(uci.__commits(), []);
    stub.restore();
});

t.test("Adaptive probes preserve retry options and return only the winning strategy fields", () => {
    setup();
    let job = start({ probe_mode: "adaptive", protocol: "http", target: "https://192.0.2.1/",
        sni: "example.org", http_host: "www.example.org",
        candidates: [ { preset: "auto", adaptive: { max_attempts: 2 } } ] });
    t.eq(job.success, true, job.message);
    uloop.__on_run(() => {
        let process = uloop.__processes()[0], argv = process.args;
        t.eq(argv[index(argv, "--sni") + 1], "example.org");
        t.eq(argv[index(argv, "--http-host") + 1], "www.example.org");
        let options = common.read_json_file(argv[index(argv, "--options") + 1]);
        t.eq(options.auto_tune, true);
        t.eq(options.adaptive.max_attempts, 2);
        fs.writefile(argv[2], sprintf("%J", { success: true, selected_strategy: "split", server_name: "example.org",
            http_host: "www.example.org", outbound: { type: "desync", tag: "dpi", routing_mark: 42, bind_interface: "wan",
                domain_resolver: "probe-dns", mode: "split", split_pos: "1", auto_tune: false } }));
        uloop.__exit(0, 0);
    });
    d.worker(job.id);
    let done = call("tune_progress", { id: job.id });
    t.eq(done.results[0].options, { preset: "custom", mode: "split", split_pos: "1", auto_tune: false });
    t.eq(done.results[0].selected_strategy, "split");
    t.eq(done.results[0].server_name, "example.org");
    t.eq(done.results[0].http_host, "www.example.org");
    t.eq(uci.__commits(), []);
    stub.restore();
});

t.test("Sweep compares the direct baseline and candidates in one bounded core process", () => {
    setup();
    let job = start({ probe_mode: "sweep", repetitions: 2, timeout: 2 });
    t.eq(job.success, true, job.message);
    t.eq(job.total, 4);
    uloop.__on_run(() => {
        let process = uloop.__processes()[0], argv = process.args;
        t.contains(argv, "--sweep");
        t.eq(argv[index(argv, "--attempts") + 1], "2");
        t.eq(json(argv[index(argv, "--candidate") + 1]), { preset: "split", auto_tune: false });
        t.eq(index(argv, "--options"), -1);
        let timers = filter(uloop.__timers(), (timer) => timer.kind == "timer");
        t.eq(timers[0].ms, 10500, "trial timeout includes baseline, repetitions and DNS setup");
        sweep_report(argv, { success: true, selected: "candidate-1:split", improved_over_direct: true,
            resolved_address: "192.0.2.1:443", baseline: { name: "direct", trials: [ { success: false, error: "reset", error_kind: "connection_reset", stage: "tls" }, { success: false } ] },
            candidates: [ { name: "candidate-1:split", trials: [ { success: true }, { success: true } ] } ] });
        uloop.__exit(0, 0);
    });
    d.worker(job.id);
    let done = call("tune_progress", { id: job.id });
    t.eq([ done.state, done.completed, length(done.results) ], [ "completed", 4, 4 ]);
    t.eq(done.results[0].baseline, true);
    t.eq(done.results[0].candidate, -1);
    t.eq(done.results[0].error_kind, "connection_reset");
    t.eq(done.results[0].stage, "tls");
    t.eq(done.results[2].selected, true);
    t.eq(done.improved_over_direct, true);
    t.eq(done.resolved_address, "192.0.2.1:443");
    t.eq(length(uloop.__processes()), 1);
    stub.restore();
});

t.test("a Sweep deadline preserves finished trials without filling in unattempted repetitions", () => {
    setup();
    let job = start({ probe_mode: "sweep", repetitions: 2, candidates: [ { preset: "split" }, { preset: "tlsrec" } ] });
    t.eq(job.success, true, job.message);
    uloop.__on_run(() => {
        let argv = uloop.__processes()[0].args;
        uloop.__fire("timer");
        sweep_report(argv, { error: "context canceled", baseline: { name: "direct", trials: [ { success: true, protocol: "tls", latency_ms: 12 } ] },
            candidates: [ { name: "candidate-1:split", trials: [
                { success: true, protocol: "tls", latency_ms: 23, duration_ms: 25, bytes: 2048, throughput_bps: 81920 },
                { success: false, protocol: "tls", error: "context canceled", error_kind: "canceled", stage: "tls" }
            ] }, { name: "candidate-2:tlsrec", trials: [] } ] });
        uloop.__exit(0, 1);
    });
    d.worker(job.id);
    let done = call("tune_progress", { id: job.id });
    t.eq([ done.state, done.completed, done.total ], [ "failed", 3, 6 ]);
    t.eq(done.error, "Probe timed out");
    t.eq(map(done.results, (trial) => trial.success), [ true, true, false ]);
    t.eq(done.results[1].error, null);
    t.eq([ done.results[1].latency_ms, done.results[1].duration_ms, done.results[1].bytes, done.results[1].throughput_bps ], [ 23, 25, 2048, 81920 ]);
    t.eq(done.results[2].error_kind, "canceled");
    t.eq(fs.glob(d.paths.jobs + "/" + job.id + "/*"), [ d.paths.jobs + "/" + job.id + "/job.json" ]);
    stub.restore();
});

t.test("Sweep reads the compact report for 32 near-4-KiB strategies with five trials each", () => {
    setup();
    let payload = "";
    for (let i = 0; i < 975; i++) payload += "AAAA";
    let options = { preset: "custom", mode: "fake_split", split_pos: "1", fake_payload: payload, auto_tune: false };
    t.ok(length(sprintf("%J", options)) > 3900 && length(sprintf("%J", options)) <= 4096);
    let candidates = [];
    for (let i = 0; i < 32; i++) push(candidates, options);
    let job = start({ probe_mode: "sweep", candidates, repetitions: 5 });
    t.eq(job.success, true, job.message);
    uloop.__on_run(() => {
        let argv = uloop.__processes()[0].args;
        let trial = { success: true, protocol: "tls", options, attempts: [ { strategy: "fake_split", options } ], outbound: { ...options, type: "desync" }, latency_ms: 5 };
        let report = { baseline: { name: "direct", trials: [] }, candidates: [] };
        for (let n = 0; n < 5; n++) push(report.baseline.trials, { success: true, protocol: "tls" });
        for (let i = 0; i < 32; i++) {
            let trials = [];
            for (let n = 0; n < 5; n++) push(trials, trial);
            push(report.candidates, { name: "candidate-" + (i + 1), options, trials });
        }
        t.ok(length(sprintf("%J", report)) > 1048576, "the accepted workload exceeds the old reader limit");
        sweep_report(argv, report);
        fs.writefile(argv[2], "incomplete stdout");
        uloop.__exit(0, 0);
    });
    d.worker(job.id);
    let done = call("tune_progress", { id: job.id });
    t.eq([ done.state, done.completed, done.total, length(done.results) ], [ "completed", 165, 165, 165 ]);
    t.eq(length(filter(done.results, (trial) => trial.success)), 165);
    t.eq(done.results[164].options, options);
    t.eq(fs.glob(d.paths.jobs + "/" + job.id + "/*"), [ d.paths.jobs + "/" + job.id + "/job.json" ]);
    stub.restore();
});

t.test("missing, malformed and oversized Sweep reports fail without consuming stdout or leaking files", () => {
    for (let kind in [ "missing", "malformed", "oversized" ]) {
        setup();
        let job = start({ probe_mode: "sweep" });
        uloop.__on_run(() => {
            let argv = uloop.__processes()[0].args, report = argv[index(argv, "--output") + 1];
            fs.writefile(argv[2], '{"baseline":{"trials":[{"success":true}]},"candidates":[]}');
            if (kind == "malformed") fs.writefile(report, "{");
            if (kind == "oversized") {
                let file = fs.open(report, "w");
                file.seek(4 * 1048576);
                file.write("\n");
                file.close();
            }
            uloop.__exit(0, 0);
        });
        d.worker(job.id);
        let done = call("tune_progress", { id: job.id });
        t.eq([ done.state, done.completed, length(done.results) ], [ "failed", 0, 0 ], kind);
        t.eq(fs.glob(d.paths.jobs + "/" + job.id + "/*"), [ d.paths.jobs + "/" + job.id + "/job.json" ]);
        stub.restore();
    }
});

t.test("Adaptive cannot offer an unmeasured manual recipe when the core omits the winner", () => {
    setup();
    let job = start({ probe_mode: "adaptive", candidates: [ { preset: "auto" } ] });
    uloop.__on_run(() => {
        fs.writefile(uloop.__processes()[0].args[2], '{"success":true,"selected_strategy":"split"}');
        uloop.__exit(0, 0);
    });
    d.worker(job.id);
    let result = call("tune_progress", { id: job.id }).results[0];
    t.eq(result.success, false);
    t.contains(result.error, "did not return the selected Adaptive strategy");
    stub.restore();
});

t.test("failed core probes retain structured errors even with a nonzero exit code", () => {
    setup();
    let job = start();
    uloop.__on_run(() => {
        fs.writefile(uloop.__processes()[0].args[2], '{"success":false,"status":302,"error":"use final URL","error_kind":"redirect","stage":"redirect","redirect_url":"https://example.org/final"}');
        uloop.__exit(0, 1);
    });
    d.worker(job.id);
    let result = call("tune_progress", { id: job.id }).results[0];
    t.eq(result.success, false);
    t.eq(result.error, "use final URL");
    t.eq(result.error_kind, "redirect");
    t.eq(result.redirect_url, "https://example.org/final");
    stub.restore();
});

t.test("new probe modes and Host overrides require advertised support and remain bounded", () => {
    setup();
    for (let extra in [ { probe_mode: "unknown" }, { probe_mode: "adaptive", protocol: "quic" },
        { probe_mode: "adaptive", candidates: [ {}, {} ] }, { http_host: "example.org" },
        { sni: "example.org\n" }, { protocol: "http", target: "http://example.org/", http_host: "a/b" } ])
        t.eq(start(extra).success, false, sprintf("%J", extra));
    let caps = features.desync_capabilities();
    delete caps.probe_modes;
    delete caps.limits.max_candidates;
    delete caps.limits.sweep_max_attempts;
    features.desync_capabilities = () => caps;
    t.eq(start({ probe_mode: "adaptive" }).success, false);
    t.eq(start({ probe_mode: "sweep" }).success, false);
    t.eq(start({ protocol: "http", target: "http://example.org/", http_host: "example.org" }).success, false);
    t.eq(start({ repetitions: 4 }).success, false);
    t.eq(stub.command_lines(), []);
    t.eq(start().success, true, "legacy cores still accept fixed probes");
    stub.restore();
});

t.test("updated core limits allow 32 candidates and 5 repetitions including the Sweep baseline", () => {
    setup();
    let candidates = [];
    for (let i = 0; i < 33; i++) push(candidates, { preset: "split", auto_tune: false });
    t.eq(start({ candidates }).success, false);
    pop(candidates);
    let job = start({ probe_mode: "sweep", candidates, repetitions: 5 });
    t.eq(job.success, true, job.message);
    t.eq(job.total, 165);
    stub.restore();
});

t.test("cancellation before launch does not probe; cancellation while running terminates and waits for the child", () => {
    setup();
    let job = start();
    t.eq(call("tune_cancel", { id: job.id }).success, true);
    d.worker(job.id);
    t.eq(call("tune_progress", { id: job.id }).state, "cancelled");
    t.eq(uloop.__processes(), []);
    job = start();
    uloop.__on_run(() => {
        call("tune_cancel", { id: job.id });
        uloop.__fire("interval");
        t.eq(call("tune_progress", { id: job.id }).state, "running", "worker still owns child until exit");
        t.contains(stub.command_lines(), "kill -TERM 40000");
        uloop.__exit(0, 143);
    });
    d.worker(job.id);
    t.eq(call("tune_progress", { id: job.id }).state, "cancelled");
    t.eq(fs.glob(d.paths.jobs + "/" + job.id + "/*"), [ d.paths.jobs + "/" + job.id + "/job.json" ]);
    stub.restore();
});

t.test("a hung probe is terminated by a deadline and is recorded as a failure", () => {
    setup();
    let job = start();
    uloop.__on_run(() => {
        uloop.__fire("timer");
        t.contains(stub.command_lines(), "kill -TERM 40000");
        uloop.__exit(0, 137);
    });
    d.worker(job.id);
    let result = call("tune_progress", { id: job.id });
    t.eq([ result.state, result.results[0].success, result.results[0].error ], [ "completed", false, "Probe timed out" ]);
    stub.restore();
});

t.test("apply custom stages only the selected strategy in the caller session, never commits", () => {
    setup();
    ubus.__on("uci.get", { values: { ".type": "section", action: "desync" } });
    ubus.__on("uci.set", {});
    let result = call("apply_custom", { section: "dpi", options: { preset: "split", mode: "split", auto_tune: true, adaptive: { max_attempts: 2 } } }, "session");
    t.eq(result.success, true, result.message);
    t.eq(result.options, { preset: "custom", mode: "split", auto_tune: false });
    t.eq(result.apply_required, true);
    for (let request in ubus.__calls()) {
        t.eq(request.args.ubus_rpc_session, "session");
        t.ok(request.method != "commit" && request.method != "apply");
    }
    t.eq(length(ubus.__calls()), 2);
    t.eq(uci.__commits(), []);
    stub.restore();
});

t.test("diagnostics and cache clearing use only the active authenticated core API with encoded outbound identity", () => {
    setup();
    let api = require("singbox.clash_api");
    let original = api.request;
    let requests = [];
    api.request = (method, path, body) => {
        push(requests, { method, path, body });
        return { status: 200, body: '{"capability":"forkop-desync-v1","outbounds":{"DPI exit":{"entries":2,"current":"split","reason":"initial"}}}' };
    };
    let diagnostic = call("diagnostics", { section: "dpi" });
    t.eq(diagnostic.diagnostics.outbounds["DPI exit"].entries, 2);
    t.eq(call("clear_cache", { section: "dpi" }).cleared, true);
    t.eq(requests, [ { method: "GET", path: "/desync?outbound=DPI%20exit", body: "" }, { method: "DELETE", path: "/desync?outbound=DPI%20exit", body: "" } ]);
    api.request = original;
    t.eq(uci.__commits(), []);
    t.eq(stub.command_lines(), []);
    stub.restore();
});

t.test("draft diagnostics stay empty and scoped while cache clearing and invalid sections remain strict", () => {
    setup();
    fixture.seed({ settings: fixture.settings(), section: [ { ".name": "regular", action: "connection" } ] });
    let api = require("singbox.clash_api");
    let original = api.request;
    let requests = [];
    api.request = (method, path, body) => {
        push(requests, { method, path, body });
        return { status: 200, body: '{"outbounds":{"unrelated":{"entries":2}}}' };
    };
    let before = sprintf("%J", uci.__sections("forkop"));
    let diagnostic = call("diagnostics", { section: "draft_section" });
    t.eq(diagnostic.success, true, diagnostic.message);
    t.eq(diagnostic.diagnostics, { outbounds: {} });
    t.eq(call("clear_cache", { section: "draft_section" }).success, false);
    t.eq(call("diagnostics", { section: "../dpi" }).success, false);
    t.eq(call("clear_cache", { section: "../dpi" }).success, false);
    t.eq(call("diagnostics", { section: "settings" }).success, false, "an existing non-Desync section is not a draft");
    t.eq(call("diagnostics", { section: "regular" }).success, false, "a saved section with another action is not a draft");
    t.eq(requests, [], "neither draft diagnostics nor rejected clearing can query unrelated outbounds");
    t.eq(sprintf("%J", uci.__sections("forkop")), before);
    t.eq(uci.__commits(), []);
    api.request = original;
    stub.restore();
});

t.test("apply custom stages a session-created draft and validates the session section type and action", () => {
    setup();
    let before = sprintf("%J", uci.__sections("forkop"));
    ubus.__on("uci.get", { values: { ".type": "section", action: "desync" } });
    ubus.__on("uci.set", {});
    let result = call("apply_custom", { section: "draft_section", options: { preset: "split" } }, "session");
    t.eq(result.success, true, result.message);
    t.eq([ result.section, result.staged, result.apply_required ], [ "draft_section", true, true ]);
    t.eq(result.options, { preset: "custom", auto_tune: false });
    t.eq(ubus.__calls()[1].args.values.desync_options, sprintf("%J", result.options));
    for (let request in ubus.__calls()) {
        t.eq(request.args.section, "draft_section");
        t.eq(request.args.ubus_rpc_session, "session");
        t.ok(request.method != "commit" && request.method != "apply");
    }
    t.eq(sprintf("%J", uci.__sections("forkop")), before);
    t.eq(uci.__commits(), []);
    for (let current in [ null, { ".type": "section", action: "connection" }, { ".type": "settings", action: "desync" } ]) {
        ubus.__reset();
        ubus.__on("uci.get", { values: current });
        let refused = call("apply_custom", { section: "dpi", options: { preset: "split" } }, "session");
        t.eq(refused.success, false, sprintf("%J", current));
        t.eq(length(ubus.__calls()), 1, "reject before any session mutation");
    }
    ubus.__reset();
    t.eq(call("apply_custom", { section: "../draft", options: { preset: "split" } }, "session").success, false);
    t.eq(call("apply_custom", { section: "draft_section", options: { preset: "split" } }).success, false);
    t.eq(ubus.__calls(), []);
    stub.restore();
});

t.test("stale workers fail explicitly and their temporary files are removed", () => {
    setup();
    let job = start();
    let base = d.paths.jobs + "/" + job.id;
    let data = common.read_json_file(base + "/job.json");
    data.started_at -= 20;
    data.started_monotonic_ms -= 20000;
    data.pid = 99999999;
    fs.writefile(base + "/job.json", sprintf("%J", data));
    fs.writefile(base + "/options.json", "{}");
    let status = call("tune_progress", { id: job.id });
    t.eq(status.state, "failed");
    t.contains(status.error, "exited unexpectedly");
    t.eq(fs.glob(base + "/*"), [ base + "/job.json" ]);
    stub.restore();
});

t.test("default candidates exercise the requested protocol and resident RPC handlers keep their own method", () => {
    setup();
    t.eq(map(d.probe_request({ section: "dpi", target: "example.org:443", protocol: "quic" }).candidates, (o) => o.preset), [ "GT1", "GT2", "GT3", "GT4" ]);
    t.excludes(map(d.probe_request({ section: "dpi", target: "http://example.org?test", protocol: "http" }).candidates, (o) => o.preset), "tlsrec");
    let methods = require("service.state_service").object_methods();
    let capabilities = methods.desync_capabilities.call({ args: { payload: "{}", ubus_rpc_session: "session" } });
    t.eq(capabilities.available, true);
    let progress = methods.desync_tune_progress.call({ args: { payload: '{"id":"1-2-3"}' } });
    t.contains(progress.message, "job not found");
    stub.restore();
});

t.test("probes use the configured main DNS instead of Bootstrap or system FakeIP", () => {
    setup();
    let dns = require("singbox.dns");
    let path = dns.paths.network_resolv;
    dns.paths.network_resolv = stub.tmpdir() + "/resolv.conf.auto";
    fs.writefile(dns.paths.network_resolv, "nameserver 127.0.0.1\nnameserver 192.0.2.53\nnameserver 2001:db8::53\n");
    core_uci.set("forkop.settings.bootstrap_dns_server", [ "network", "https://1.1.1.1/dns-query" ]);
    core_uci.set("forkop.settings.dns_server", [ "https://8.8.8.8/dns-query", "tls://dns.example" ]);
    core_uci.commit("forkop");
    let job = start();
    t.eq(job.success, true, job.message);
    t.eq(job.dns_servers, [ "https://8.8.8.8:443/dns-query", "tls://dns.example:853" ]);
    t.eq(job.dns_bootstrap, [ "192.0.2.53", "2001:db8::53", "https://1.1.1.1/dns-query" ],
        "a numeric MAIN must not disable Bootstrap for named MAIN alternatives");
    dns.paths.network_resolv = path;
    stub.restore();
});

t.test("named main DNS keeps Bootstrap separate from the probe target resolvers", () => {
    setup();
    core_uci.set("forkop.settings.dns_server", [ "https://dns.example/dns-query" ]);
    core_uci.set("forkop.settings.bootstrap_dns_server", [ "192.0.2.53", "https://9.9.9.9/dns-query" ]);
    core_uci.commit("forkop");
    let job = start();
    t.eq(job.success, true, job.message);
    t.eq(job.dns_servers, [ "https://dns.example:443/dns-query" ]);
    t.eq(job.dns_bootstrap, [ "192.0.2.53", "https://9.9.9.9/dns-query" ]);
    uloop.__on_run(() => {
        let argv = uloop.__processes()[0].args;
        t.eq(argv[index(argv, "--dns-server") + 1], "https://dns.example:443/dns-query");
        t.eq(filter(argv, (arg, i) => i > 0 && argv[i - 1] == "--dns-bootstrap"),
            [ "192.0.2.53", "https://9.9.9.9/dns-query" ]);
        fs.writefile(argv[2], '{"success":true,"protocol":"tls"}');
        uloop.__exit(0, 0);
    });
    d.worker(job.id);
    t.eq(call("tune_progress", { id: job.id }).state, "completed");
    stub.restore();
});

t.test("a found preset retains its measured mode and UDP settings when copied to custom", () => {
    setup();
    let resolved = { preset: "GT2", mode: "none", udp_mode: "auto", udp_repeats: 2, udp_ttl: 3, udp_out_range: "1:2", udp_keep_socket: true, quic_desync: true, auto_tune: false };
    stub.commands([
        [ "/test/sing-box desync check", { stdout: sprintf("%J", resolved) } ],
        [ "/usr/bin/forkop desync_tune_worker", { status: 0 } ]
    ]);
    let job = start({ candidates: [ { preset: "GT2", auto_tune: false } ] });
    t.eq(job.success, true, job.message);
    t.eq(common.read_json_file(d.paths.jobs + "/" + job.id + "/job.json").candidates, [ resolved ]);
    ubus.__on("uci.get", { values: { ".type": "section", action: "desync" } });
    ubus.__on("uci.set", {});
    let applied = call("apply_custom", { section: "dpi", options: { preset: "GT2" } }, "session");
    t.eq(applied.success, true, applied.message);
    t.eq(applied.options, { ...resolved, preset: "custom" });
    stub.restore();
});

t.done();
