// What the installed sing-box was built with, from the Tags line of `sing-box version`. Every
// Forkop function that needs a build tag is listed here, and nothing else in Forkop names a tag.
// Read from the binary, never the package, and kept while the file stays the same.

let fs = require("fs");
let exec = require("core.exec");
let url = require("core.url");
let singbox_constants = require("singbox.constants");
let core_version = require("core.version");
const DESYNC_REQUIRED_VERSION = require("core.constants").SB_REQUIRED_VERSION;

let paths = {
    binary: "/usr/bin/sing-box"
};

// The dashboard, groups, latency tests and the nft subnet sync all need the Clash API.
const REQUIRED = "clash_api";

// The tunnels Forkop runs on gVisor's network stack.
const GVISOR_TAGS = [ "with_wireguard", "with_openvpn", "with_openconnect", "with_tailscale" ];

const FEATURES = {
    clash_api: { name: "the Clash API", tags: [ "with_clash_api" ] },
    wireguard: { name: "WireGuard, AmneziaWG and WARP", tags: [ "with_wireguard", "with_gvisor" ] },
    utls: { name: "uTLS and Reality", tags: [ "with_utls" ] },
    quic: { name: "QUIC", tags: [ "with_quic" ] },
    openvpn: { name: "OpenVPN", tags: [ "with_openvpn", "with_gvisor" ] },
    tailscale: { name: "Tailscale", tags: [ "with_tailscale", "with_gvisor" ] },
    naive: { name: "NaiveProxy", tags: [ "with_naive" ] },
    trusttunnel: { name: "TrustTunnel", tags: [ "with_trusttunnel" ] },
    openconnect: { name: "OpenConnect", tags: [ "with_openconnect", "with_gvisor" ] },
    vmess: { name: "VMess", tags: [ "with_vmess" ] },
    snell: { name: "Snell", tags: [ "with_snell" ] },
    ssh: { name: "SSH", tags: [ "with_ssh" ] },
    shadowtls: { name: "ShadowTLS", tags: [ "with_shadowtls" ] },
    tor: { name: "Tor", tags: [ "with_tor" ] },
    anytls: { name: "AnyTLS", tags: [ "with_anytls" ] },
    mieru: { name: "mieru", tags: [ "with_mieru" ] },
    desync: { name: "Desync", tags: [] }
};

const OUTBOUND_TYPES = {
    hysteria: "quic", hysteria2: "quic", tuic: "quic",
    naive: "naive", trusttunnel: "trusttunnel",
    vmess: "vmess", snell: "snell", ssh: "ssh", shadowtls: "shadowtls", tor: "tor",
    anytls: "anytls", mieru: "mieru", desync: "desync"
};
const INBOUND_TYPES = {
    hysteria: "quic", hysteria2: "quic", tuic: "quic",
    naive: "naive", trusttunnel: "trusttunnel",
    vmess: "vmess", snell: "snell", shadowtls: "shadowtls", anytls: "anytls", mieru: "mieru"
};
const ENDPOINT_TYPES = {
    phobos: "wireguard", wireguard: "wireguard", amneziawg: "wireguard", warp: "wireguard",
    tailscale: "tailscale", "openvpn-client": "openvpn", "openvpn-server": "openvpn",
    openconnect: "openconnect"
};

let known = { signature: null, tags: null, version: "", capabilities: [] };
let desync_known = { signature: null, value: null };

function signature(stat) {
    return sprintf("%d:%d:%d", stat.inode, stat.size, stat.mtime);
}

function parse_tags(text) {
    for (let line in split(text ?? "", "\n")) {
        let matched = match(trim(line), /^Tags:[ \t]*(.*)$/);
        if (matched)
            return filter(map(split(matched[1], ","), (tag) => trim(tag)), (tag) => tag != "");
    }
    return [];
}

function parse_capabilities(text) {
    for (let line in split(text ?? "", "\n")) {
        let matched = match(trim(line), /^Capabilities:[ \t]*(.*)$/);
        if (matched) return filter(split(matched[1], " "), (value) => value != "");
    }
    return [];
}


function parse_version(text) {
    for (let line in split(text ?? "", "\n")) {
        let matched = match(trim(line), /^sing-box version[ \t]+(.+)$/);
        if (matched)
            return trim(matched[1]);
    }
    return "";
}

