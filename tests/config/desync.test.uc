let t = require("t");
let d = require("config.desync");
let v = require("validation");
let fixture = require("fixture");

const CONTEXT = { sing_box_version: "1.14.4-r30" };
function section(options) { return { ".name": "dpi", action: "desync", desync_options: sprintf("%J", options ?? {}) }; }

let fs = require("fs"), repo = require("repo"), stub = require("stub");
let caps = json(fs.readfile(repo.path("tests/fixtures/desync_capabilities.json")));
let features = require("singbox.features");
let core_capabilities = features.desync_capabilities;
t.test("the live schema rejects unknown strategy/socket fields and invalid portable types", () => {
    for (let options in [ { unknown: true }, { routing_mark: 1 }, { ttl: "3" }, { repeats: 17 }, { adaptive: { max_attempts: 9 } } ])
        t.contains(t.throws(() => d.validate(options, false, caps)).message, "Desync:");
    t.eq(d.validate({ mode: "split", auto_tune: false }, false, caps), { mode: "split", auto_tune: false });
    t.eq(d.options({}, caps), { preset: "auto" });
});
t.test("strategy parsing is delegated to the installed core before explicit overrides", () => {
    features.desync_capabilities = () => caps;
    let text = "mode=fake_split ttl=4 auto_tune=true seqovl=1";
    stub.commands([[ (argv) => argv[1] == "desync" && argv[2] == "import" && argv[3] == text,
        { stdout: '{"mode":"fake_split","ttl":4,"auto_tune":true,"seqovl":1}' } ]]);
    t.eq(d.options({ desync_options: sprintf("%J", { strategy: text, ttl: 8, auto_tune: false, seqovl: 0 }) }, caps),
        { preset: "auto", mode: "fake_split", ttl: 8, auto_tune: false, seqovl: 0 });
    t.contains(stub.command_lines()[0], "desync import");
    features.desync_capabilities = core_capabilities;
    stub.restore();
});
t.test("semantic and parser failures preserve the installed core's reason", () => {
    features.desync_capabilities = () => caps;
    stub.commands([[ (argv) => argv[1] == "desync", { status: 1, stdout: "new engine constraint" } ]]);
    t.contains(t.throws(() => d.check_core({ mode: "split" })).message, "new engine constraint");
    t.contains(t.throws(() => d.import_strategy("new_option=bad" )).message, "new engine constraint");
    features.desync_capabilities = core_capabilities;
    stub.restore();
});

t.test("Desync requires r30 and respects an authoritative capability refusal", () => {
    v.refuses({ section: [ section() ] }, "requires sing-box-forkop 1.14.4-r30", { sing_box_version: "1.14.4-r19" });
    v.accepts({ section: [ section() ] }, CONTEXT);
    v.refuses({ section: [ section() ] }, "does not advertise", { ...CONTEXT, desync_capabilities: { supported: false } });
    t.eq(d.support_problem("1.14.4-r30", json(require("fs").readfile(require("repo").path("tests/fixtures/desync_capabilities.json")))), "");
    v.refuses({ section: [ section() ] }, "does not advertise", { ...CONTEXT, desync_capabilities: null });
});

t.test("standalone Desync needs no server; links and subscriptions can use it as their direct exit", () => {
    let sections = [ section({ preset: "split", auto_tune: false }), { ".name": "proxy", action: "connection" } ];
    v.accepts({ section: sections, connection_link: fixture.links("proxy", [ "socks://example.org:1080#one" ], { detour_section: "dpi" }) }, CONTEXT);
    v.accepts({ section: sections, subscription_url: [ { ".name": "sub", section: "proxy", url: "https://example.org/sub", tag: "sub", detour_section: "dpi" } ] }, CONTEXT);
    v.accepts({ section: [ section() ], settings: { dns_detour_enabled: "1", dns_detour_section: "dpi" } }, CONTEXT);
    v.accepts({ section: [ section() ], settings: { download_lists_via_proxy: "1", download_lists_via_proxy_section: "dpi" } }, CONTEXT);
});

t.test("Desync cannot wrap another socket or contain a cascade; disabled sections are ignored", () => {
    v.refuses({ section: [ section() ], connection_link: fixture.links("dpi", [ "socks://example.org:1080#one" ]) }, "cannot contain connection sources or cascades", CONTEXT);
    v.refuses({ section: [ { ...section(), detour_section: "other" } ] }, "cannot contain connection sources or cascades", CONTEXT);
    v.refuses({ section: [ section(), { ".name": "source", action: "connection" } ],
        tunnel: [ { ".name": "tun", section: "source", kind: "ssh", name: "SSH", detour_section: "dpi" } ] }, "only connection links and subscriptions", CONTEXT);
    v.accepts({ section: [ { ...section({ unknown: true }), enabled: "0" } ] });
});

t.done();
