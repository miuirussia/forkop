let t = require("t"), fs = require("fs"), repo = require("repo"), fixture = require("fixture");
let features = require("singbox.features"), d = require("service.desync"), api = require("singbox.clash_api");
let caps = json(fs.readfile(repo.path("tests/fixtures/desync_v2_capabilities.json")));
features.version = () => require("core.constants").SB_REQUIRED_VERSION;
features.desync_capabilities = () => caps;
function call(request) { return d.dispatch("desync_control", sprintf("%J", request)); }

t.test("v2 capabilities and schema accept real TCP/UDP programs and reject old fields", () => {
    t.eq(features.desync_capabilities_supported(caps), true);
    let strategy = require("config.desync");
    t.eq(strategy.validate({ profiles: [], auto_tune: false }, false, caps), { profiles: [], auto_tune: false });
    t.throws(() => strategy.validate({ mode: "split" }, false, caps));
    t.throws(() => strategy.validate({ socket: { wscale: 15 } }, false, caps));
    t.eq(strategy.validate({ adaptive: { udp: false, relearn: false, verify_bytes: 1024 }, socket: { wscale: 0 } }, false, caps).socket.wscale, 0);
});
t.test("learning controls use the saved section outbound and preserve the selected transport", () => {
    fixture.seed({ section: [{ ".name": "dpi", action: "desync", label: "DPI exit" }] });
    let requests = [];
    api.request = (method, path, body) => { push(requests, [method, path, json(body)]); return { status: 200, body: '{"success":true}' }; };
    let request = { section: "dpi", action: "pin", network: "udp", host: "example.org:443", strategy: "v2:123" };
    t.eq(call(request).success, true);
    t.eq(requests, [["POST", "/desync/pin", { outbound: "DPI exit", host: "example.org:443", network: "udp", strategy: "v2:123" }]]);
    for (let extra in [{section:"missing"}, {action:"clear"}, {network:"ip"}, {host:"bad\nhost"}, {strategy:""}])
        t.eq(call({ ...request, ...extra }).success, false);
    t.eq(length(requests), 1, "invalid controls never reach the core");
    api.request = () => ({ status: 400, body: "unknown strategy" });
    t.contains(call(request).message, "unknown strategy");
});
t.test("isolated probes reject fallback outbounds before starting", () => {
    let request = { section: "dpi", target: "example.org:443", protocol: "tls", probe_mode: "adaptive",
        candidates: [{ preset: "auto", fallback: "Backup" }] };
    t.contains(t.throws(() => d.probe_request(request)).message, "cannot use a fallback outbound");
});
t.test("applying a fixed strategy drops adaptive fallback before core validation", () => {
    let stub = require("stub"), bus = require("ubus");
    bus.__reset();
    bus.__on("uci.get", { values: { ".type": "section", action: "desync" } });
    bus.__on("uci.set", {});
    stub.commands([[ (argv) => argv[1] == "desync" && argv[2] == "check", (argv) => {
        let value = json(argv[3]);
        t.eq(value.fallback, null);
        t.eq(value.adaptive, null);
        t.eq(value.auto_tune, false);
        return { stdout: argv[3] };
    } ]]);
    let reply = d.dispatch("desync_apply_custom", sprintf("%J", { section: "dpi",
        options: { profiles: [], auto_tune: true, fallback: "Backup", adaptive: { udp: false } } }), "session");
    t.eq(reply.success, true, reply.message);
    t.eq(reply.options, { profiles: [], auto_tune: false });
    t.eq(reply.staged, true);
    stub.restore();
    bus.__reset();
});
t.test("transfer checks require advertised support and fit the byte budget", () => {
    let request = { section: "dpi", target: "https://example.org/large", protocol: "http", candidates: [{preset:"split",auto_tune:false}], verify_bytes: 32768, max_bytes:65536 };
    t.eq(d.probe_request(request).verify_bytes, 32768);
    for (let extra in [{verify_bytes:65537}, {verify_bytes:-1}, {verify_bytes:1.5}, {target:"example.org:443",protocol:"quic"}])
        t.throws(() => d.probe_request({...request,...extra}));
    features.desync_capabilities = () => ({...caps,probe_modes:["single"]});
    t.throws(() => d.probe_request(request));
});
t.done();