// What the installed core says of itself, { tags, version }, or null when there is no core to ask.
function report_of_binary() {
    let stat = fs.stat(paths.binary);
    if (stat == null)
        return null;
    if (known.signature == signature(stat))
        return known;

    let text = exec.output([ paths.binary, "version" ]);
    if (text == null || index(text, "sing-box version") < 0)
        return null;
    known = { signature: signature(stat), tags: parse_tags(text), version: parse_version(text), capabilities: parse_capabilities(text) };
    return known;
}

function speedtest_supported() {
    let report = report_of_binary();
    return report != null && index(report.capabilities ?? [], "speedtest-v1") >= 0;
}

function warp_autopilot_supported() {
    let report = report_of_binary();
    return report != null && index(report.capabilities ?? [], "warp-autopilot-v1") >= 0;
}

function warp_find_junk_supported() {
    let report = report_of_binary();
    return report != null && index(report.capabilities ?? [], "warp-find-junk-v1") >= 0;
}

function warp_masque_supported() {
    let report = report_of_binary();
    return report != null && index(report.capabilities ?? [], "warp-masque-v1") >= 0;
}

function speedtest_concurrency_supported() {
    let report = report_of_binary();
    return report != null && index(report.capabilities ?? [], "speedtest-concurrency-v1") >= 0;
}

function speedtest_traffic_limit_supported() {
    let report = report_of_binary();
    return report != null && index(report.capabilities ?? [], "speedtest-traffic-limit-v1") >= 0;
}

// The tags of the installed core, or null when there is no core to ask.
function tags() {
    return report_of_binary()?.tags;
}

// The version the installed core reports, "" when there is no core to ask.
function version() {
    return report_of_binary()?.version ?? "";
}

function desync_version_supported(current) {
    return require("core.packages").forkop_core_version(current) != "" &&
        core_version.version_at_least(current, DESYNC_REQUIRED_VERSION);
}

// The current core must implement this CLI and advertise the strategy contract.
function desync_capabilities() {
    let report = report_of_binary();
    if (report == null || !desync_version_supported(report.version)) return null;
    if (desync_known.signature == report.signature) return desync_known.value;
    let result = exec.capture([ paths.binary, "desync", "capabilities" ]);
    let value = null;
    if (result.status == 0) {
        try { value = json(result.stdout); } catch (e) { value = {}; }
        if (type(value) != "object") value = {};
    }
    desync_known = { signature: report.signature, value };
    return value;
}

function desync_capabilities_supported(caps) {
    function names(value) {
        if (type(value) != "array" || !length(value)) return false;
        let seen = {};
        for (let name in value) {
            if (type(name) != "string" || name == "" || seen[name]) return false;
            seen[name] = true;
        }
        return true;
    }
    function matrix(value, expected) {
        if (type(value) != "object") return false;
        for (let key in expected)
            if (type(value[key]) != "object" || type(value[key].supported) != "bool" || type(value[key].requirements) != "string") return false;
        return true;
    }
    if (type(caps) == "object" && caps.capability == "forkop-desync-v2" &&
        caps.version === 2 && caps.editor_version === 2 && caps.supported === true &&
        caps.active_api == "/desync" && names(caps.presets) && names(caps.protocols) &&
        type(caps.platform) == "string" && match(caps.platform, /^[a-z0-9]+$/) != null &&
        caps.schema?.type == "object" && type(caps.schema.properties) == "object" &&
        caps.schema.properties.profiles != null && caps.schema.additionalProperties === false) return true;
    return type(caps) == "object" && caps.capability == "forkop-desync-v1" &&
        caps.version === 1 && caps.editor_version === 1 && caps.supported === true &&
        type(caps.platform) == "string" && match(caps.platform, /^[a-z0-9]+$/) != null &&
        caps.active_api == "/desync" && names(caps.modes) && names(caps.presets) && names(caps.protocols) &&
        type(caps.schema) == "object" && caps.schema.type == "object" &&
        type(caps.schema.properties) == "object" && length(caps.schema.properties) > 0 && caps.schema.additionalProperties === false &&
        matrix(caps.parameters, keys(caps.schema.properties)) && matrix(caps.mode_support, caps.modes);
}

