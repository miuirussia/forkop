let t = require("t");
let d = require("config.desync");
let fs = require("fs"), repo = require("repo"), stub = require("stub");
let caps = json(fs.readfile(repo.path("tests/fixtures/desync_capabilities.json")));
let features = require("singbox.features");
let contract = json(fs.readfile(repo.path("tests/fixtures/desync_extensions.json")));
t.test("recorded extensions retain portable fields through UCI and interchange", () => {
    let core_capabilities = features.desync_capabilities;
    features.desync_capabilities = () => caps;
    for (let options in contract.accepted) {
        t.eq(d.validate(options, false, caps), options);
        t.eq(d.options({ desync_options: sprintf("%J", options) }, caps), { preset: "auto", ...options });
        stub.commands([[ (argv) => argv[1] == "desync" && argv[2] == "import", { stdout: sprintf("%J", options) } ]]);
        t.eq(d.import_strategy(d.export_strategy(options)), options);
        stub.restore();
    }
    features.desync_capabilities = core_capabilities;
});
t.test("new fields and nested keys use an additive core schema", () => {
    let schema = { ...caps.schema, properties: { ...caps.schema.properties, future: {
        type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 3 } }, additionalProperties: false
    } } };
    let next = { ...caps, schema };
    t.eq(d.validate({ future: { count: 2 } }, false, next), { future: { count: 2 } });
    t.contains(t.throws(() => d.validate({ future: { count: 4 } }, false, next)).message, "maximum");
    t.contains(t.throws(() => d.validate({ future: { unknown: true } }, false, next)).message, "unknown");
});
t.test("future union types validate without option-specific rules", () => {
    let schema = { ...caps.schema, properties: { ...caps.schema.properties, future_union: {
        oneOf: [{ type: "string", enum: [ "default" ] }, { type: "array", items: { type: "integer" } }]
    } } };
    t.eq(d.validate({ future_union: "default" }, false, { ...caps, schema }), { future_union: "default" });
    t.eq(d.validate({ future_union: [0, 2] }, false, { ...caps, schema }), { future_union: [0, 2] });
    t.contains(t.throws(() => d.validate({ future_union: [false] }, false, { ...caps, schema })).message, "invalid");
});
t.done();
