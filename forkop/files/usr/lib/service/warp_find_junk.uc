let common = require("core.common");
let uci = require("core.uci");

// Only a saved WARP tunnel can supply the running core's route and account.
// No controller URL, secret or profile credentials cross the page boundary.
function request(id, action, body) {
    if (!require("config.warp_autopilot").valid_id(id)) die("Invalid WARP tunnel ID");
    let tunnel = uci.get_all("forkop", id);
    if (tunnel?.warp_protocol == "masque")
        die("WARP parameter search is available for WireGuard only");
    let section = uci.get_all("forkop", tunnel?.section ?? "");
    if (tunnel?.kind != "warp" || !common.bool_option(section, "enabled", true) ||
        !require("config.connections").is_outbound_action(section?.action))
        die("Save the WARP tunnel, apply settings and start Forkop before searching");
    let method = { start: "POST", status: "GET", stop: "DELETE" }[action ?? ""];
    if (method == null) die("Invalid WARP parameter search action");
    body = body ?? "";
    if (length(body) > 4096 || (action == "status" ? body != "" : type(common.parse_json(body)) != "object"))
        die("Invalid WARP parameter search request");
    let api = require("singbox.clash_api");
    let response = api.exchange(api.controller(), method,
        require("service.warp_autopilot").api_path(tunnel) + "/find-junk", { body, seconds: 6 });
    if (!response) die("Start Forkop before searching for WARP parameters");
    if (response.status == 404) die("Apply the WARP tunnel and update sing-box-forkop to use parameter search");
    if (response.status == 409) die("WARP scanner is busy or this search has already been replaced");
    if (response.status < 200 || response.status >= 300) die("WARP parameter search request failed");
    let result = common.parse_json(response.body);
    if (type(result) != "object" || type(result.running) != "bool" || type(result.attempts) != "array")
        die("The core returned an invalid WARP parameter search response");
    return result;
}

return { request };
