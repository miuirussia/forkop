let t = require("t"), fs = require("fs"), repo = require("repo"), stub = require("stub");
let features = require("singbox.features"), service = require("service.desync");
let caps = json(fs.readfile(repo.path("tests/fixtures/desync_capabilities.json")));
let editor = json(fs.readfile(repo.path("tests/fixtures/desync_editor.json")));
features.version = () => require("core.constants").SB_REQUIRED_VERSION;
features.desync_capabilities = () => caps;
features.desync_description = () => editor;
features.paths.binary = "/test/sing-box";

t.test("the editor receives the installed catalogue without a compiled copy", () => {
    let response = service.dispatch("desync_capabilities", "{}");
    t.eq(response.success, true);
    t.eq(response.available, true);
    t.eq(response.editor, editor);
    t.eq(response.capabilities.schema, caps.schema);
});
t.test("read-only validation delegates semantic rules and never writes UCI", () => {
    let uci = require("uci");
    stub.commands([[ "/test/sing-box desync check", { status: 1, stdout: "constraint added by the core" } ]]);
    let response = service.dispatch("desync_validate", '{"options":{"mode":"split","fake_tls_random":true}}');
    t.eq(response.success, false);
    t.contains(response.message, "constraint added by the core");
    t.eq(uci.__commits(), []);
    t.eq(length(stub.calls()), 1);
    stub.restore();
    stub.commands([[ "/test/sing-box desync check", { stdout: '{"mode":"split","auto_tune":false}' } ]]);
    response = service.dispatch("desync_validate", '{"options":{"mode":"split","auto_tune":false}}');
    t.eq(response.success, true);
    t.eq(response.options, { mode: "split", auto_tune: false });
    t.eq(uci.__commits(), []);
    stub.restore();
});
t.test("RPC validation shares generator defaults and preserves explicit overrides", () => {
    let d = require("config.desync");
    for (let input in [ {}, { mode: "split", adaptive: { max_attempts: 2 } },
        { preset: "", mode: "split", auto_tune: false, seqovl: 0 } ]) {
        let expanded = d.options({ desync_options: sprintf("%J", input) });
        stub.commands([[ "/test/sing-box desync check", (argv) => {
            t.eq(json(argv[3]), expanded);
            return { stdout: sprintf("%J", expanded) };
        } ]]);
        let reply = service.dispatch("desync_validate", sprintf("%J", { options: input }));
        t.eq(reply.success, true, reply.message);
        t.eq(reply.strategy, expanded);
        t.eq(reply.options, expanded);
        t.eq(require("uci").__commits(), []);
        stub.restore();
    }
});
t.test("raw imports use the core grammar before explicit JSON overrides", () => {
    let next = { ...caps, schema: { ...caps.schema, properties: { ...caps.schema.properties,
        http2_padding: { type: "integer", minimum: 0 } } },
        parameters: { ...caps.parameters, http2_padding: { supported: true, requirements: "" } } };
    features.desync_capabilities = () => next;
    let raw = "http2_padding=0 auto_tune=false";
    for (let source in [ raw, sprintf("%J", { strategy: raw, preset: "", http2_padding: 1, seqovl: 0 }) ]) {
        let json_input = substr(source, 0, 1) == "{";
        let parsed = json_input ? json(source) : { http2_padding: 0, auto_tune: false };
        let expanded = json_input ? { preset: "", http2_padding: 1, auto_tune: false, seqovl: 0 }
            : { preset: "auto", http2_padding: 0, auto_tune: false };
        stub.commands([
            [ "/test/sing-box desync import", (argv) => {
                t.ok(argv[3] == source || argv[3] == raw);
                return { stdout: sprintf("%J", argv[3] == source ? parsed : { http2_padding: 0, auto_tune: false }) };
            } ],
            [ "/test/sing-box desync check", (argv) => {
                t.eq(json(argv[3]), expanded);
                return { stdout: sprintf("%J", expanded) };
            } ]
        ]);
        let reply = service.dispatch("desync_validate", sprintf("%J", { source }));
        t.eq(reply.success, true, reply.message);
        t.eq(reply.strategy, expanded);
        stub.restore();
    }
    features.desync_capabilities = () => caps;
});
t.test("core syntax errors and invalid raw envelopes never reach check or mutate UCI", () => {
    stub.commands([[ "/test/sing-box desync import", { status: 1, stdout: "repeats must be an integer" } ]]);
    let reply = service.dispatch("desync_validate", '{"source":"repeats=1.0"}');
    t.eq(reply.success, false);
    t.contains(reply.message, "repeats must be an integer");
    t.eq(length(stub.calls()), 1);
    stub.restore();
    for (let request in [ { source: 1 }, { source: sprintf("%032769d", 0) },
        { source: "mode=split", options: {} } ]) {
        stub.commands([]);
        t.eq(service.dispatch("desync_validate", sprintf("%J", request)).success, false);
        t.eq(length(stub.calls()), 0);
        stub.restore();
    }
    t.eq(require("uci").__commits(), []);
});
t.done();