// Preset recipes are fetched only for the editor, not the dashboard or startup report.
let desync_editor_known = { signature: null, value: null };
function desync_description() {
    let report = report_of_binary();
    let caps = desync_capabilities();
    if (report == null || !desync_capabilities_supported(caps)) return null;
    if (desync_editor_known.signature == report.signature) return desync_editor_known.value;
    let result = exec.capture([ paths.binary, "desync", "describe" ]), value = null;
    if (result.status == 0) {
        try { value = json(result.stdout); } catch (e) {}
        if (type(value) != "object" || value.version !== caps.editor_version || type(value.presets) != "array" ||
            length(value.presets) != length(caps.presets)) return null;
        let seen = {};
        for (let entry in value.presets) {
            if (type(entry) != "object" || type(entry.name) != "string" ||
                index(caps.presets, entry.name) < 0 || seen[entry.name] ||
                type(entry.title) != "string" || entry.title == "" || type(entry.options) != "object" ||
                (entry.family != null && type(entry.family) != "int")) return null;
            seen[entry.name] = true;
        }
    }
    // A transient command or decoding failure must not poison this binary's cache.
    if (value == null) return null;
    desync_editor_known = { signature: report.signature, value };
    return value;
}

// The tags a feature needs that the given set, or the installed core, lacks.
function missing_tags(feature, present) {
    let have = {};
    for (let tag in present ?? tags() ?? [])
        have[tag] = true;
    return filter(FEATURES[feature]?.tags ?? [], (tag) => !have[tag]);
}

function available(feature, present) {
    if (feature == "desync") {
        let caps = desync_capabilities();
        return desync_version_supported(version()) &&
            desync_capabilities_supported(caps);
    }
    present ??= tags();
    return FEATURES[feature] != null && present != null && length(missing_tags(feature, present)) == 0;
}

// Why a feature cannot be used with the given tags, or "" when it can.
function unavailable_reason(feature, present) {
    present ??= tags();
    if (available(feature, present))
        return "";
    if (present == null)
        return "sing-box is not installed";
    if (feature == "desync") return "Desync requires sing-box-forkop " + DESYNC_REQUIRED_VERSION + " with forkop-desync-v1 support";
    return "this sing-box build lacks " + FEATURES[feature].name + " (built without " + join(", ", missing_tags(feature, present)) + ")";
}

// Why Forkop cannot run on a core built with the given tags, or "" when it can.
function core_problem(present) {
    present ??= tags();
    if (present == null)
        return "Failed to read the tags sing-box was built with from 'sing-box version'. Reinstall sing-box-forkop";
    if (!available(REQUIRED, present))
        return "sing-box was built without with_clash_api. Forkop runs its dashboard, groups, latency tests and subnet sync through the Clash API and cannot start without it. Install a sing-box-forkop package or a core built with with_clash_api";
    if (index(present, "with_gvisor") < 0) {
        let stranded = filter(GVISOR_TAGS, (tag) => index(present, tag) >= 0);
        if (length(stranded) > 0)
            return "sing-box was built with " + join(", ", stranded) + " but without with_gvisor, the network stack Forkop runs these tunnels on. Install a sing-box-forkop package or a core built with with_gvisor";
    }
    return "";
}

function type_feature(kind, type_name) {
    let table = kind == "inbound" ? INBOUND_TYPES : kind == "endpoint" ? ENDPOINT_TYPES : OUTBOUND_TYPES;
    return table[lc(trim("" + (type_name ?? "")))] ?? "";
}

function link_query(link) {
    let start = index(link, "?");
    if (start < 0)
        return {};
    let text = substr(link, start + 1);
    let hash = index(text, "#");
    if (hash >= 0)
        text = substr(text, 0, hash);
    let result = {};
    for (let pair in split(text, "&")) {
        let equals = index(pair, "=");
        let key = lc(equals < 0 ? pair : substr(pair, 0, equals));
        if (key != "" && result[key] == null)
            result[key] = equals < 0 ? "" : substr(pair, equals + 1);
    }
    return result;
}

// A VMess link is either the base64 JSON v2rayN writes or a URL with a query.
function vmess_payload(link) {
    let body = substr(link, index(link, "://") + 3);
    let hash = index(body, "#");
    if (hash >= 0)
        body = substr(body, 0, hash);
    body = replace(replace(body, /-/g, "+"), /_/g, "/");
    while (length(body) % 4 != 0)
        body += "=";
    let decoded = b64dec(body);
    if (decoded == null)
        return null;
    try {
        let payload = json(decoded);
        return type(payload) == "object" ? payload : null;
    }
    catch (e) {
        return null;
    }
}

// Types the core always dials over TLS, so a fingerprint in their link counts
// without a security parameter.
const ALWAYS_TLS_TYPES = { trojan: true, tuic: true, hysteria: true, hysteria2: true, anytls: true };

