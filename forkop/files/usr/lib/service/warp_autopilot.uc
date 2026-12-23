let fs = require("fs");
let common = require("core.common");
let exec = require("core.exec");
let uci = require("core.uci");
let config = require("config.warp_autopilot");
let constants = require("core.constants");
let sb = require("singbox.constants");
let workers = require("service.worker");
let cancel = require("service.cancel");

let paths = { pid: "/var/run/forkop/warp-autopilot.pid" };
const BACKOFF = [ 60, 120, 300, 900 ];

function all() {
    return filter(uci.section_objects("forkop", "tunnel"), (tunnel) => config.controller_enabled(tunnel));
}

function initial() { return { state: "idle", fails: 0, checks: 0, successes: 0, swaps: 0, backoff: 0, next_check: 0, next_swap: 0, history: [] }; }

function api_path(tunnel) {
    let connections = require("config.connections");
    let tag = sb.child_tag(connections.section_display_name(tunnel.section), connections.tunnel_display_name(tunnel, 1));
    let encoded = "";
    for (let i = 0; i < length(tag); i++) {
        let byte = substr(tag, i, 1);
        encoded += match(byte, /^[A-Za-z0-9._~-]$/) ? byte : sprintf("%%%02X", ord(byte));
    }
    return "/warp/" + encoded;
}

function request(tunnel, method, suffix, body, stopped) {
    let api = require("singbox.clash_api");
    let reply = api.exchange(api.controller(), method, api_path(tunnel) + suffix, {
        body: body == null ? "" : sprintf("%J", body),
        seconds: suffix == "/scan" ? 110 : suffix == "/check?timeout=8000" ? 10 : 6,
        cancelled: stopped
    });
    if (!reply || reply.status < 200 || reply.status >= 300) {
        let reason = reply?.status == 404 ? "Update sing-box-forkop: WARP Autopilot API is unavailable" :
            reply?.status == 409 ? "WARP endpoint changed or the scanner is busy" : "WARP core request failed";
        die(reason);
    }
    let value = common.parse_json(reply.body);
    if (type(value) != "object") die("The core returned an invalid WARP response");
    return value;
}

function same_endpoint(left, right) {
    return left?.address == right?.address && left?.port == right?.port;
}

function same_state(left, right) {
    return same_endpoint(left, right) && left?.instance == right?.instance &&
        (left?.revision ?? 0) == (right?.revision ?? 0);
}

// Only an untouched device in a new core can resume our saved selection.
// A hot update, including one through an alias, always advances its revision.
function restarted(current, saved) {
    return saved != null && current.instance != saved.instance && (current.revision ?? 0) == 0;
}

function valid_state(value) {
    return type(value?.address) == "string" && value.address != "" &&
        type(value.port) == "int" && value.port > 0 && value.port <= 65535 &&
        type(value.instance) == "string" && value.instance != "" &&
        type(value.revision ?? 0) == "int" && (value.revision ?? 0) >= 0;
}

function replacement_committed(state, current) {
    let previous = state.pending?.previous;
    if (previous == null || state.active == null) return false;
    // A lost PUT reply can hide exactly one CAS transition, never a later
    // change away and back. A no-op keeps the original revision.
    return same_state(current, { ...state.active, instance: previous.instance,
        revision: (previous.revision ?? 0) + (same_endpoint(previous, state.active) ? 0 : 1) });
}

function checked(result, settings) {
    if (!result.ok) return result;
    if (index(settings.exclude_colos, result.colo) >= 0)
        return { ...result, ok: false, error: "Excluded Cloudflare location: " + result.colo };
    if (length(settings.countries) > 0 && index(settings.countries, result.country) < 0)
        return { ...result, ok: false, error: "Country is outside the allowed list: " + result.country };
    if (settings.max_rtt > 0 && result.latency > settings.max_rtt)
        return { ...result, ok: false, error: "WARP latency exceeds the limit" };
    return result;
}

