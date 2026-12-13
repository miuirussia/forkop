let t = require("t"), v = require("validation"), fixture = require("fixture");
let fs = require("fs"), repo = require("repo"), generator = require("singbox.generator"), sb = require("sbconfig");
let caps = json(fs.readfile(repo.path("tests/fixtures/desync_v2_capabilities.json")));
const CONTEXT = { sing_box_version: require("core.constants").SB_REQUIRED_VERSION, desync_capabilities: caps };
let dpi = { ".name": "dpi", label: "Desync", action: "desync", desync_options: '{"preset":"auto","fallback":"Backup"}' };
let backup = { ".name": "proxy", label: "Backup", action: "connection" };
function config(sections, links) {
    return { settings: fixture.settings(), section: sections ?? [ dpi, backup ],
        connection_link: links ?? fixture.links("proxy", [ "socks://example.org:1080#one" ]) };
}

t.test("a fallback section keeps the native outbound tag and the direct Desync socket", () => {
    let data = config();
    v.accepts(data, CONTEXT);
    fixture.seed(data);
    let generated = generator.build({ service_address: "192.168.1.1" });
    let outbound = sb.outbound(generated, "Desync");
    t.eq(outbound.fallback, "Backup");
    t.eq(outbound.detour, null);
    t.eq(outbound.routing_mark, require("singbox.constants").OUTBOUND_MARK);
    t.eq(sb.outbound(generated, "Backup").type, "selector");
});

t.test("fallback targets must exist, be enabled and carry traffic", () => {
    v.refuses(config([ dpi ]), "unavailable outbound 'Backup'", CONTEXT);
    v.refuses(config([ dpi, { ...backup, enabled: "0" } ]), "which is disabled", CONTEXT);
    v.refuses(config(null, []), "which has no servers", CONTEXT);
    v.refuses(config([ dpi, { ...backup, action: "block" } ], []), "whose action is 'block'", CONTEXT);
    v.refuses(config([ { ...dpi, desync_options: '{"fallback":"Desync"}' } ], []), "cannot point to its own section", CONTEXT);
});

t.test("fallback participates in direct and transitive cascade cycle checks", () => {
    v.refuses(config(null, fixture.links("proxy", [ "socks://example.org:1080#one" ], { detour_section: "dpi" })), "loops back", CONTEXT);
    let middle = { ".name": "middle", label: "Middle", action: "desync", desync_options: '{"fallback":"Backup"}' };
    let start = { ...dpi, desync_options: '{"fallback":"Middle"}' };
    v.accepts(config([ start, middle, backup ]), CONTEXT);
    v.refuses(config([ start, middle, backup ], fixture.links("proxy", [ "socks://example.org:1080#one" ], { detour_section: "dpi" })), "loops back", CONTEXT);
});

t.test("older core schemas reject fallback and disabled Desync sections are ignored", () => {
    let old = { ...caps, schema: { ...caps.schema, properties: { ...caps.schema.properties } } };
    delete old.schema.properties.fallback;
    v.refuses(config(), "fallback", { ...CONTEXT, desync_capabilities: old });
    v.accepts(config([ { ...dpi, enabled: "0" } ], []), CONTEXT);
});
t.done();
