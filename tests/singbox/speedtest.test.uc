let t = require("t");
let fixture = require("fixture");
let q = require("sbconfig");
let generator = require("singbox.generator");
let features = require("singbox.features");
let validation = require("validation");
features.speedtest_supported = () => true;
features.speedtest_concurrency_supported = () => true;
features.speedtest_traffic_limit_supported = () => true;

function data(extra) {
    return {
        settings: { dns_server: "1.1.1.1" },
        section: [ { ".name": "proxy", enabled: "1", action: "connection" } ],
        connection_link: fixture.links("proxy", [ "socks://127.0.0.1:1080#DE", "socks://127.0.0.1:1081#NL" ]),
        speedtest: [ { ".name": "speed", section: "proxy", name: "Download", ...(extra ?? {}) } ]
    };
}

function build(config) {
    fixture.seed(config);
    return generator.build({ service_address: "127.0.0.1" });
}

t.test("SpeedTest is a separate group with Cloudflare defaults", () => {
    let config = build(data());
    let speed = q.outbound(config, "proxy/Download");
    t.eq([ speed.type, speed.url, speed.interval, speed.timeout, speed.max_bytes, speed.tolerance_percent, speed.idle_timeout ],
        [ "speedtest", "https://speed.cloudflare.com/__down?bytes=4194304", "15m", "10s", 4194304, 20, "30m" ]);
    t.eq(speed.outbounds, [ "proxy/DE", "proxy/NL" ]);
    t.eq([ speed.tolerance, speed.expected_status, speed.concurrency, speed.max_total_bytes ], [ null, null, null, null ]);
    t.eq(q.outbound(config, "proxy").default, speed.tag);
});

t.test("SpeedTest filters manual members and provider members with independent settings", () => {
    let input = data({ testing_url: "https://proof.ovh.net/files/10Mb.dat", check_interval: "30m", idle_timeout: "1h",
        probe_timeout: "20s", probe_concurrency: "4", max_bytes: "1048576", tolerance: "0", server_filter_mode: "include", include_regex: "^DE" });
    input.subscription_url = [ { ".name": "sub", section: "proxy", url: "https://example.com/sub", tag: "Sub" } ];
    let speed = q.outbound(build(input), "proxy/Download");
    t.eq([ speed.outbounds, speed.providers ], [ [ "proxy/DE" ], [ "proxy/Sub" ] ]);
    t.contains(speed.include, "^DE");
    t.eq(speed.concurrency, 4);
    validation.accepts(input);
    t.eq([ speed.url, speed.interval, speed.timeout, speed.max_bytes, speed.tolerance_percent, speed.idle_timeout ],
        [ "https://proof.ovh.net/files/10Mb.dat", "30m", "20s", 1048576, 0, "1h" ]);
});

t.test("Fallback may include SpeedTest as one selected node", () => {
    let input = data();
    input.fallback_group = [ { ".name": "fallback", section: "proxy", name: "Failover" } ];
    input.fallback_level = [ { ".name": "level", group: "fallback", name: "Primary", server_filter_mode: "include", include_groups: [ "Download" ] } ];
    let config = build(input);
    t.eq(q.outbound(config, "proxy/Failover").groups[0].outbounds, [ "proxy/Download" ]);
    t.eq(q.outbound(config, "proxy").default, "proxy/Failover");
    validation.accepts(input);
});

t.test("validation rejects invalid limits and a missing core capability", () => {
    for (let options in [ { max_bytes: "16383" }, { max_bytes: "4194305" }, { tolerance: "101" },
        { probe_concurrency: "0" }, { probe_concurrency: "65" }, { probe_concurrency: "1.5" }, { probe_concurrency: "abc" },
        { max_total_bytes: "-1" }, { max_total_bytes: "16383" }, { max_total_bytes: "1.5" },
        { max_total_bytes: "abc" }, { max_total_bytes: "9007199254740992" },
        { check_interval: "29s" }, { probe_timeout: "61s" }, { check_interval: "1h", idle_timeout: "30m" } ])
        t.ok(validation.run(data(options)).error != null, sprintf("%J", options));
    features.speedtest_supported = () => false;
    validation.refuses(data(), "speedtest-v1");
    t.throws(() => build(data()), "speedtest-v1");
    features.speedtest_supported = () => true;
});

t.test("validation rejects round traffic limits that overflow integer parsing", () => {
    for (let limit in [ "18446744073709551616", "99999999999999999999999999999999999999999999" ])
        validation.refuses(data({ max_total_bytes: limit }), "Invalid Maximum traffic per round");
});

t.test("parallel SpeedTest requires a capable core while sequential tests stay compatible", () => {
    features.speedtest_concurrency_supported = () => false;
    validation.accepts(data({ probe_concurrency: "1" }));
    t.eq(q.outbound(build(data({ probe_concurrency: "1" })), "proxy/Download").concurrency, null);
    validation.refuses(data({ probe_concurrency: "2" }), "speedtest-concurrency-v1");
    t.throws(() => build(data({ probe_concurrency: "2" })), "speedtest-concurrency-v1");
    features.speedtest_concurrency_supported = () => true;
});

t.test("SpeedTest round traffic limit requires a capable core only when enabled", () => {
    for (let limit in [ "16384", "16777216", "9007199254740991" ]) {
        validation.accepts(data({ max_total_bytes: limit }));
        t.eq(q.outbound(build(data({ max_total_bytes: limit })), "proxy/Download").max_total_bytes, int(limit, 10));
    }
    features.speedtest_traffic_limit_supported = () => false;
    validation.accepts(data({ max_total_bytes: "0" }));
    t.eq(q.outbound(build(data({ max_total_bytes: "0" })), "proxy/Download").max_total_bytes, null);
    validation.refuses(data({ max_total_bytes: "16777216" }), "speedtest-traffic-limit-v1");
    t.throws(() => build(data({ max_total_bytes: "16777216" })), "speedtest-traffic-limit-v1");
    features.speedtest_traffic_limit_supported = () => true;
});

t.done();