// Expected includes the core instance as well as the address. A stale search
// cannot change a different tunnel created by an intervening configuration reload.
function change(tunnel, target, expected, stopped) {
    let result = request(tunnel, "PUT", "", { address: target.address, port: target.port, expected }, stopped);
    if (!valid_state(result.current)) die("The core returned an invalid WARP endpoint state");
    return result;
}

function apply(tunnel, state) {
    let stopped = () => cancel.cancelled();
    let restoring = state.restore != null;
    let target = restoring ? state.restore.target : state.active;
    let expected = restoring ? state.restore.expected : state.pending?.previous;
    if (target == null || expected == null) return;
    try {
        let current = request(tunnel, "GET", "", null, stopped);
        if (!valid_state(current)) die("The core returned an invalid WARP endpoint state");
        if (!restoring && !same_state(current, expected) && !same_state(current, target) &&
            !replacement_committed(state, current))
            die("WARP endpoint changed before the replacement was applied");
        if (!same_endpoint(current, target)) {
            // Do not overwrite another controller's change, including one in a new core.
            if (!same_state(current, expected))
                die("WARP endpoint changed before the replacement was applied");
            current = change(tunnel, target, expected, stopped).current;
        }
        state.active = current;
        if (restoring) delete state.restore;
    }
    catch (e) { state.error = e.message; }
    config.write(tunnel, state);
}

function run_job(id, mode) {
    cancel.begin(false);
    if (!config.valid_id(id) || index([ "check", "scan" ], mode) < 0) return 1;
    let tunnel = uci.get_all("forkop", id);
    if (!config.enabled(tunnel)) return 1;
    let settings = config.options(tunnel), signature = config.identity(tunnel);
    let stopped = () => {
        uci.reset();
        let current = uci.get_all("forkop", id);
        return cancel.cancelled() || fs.access(config.paths.directory + "/cancel") || !config.enabled(current) || config.identity(current) != signature;
    };
    let result, current;
    try {
        let state = config.read(tunnel) ?? initial();
        current = request(tunnel, "GET", "", null, stopped);
        if (!valid_state(current)) die("The core returned an invalid WARP endpoint state");
        if (mode == "scan" && state.active != null && !same_state(current, state.active)) {
            if (restarted(current, state.active) && !same_endpoint(current, state.active))
                current = change(tunnel, state.active, current, stopped).current;
            result = { conflict: true, current, error: "WARP endpoint changed; checking before another search" };
        }
        else if (mode == "scan") {
            let response = request(tunnel, "POST", "/scan", {
                candidates: settings.candidates, max_rtt: settings.max_rtt,
                exclude_colos: settings.exclude_colos, countries: settings.countries
            }, stopped);
            result = { ...response, previous: current };
        }
        else if (state.restore != null) {
            if (same_endpoint(current, state.restore.target)) result = { restored: true, current };
            else if (!same_endpoint(current, state.restore.expected) ||
                (!same_state(current, state.restore.expected) && !restarted(current, state.restore.expected)))
                result = { conflict: true, current, error: "WARP endpoint changed during restoration" };
            else {
                current = change(tunnel, state.restore.target, current, stopped).current;
                result = { restored: true, current };
            }
        }
        else {
            let adopted = false;
            if (state.active != null && !same_state(current, state.active)) {
                if (replacement_committed(state, current) ||
                    (restarted(current, state.active) && (state.pending == null || same_endpoint(current, state.active))) ||
                    (state.pending != null && same_state(current, state.pending.previous))) {
                    if (!same_endpoint(current, state.active))
                        current = change(tunnel, state.active, current, stopped).current;
                }
                else if (state.pending != null) {
                    result = { conflict: true, current, error: "WARP endpoint changed during verification" };
                }
                else adopted = true;
            }
            if (result == null) {
                let probe = request(tunnel, "GET", "/check?timeout=8000", null, stopped);
                // The core holds the shared control lock for the entire probe.
                // Never attach an earlier GET token to a check of another peer.
                if (!valid_state(probe.current) || type(probe.ok) != "bool")
                    die("Update sing-box-forkop: WARP checks must identify the verified endpoint");
                if (!same_state(probe.current, current))
                    result = { conflict: true, current: probe.current, error: "WARP endpoint changed before the health check" };
                else result = { ...checked(probe, settings), current, adopted };
            }
        }
    }
    catch (e) { result = { control_error: true, error: e.message }; }
    if (!stopped()) common.write_file_atomic(config.paths.directory + "/result.json", sprintf("%J", { ...result, identity: signature }));
    return 0;
}

