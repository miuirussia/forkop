let t = require("t");
let fixture = require("fixture");
let service = require("service.warp_find_junk");
let cli = require("service.cli");
let stub = require("stub");
let api = require("singbox.clash_api");

function setup(kind, enabled) {
    fixture.seed({ settings: fixture.settings(),
        section: [ { ".name": "vpn", enabled: enabled ?? "1", action: "connection" } ],
        tunnel: [ { ".name": "warp", kind: kind ?? "warp", section: "vpn", name: "My WARP" } ] });
}

t.test("the page can only control a saved enabled WARP tunnel with bounded JSON", () => {
    let real_exchange = api.exchange, real_controller = api.controller, calls = [];
    api.controller = () => ({ endpoint: "127.0.0.1:9090", secret: "local" });
    api.exchange = (controller, method, path, options) => {
        push(calls, { method, path, body: options.body, seconds: options.seconds });
        return { status: 200, body: '{"running":false,"attempts":[],"run_id":"one"}' };
    };
    setup();
    service.request("warp", "start", '{"profile":"dns"}');
    service.request("warp", "status", "");
    service.request("warp", "stop", '{"run_id":"one"}');
    t.eq(map(calls, (c) => [ c.method, c.path, c.seconds ]), [
        [ "POST", "/warp/vpn%2FMy%20WARP/find-junk", 6 ],
        [ "GET", "/warp/vpn%2FMy%20WARP/find-junk", 6 ],
        [ "DELETE", "/warp/vpn%2FMy%20WARP/find-junk", 6 ]
    ]);
    for (let request in [ [ "../warp", "status", "" ], [ "missing", "status", "" ],
        [ "warp", "other", "" ], [ "warp", "start", "[]" ], [ "warp", "start", "bad" ],
        [ "warp", "status", "{}" ], [ "warp", "start", join("", map(range(0, 4097), () => "x")) ] ])
        t.throws(() => service.request(...request));
    setup("wireguard");
    t.throws(() => service.request("warp", "status", ""));
    setup("warp", "0");
    t.throws(() => service.request("warp", "status", ""));
    t.eq(length(calls), 3, "invalid requests never reach the controller");
    api.exchange = real_exchange;
    api.controller = real_controller;
});

t.test("old cores, busy scans and invalid replies produce readable CLI errors", () => {
    setup();
    let real_exchange = api.exchange, real_controller = api.controller;
    api.controller = () => ({ endpoint: "127.0.0.1:9090", secret: "local" });
    for (let response in [ null, { status: 404 }, { status: 409 }, { status: 500 },
        { status: 200, body: "{}" }, { status: 200, body: "invalid" } ]) {
        api.exchange = () => response;
        let result = stub.capture(() => cli.main([ "warp_find_junk", "warp", "status" ], "/lib"));
        t.eq(result.result, 1);
        t.eq(json(result.stdout).success, false);
        t.ok(length(json(result.stdout).message) > 0);
    }
    api.exchange = () => ({ status: 200, body: '{"running":false,"attempts":[]}' });
    let good = stub.capture(() => cli.main([ "warp_find_junk", "warp", "status" ], "/lib"));
    t.eq([ good.result, json(good.stdout).success, json(good.stdout).attempts ], [ 0, true, [] ]);
    api.exchange = real_exchange;
    api.controller = real_controller;
});