// A fingerprint on a TLS link, or Reality, which always sends one; the rules are the core's
// link parser.
function link_uses_utls(scheme, type_name, link) {
    if (type_name == "vmess") {
        let payload = vmess_payload(link);
        if (payload != null) {
            let tls = lc("" + (payload.tls ?? ""));
            return (tls == "tls" || tls == "1" || tls == "true" || payload.net == "h2") && ("" + (payload.fp ?? "")) != "";
        }
    }
    let query = link_query(link);
    let security = lc(query.security ?? "");
    if (security == "reality" || (query.pbk ?? "") != "")
        return true;
    let tls = ALWAYS_TLS_TYPES[type_name] || security == "tls" || security == "xtls";
    return tls && ((query.fp ?? "") != "" || (query["client-fingerprint"] ?? "") != "");
}

function query_value(value) {
    return trim(url.percent_decode(value ?? ""));
}

// The core runs XHTTP over HTTP/3, as Xray does, when TLS other than Reality offers h3 alone; the
// parameters are Xray's, as the core's link parser reads them.
function uses_xhttp_http3(type_name, link) {
    if ((type_name != "vless" && type_name != "vmess" && type_name != "trojan") ||
        (type_name == "vmess" && vmess_payload(link) != null))
        return false;
    let query = link_query(link);
    let transport = query_value(query.type) || query_value(query.net);
    let security = lc(query_value(query.security));
    let reality = security == "reality" || (query.pbk ?? "") != "";
    let alpn = filter(map(split(query_value(query.alpn), ","), (item) => trim(item)), (item) => item != "");
    return (transport == "xhttp" || transport == "splithttp") &&
        (type_name == "trojan" || security == "tls" || security == "xtls") && !reality &&
        length(alpn) == 1 && alpn[0] == "h3";
}

function link_type(link) {
    let separator = index(link, "://");
    return singbox_constants.LINK_SCHEME_OUTBOUND_TYPES[separator > 0 ? lc(substr(link, 0, separator)) : ""] ?? "";
}

function link_uses_xhttp_http3(link) {
    link = trim("" + (link ?? ""));
    return uses_xhttp_http3(link_type(link), link);
}

// The features a share link needs from the core that will parse it.
function link_features(link) {
    link = trim("" + (link ?? ""));
    let separator = index(link, "://");
    let scheme = separator > 0 ? lc(substr(link, 0, separator)) : "";
    let type_name = link_type(link);
    if (scheme == "phobos") return [ "wireguard" ];
    let result = [];
    let feature = type_feature("outbound", type_name);
    if (feature != "")
        push(result, feature);
    if (uses_xhttp_http3(type_name, link))
        push(result, "quic");
    if (link_uses_utls(scheme, type_name, link))
        push(result, "utls");
    return result;
}

// Each feature with the tags that make it, and which types need which feature; unknown without
// a core to ask.
function report(present) {
    let current = present ?? tags();
    let features = {};
    for (let name, entry in FEATURES)
        features[name] = { available: name == "desync" ? available(name) : current != null && length(missing_tags(name, current)) == 0, tags: entry.tags };
    return {
        known: current != null,
        tags: current ?? [],
        features,
        types: { outbound: OUTBOUND_TYPES, inbound: INBOUND_TYPES, endpoint: ENDPOINT_TYPES },
        // The type each share link scheme dials, so the page reads a link the way this does.
        links: singbox_constants.LINK_SCHEME_OUTBOUND_TYPES,
        warp_autopilot: warp_autopilot_supported(),
        warp_find_junk: warp_find_junk_supported(),
        warp_masque: warp_masque_supported(),
        desync: { required_version: DESYNC_REQUIRED_VERSION, capabilities: desync_capabilities() }
    };
}

return {
    warp_autopilot_supported,
    warp_find_junk_supported,
    warp_masque_supported,
    speedtest_supported,
    speedtest_concurrency_supported,
    speedtest_traffic_limit_supported,
    paths, REQUIRED, FEATURES, OUTBOUND_TYPES, INBOUND_TYPES, ENDPOINT_TYPES,
    DESYNC_REQUIRED_VERSION, desync_version_supported, desync_capabilities, desync_capabilities_supported, desync_description,
    parse_tags, tags, version, available, missing_tags, unavailable_reason, core_problem, type_feature, link_features,
    link_uses_xhttp_http3, report
};