function failed(state, now, reason) {
    state.state = "backoff";
    state.error = reason;
    state.next_swap = max(state.next_swap ?? 0, now + BACKOFF[min(state.backoff ?? 0, length(BACKOFF) - 1)]);
    state.backoff = min((state.backoff ?? 0) + 1, length(BACKOFF) - 1);
}

// Returns whether an endpoint control request is needed.
function advance(tunnel, state, mode, result, now) {
    let settings = config.options(tunnel);
    state.updated_at = now;
    state.next_check = now + settings.interval;
    if (result.conflict) {
        state.active = result.current;
        delete state.pending;
        delete state.restore;
        state.fails = 0;
        state.state = "checking";
        state.error = result.error;
        state.next_check = now + 1;
        return false;
    }
    if (mode == "scan") {
        if (!result.ok || result.candidate == null) { failed(state, now, result.error ?? "WARP scan failed"); return false; }
        state.pending = { previous: result.previous, previous_overlay: state.active, since: now };
        state.active = { ...result.candidate, instance: result.previous?.instance };
        state.state = "verifying";
        state.next_swap = now + settings.cooldown;
        state.next_check = now + 8;
        state.error = "";
        return true;
    }
    if (result.restored) {
        state.active = result.current;
        delete state.restore;
        state.next_check = now + 1;
        return false;
    }
    if (result.control_error || state.restore != null) {
        state.error = result.error ?? "WARP control request failed";
        state.state = "backoff";
        state.next_check = now + min(settings.interval, 5);
        return false;
    }
    if (result.adopted) {
        state.active = result.current;
        state.fails = 0;
    }
    if (state.active != null && result.current != null)
        state.active = result.current;
    state.checks++;
    state.last_check = now;
    if (result.ok) {
        state.successes++;
        state.fails = 0;
        state.backoff = 0;
        state.state = "healthy";
        state.error = "";
        state.colo = result.colo; state.country = result.country; state.latency = result.latency;
        if (state.pending != null) {
            state.swaps++;
            push(state.history, { at: now, endpoint: state.active, colo: result.colo, country: result.country });
            state.history = slice(state.history, max(0, length(state.history) - 20));
            delete state.pending;
            exec.log("info", "WARP Autopilot: '" + tunnel.name + "' switched to " + state.active.address + ":" + state.active.port + " (" + result.colo + ")");
        }
        return false;
    }
    state.fails++;
    state.error = result.error ?? "WARP check failed";
    state.state = "degraded";
    if (state.pending != null) {
        state.restore = { target: state.pending.previous, expected: state.active };
        state.active = state.pending.previous_overlay;
        delete state.pending;
        failed(state, now, "Replacement failed verification; restoring the previous endpoint");
        return true;
    }
    return false;
}

function spec() {
    return { name: "forkop-warp-autopilot", command: [ constants.FORKOP_BIN, "warp_autopilot_worker" ],
        pid_file: paths.pid, env: { FORKOP_LIB: require("core.library").dir() } };
}

function status(id) {
    let statuses = [];
    for (let tunnel in all()) {
        if (id != "" && id != null && tunnel[".name"] != id) continue;
        let state = config.read(tunnel) ?? initial();
        delete state.identity;
        push(statuses, { id: tunnel[".name"], name: tunnel.name, ...state });
    }
    return { running: workers.running(spec()), tunnels: statuses };
}

