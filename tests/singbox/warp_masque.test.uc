let t = require("t");
let fixture = require("fixture");
let v = require("validation");
let generator = require("singbox.generator");
let connections = require("config.connections");
let autopilot = require("config.warp_autopilot");

const KEY = "MHcCAQEEIJOGZczLpXTvOtJwf5sXEiT7o31q9oT+tuDf/29Dxhu7oAoGCCqGSM49AwEHoUQDQgAEgMdSOYlPZHsl2ARwe8lM8ANzxffIEEmwcezHLfwSkAoR+/ZHLf85Qx9HLnlZhQBkff6srLC4v8MtZ2KQtlDAvg==";

function config(extra) {
    return {
        settings: { dns_server: [ "1.1.1.1" ], bootstrap_dns_server: [ "1.1.1.1" ], service_listen_address: "127.0.0.1" },
        section: [ { ".name": "main", enabled: "1", action: "connection" } ],
        tunnel: [ { ".name": "warp", section: "main", kind: "warp", name: "WARP",
            warp_protocol: "masque", warp_profile_id: "device-id", warp_profile_auth_token: "token", warp_profile_private_key: KEY,
            wireguard_mode: "kernel", warp_keepalive: "invalid", amnezia_jc: "-1", warp_autopilot: "1", ...(extra ?? {}) } ]
    };
}

t.test("WARP MASQUE reaches the core without stale WireGuard options", () => {
    for (let version in [ "2", "3" ]) {
        let data = config({ warp_masque_version: version });
        v.accepts(data);
        fixture.seed(data);
        let built = generator.build({ service_address: "127.0.0.1" });
        t.eq(built.endpoints[0], { type: "warp", tag: "main/WARP", masque: { version: int(version) },
            profile: { id: "device-id", auth_token: "token", private_key: KEY } });
        t.eq(autopilot.enabled(data.tunnel[0]), false);
    }
});

t.test("MASQUE requires its own profile and a supported transport", () => {
    v.refuses(config({ warp_profile_private_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }), "needs a MASQUE profile");
    v.refuses(config({ warp_masque_version: "1" }), "invalid MASQUE transport");
    v.refuses(config({ warp_masque_version: "2junk" }), "invalid MASQUE transport");
    v.refuses(config({ warp_protocol: "other" }), "invalid WARP protocol");
    v.refuses(config({ warp_profile_id: "" }), "incomplete WARP profile");
});

t.test("MASQUE retains endpoint overrides and profile request routes", () => {
    let data = config({ warp_address: "162.159.198.3", warp_port: "8443" });
    data.settings.warp_profiles_via_proxy = "1";
    data.settings.warp_profiles_via_proxy_section = "proxy";
    push(data.section, { ".name": "proxy", enabled: "1", action: "connection", proxy: [ "socks://127.0.0.1:1080" ] });
    fixture.seed(data);
    let built = generator.build({ service_address: "127.0.0.1" });
    t.eq(built.endpoints[0].address, "162.159.198.3");
    t.eq(built.endpoints[0].port, 8443);
    t.eq(built.endpoints[0].profile.detour, "proxy");
});

t.test("existing WARP tunnels remain WireGuard by default", () => {
    let endpoint = connections.tunnel_endpoint({ kind: "warp", warp_kernel: "1", warp_keepalive: "25", amnezia_jc: "3" });
    t.eq(endpoint.kernel, true);
    t.eq(endpoint.persistent_keepalive_interval, 25);
    t.eq(endpoint.amnezia.jc, 3);
    t.eq(endpoint.masque, null);
});

t.test("MASQUE requires its advertised capability and HTTP/3 alone needs QUIC", () => {
    let tags = [ "with_clash_api", "with_wireguard", "with_gvisor" ];
    v.accepts(config({ warp_masque_version: "2" }), { core_tags: tags, warp_masque: true });
    v.refuses(config({ warp_masque_version: "2" }), "warp-masque-v1", { core_tags: tags, warp_masque: false });
    v.refuses(config(), "built without with_quic", { core_tags: tags, warp_masque: true });
    v.accepts(config(), { core_tags: [ ...tags, "with_quic" ], warp_masque: true });
});

t.test("MASQUE rejects corruption in every SEC1 structure field", () => {
    let decoded = b64dec(KEY);
    for (let offset in [ 0, 1, 2, 3, 4, 5, 6, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56 ]) {
        let corrupted = substr(decoded, 0, offset) + chr(ord(decoded, offset) ^ 1) + substr(decoded, offset + 1);
        v.refuses(config({ warp_profile_private_key: b64enc(corrupted) }), "needs a MASQUE profile");
    }
    for (let corrupted in [ substr(decoded, 0, 120), decoded + chr(0) ])
        v.refuses(config({ warp_profile_private_key: b64enc(corrupted) }), "needs a MASQUE profile");
});

function scalar_boundary_test(boundary) {
    return () => {
        let decoded = b64dec(KEY);
        let candidate = b64enc(substr(decoded, 0, 7) + hexdec(boundary[1]) + substr(decoded, 39));
        if (boundary[2])
            v.accepts(config({ warp_profile_private_key: candidate }));
        else
            v.refuses(config({ warp_profile_private_key: candidate }), "needs a MASQUE profile");
    };
}

for (let boundary in [
    [ "zero", "0000000000000000000000000000000000000000000000000000000000000000", false ],
    [ "all-ff", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", false ],
    [ "order", "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", false ],
    [ "order minus one", "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632550", true ],
    [ "one", "0000000000000000000000000000000000000000000000000000000000000001", true ]
]) {
    t.test("MASQUE validates the P-256 scalar boundary: " + boundary[0], scalar_boundary_test(boundary));
}

t.done();
