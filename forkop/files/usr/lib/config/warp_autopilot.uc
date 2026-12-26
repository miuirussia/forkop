let common = require("core.common");
let fs = require("fs");
let ip = require("core.ip");

const NUMBERS = {
    interval: [ 30, 10, 3600 ], failures: [ 3, 1, 10 ], cooldown: [ 120, 30, 86400 ],
    max_rtt: [ 1500, 0, 10000 ], candidates: [ 24, 1, 128 ]
};
let paths = { directory: "/var/run/forkop/warp-autopilot" };

function enabled(tunnel) {
    return tunnel?.kind == "warp" && tunnel.warp_protocol != "masque" && common.bool_option(tunnel, "warp_autopilot", false);
}

function controller_enabled(tunnel) {
    let section = require("core.uci").get_all("forkop", tunnel.section);
    return enabled(tunnel) && common.bool_option(section, "enabled", true) &&
        require("config.connections").is_outbound_action(section?.action);
}

function codes(value) {
    return filter(split(uc(trim(common.as_string(value))), /[ ,\t\r\n]+/), (entry) => entry != "");
}

function options(tunnel) {
    let result = {};
    for (let key, bounds in NUMBERS) {
        let value = trim(common.as_string(tunnel["warp_autopilot_" + key] ?? ""));
        if (value != "" && (!match(value, /^[0-9]+$/) || int(value) < bounds[1] || int(value) > bounds[2]))
            die("Invalid WARP Autopilot " + key + ": use " + bounds[1] + " to " + bounds[2]);
        result[key] = value == "" ? bounds[0] : int(value);
    }
    result.exclude_colos = codes(tunnel.warp_autopilot_exclude_colos ?? "");
    result.countries = codes(tunnel.warp_autopilot_countries ?? "");
    for (let key in [ "exclude_colos", "countries" ]) {
        if (length(result[key]) > 64)
            die("Too many WARP Autopilot location filters");
        for (let code in result[key])
            if (!match(code, key == "countries" ? /^[A-Z]{2}$/ : /^[A-Z]{3}$/))
                die("Invalid WARP Autopilot " + key + " code");
    }
    return result;
}

function valid_id(id) { return match(id ?? "", /^[A-Za-z0-9_]{1,64}$/) != null; }
function file(id) {
    if (!valid_id(id)) die("Invalid WARP tunnel ID");
    return paths.directory + "/" + id + ".json";
}

// Sorted options make the identity independent of UCI's enumeration order. The private
// state directory also holds the scanner credentials; none of these identities leave it.
function identity(tunnel) {
    return sprintf("%J", map(sort(filter(keys(tunnel), (key) => substr(key, 0, 1) != "." || key == ".name")), (key) => [ key, tunnel[key] ]));
}

function read(tunnel) {
    let state = common.read_json_file(file(tunnel[".name"]));
    return state?.identity == identity(tunnel) ? state : null;
}

function write(tunnel, state) {
    if (!common.ensure_dir(paths.directory) || !fs.chmod(paths.directory, 0700) ||
        !common.write_file_atomic(file(tunnel[".name"]), sprintf("%J\n", { ...state, identity: identity(tunnel) })))
        die("Cannot save WARP Autopilot state");
    return true;
}

function overlay(tunnel, endpoint) {
    if (tunnel?.kind != "warp" || tunnel.warp_protocol == "masque") return endpoint;
    let active = enabled(tunnel) ? read(tunnel)?.active : null;
    // The core shares System/Kernel endpoints with the same profile. A single
    // controller therefore also updates its aliases in other sections.
    if (active == null && tunnel.warp_profile_private_key != null)
        for (let controller in require("core.uci").section_objects("forkop", "tunnel")) {
            let section = require("core.uci").get_all("forkop", controller.section);
            if (enabled(controller) && controller.warp_profile_private_key == tunnel.warp_profile_private_key &&
                common.bool_option(section, "enabled", true) && index([ "connection", "desync" ], section?.action) >= 0) {
                active = read(controller)?.active;
                if (active != null) break;
            }
        }
    if (ip.valid_ipv4(active?.address) && type(active.port) == "int" && active.port > 0 && active.port <= 65535) {
        endpoint.address = active.address;
        endpoint.port = active.port;
    }
    return endpoint;
}

return { paths, NUMBERS, enabled, controller_enabled, codes, options, valid_id, identity, read, write, overlay };