function monitor() {
    let uloop = require("uloop");
    uloop.init();
    cancel.begin(false);
    let job = null, stopping = false, kill_timer = null, deadline_timer = null, timed_out = false;
    let finish = () => { workers.retire(spec()); uloop.end(); };
    let stop = () => {
        stopping = true;
        common.write_file(config.paths.directory + "/cancel", "1");
        if (job == null) { finish(); return; }
        // The job closes its HTTP connection on cancellation; the core then ends its scan.
        kill_timer = uloop.timer(2000, () => { if (job != null) exec.ok([ "kill", "-TERM", "" + job.pid() ]); });
    };
    uloop.signal("SIGTERM", stop);
    uloop.signal("SIGINT", stop);
    if (!common.ensure_dir(config.paths.directory) || !fs.chmod(config.paths.directory, 0700) || !workers.announce(spec())) return 1;
    fs.unlink(config.paths.directory + "/cancel");
    let last = "";
    let tick = () => {
        if (cancel.cancelled()) { if (!stopping) stop(); return; }
        if (stopping || job != null) return;
        if (require("service.lock").held("/var/run/forkop/start.lock")) return;
        uci.reset();
        let tunnels = all(), now = common.now_seconds();
        // Rotate the list so a failing first tunnel cannot starve the others.
        let previous = -1;
        for (let i, tunnel in tunnels) if (tunnel[".name"] == last) previous = i;
        for (let offset = 1; offset <= length(tunnels); offset++) {
            let tunnel = tunnels[(previous + offset) % length(tunnels)];
            let state = config.read(tunnel) ?? initial();
            if (state.next_check > now) continue;
            let settings = config.options(tunnel), id = tunnel[".name"], signature = config.identity(tunnel);
            let mode = state.restore == null && state.pending == null && state.last_job != "scan" &&
                state.fails >= settings.failures && now >= state.next_swap ? "scan" : "check";
            // Persist the attempt before spawning it, including failed or interrupted searches.
            state.last_job = mode;
            state.state = mode == "scan" ? "scanning" : state.pending != null ? "verifying" : "checking";
            config.write(tunnel, state);
            fs.unlink(config.paths.directory + "/result.json");
            fs.unlink(config.paths.directory + "/cancel");
            timed_out = false;
            last = id;
            job = uloop.process(constants.FORKOP_BIN, [ "warp_autopilot_job", id, mode ],
                { ...getenv(), FORKOP_LIB: require("core.library").dir() }, (code) => {
                    job = null;
                    if (kill_timer != null) kill_timer.cancel();
                    if (deadline_timer != null) deadline_timer.cancel();
                    if (stopping || cancel.cancelled()) { finish(); return; }
                    fs.unlink(config.paths.directory + "/cancel");
                    uci.reset();
                    let current = uci.get_all("forkop", id);
                    if (!config.enabled(current) || config.identity(current) != signature) return;
                    let result = common.read_json_file(config.paths.directory + "/result.json");
                    if (timed_out || result?.identity != signature) result = { control_error: true, error: "WARP probe did not complete" };
                    let changed = advance(current, state, mode, result, common.now_seconds());
                    config.write(current, state);
                    if (changed) apply(current, state);
                });
            if (job != null) deadline_timer = uloop.timer(mode == "scan" ? 150000 : 15000, () => {
                timed_out = true;
                common.write_file(config.paths.directory + "/cancel", "1");
                kill_timer = uloop.timer(2000, () => { if (job != null) exec.ok([ "kill", "-TERM", "" + job.pid() ]); });
            });
            if (job == null) {
                failed(state, now, "Cannot start WARP probe");
                state.next_check = now + settings.interval;
                config.write(tunnel, state);
            }
            break;
        }
    };
    let timer = uloop.interval(1000, tick);
    uloop.run();
    timer.cancel();
    workers.retire(spec());
    return 0;
}

function stop_worker() {
    // Delete the procd registration even between respawns, when there is no live pid yet.
    return workers.stop(spec());
}
function start_worker() {
    if (length(all()) == 0) return stop_worker();
    return workers.running(spec()) || workers.start(spec());
}

return { paths, initial, all, api_path, same_endpoint, checked, change, apply, advance, status, spec, monitor, run_job, start_worker, stop_worker };
