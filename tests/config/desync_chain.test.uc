let t = require("t"), d = require("config.desync");
let fs = require("fs"), repo = require("repo");
let caps = json(fs.readfile(repo.path("tests/fixtures/desync_capabilities.json")));
let editor = json(fs.readfile(repo.path("tests/fixtures/desync_editor.json")));
t.test("every advertised recipe validates without a built-in profile catalogue", () => {
    for (let entry in editor.presets) {
        t.eq(d.validate({ preset: entry.name }, false, caps), { preset: entry.name });
        t.eq(d.validate(entry.options, false, caps), entry.options);
        let fixed = { ...entry.options, preset: "custom", auto_tune: false };
        delete fixed.adaptive;
        t.eq(d.options({ desync_options: sprintf("%J", fixed) }, caps), fixed);
    }
});
t.test("a new stage kind and fields are accepted from the next schema", () => {
    let item = { type: "object", properties: { kind: { type: "string", enum: [ "future" ] }, count: { type: "integer", maximum: 3 } }, required: [ "kind" ], additionalProperties: false };
    let schema = { ...caps.schema, properties: { ...caps.schema.properties, chain: { type: "array", items: item } } };
    t.eq(d.validate({ mode: "chain", chain: [{ kind: "future", count: 2 }] }, false, { ...caps, schema }), { mode: "chain", chain: [{ kind: "future", count: 2 }] });
    t.contains(t.throws(() => d.validate({ chain: [{ kind: "future", count: 4 }] }, false, { ...caps, schema })).message, "maximum");
});
t.done();
