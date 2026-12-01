// Init scripts take this snapshot before procd's blocking lock. Stop/restart
// replace it before waiting, so the action holding that lock can unwind.
let fs = require("fs");
let common = require("core.common");

let paths = { generation: "/var/run/forkop/action-generation" };
let token = null;

function generation() {
    let file = fs.open(paths.generation, "r");
    if (!file)
        return "";
    if (!file.lock("s")) { file.close(); die("Cannot read Forkop cancellation state"); }
    let value = trim(file.read("all") ?? "");
    file.close();
    return value;
}

function nonce() {
    let now = clock(true);
    return sprintf("%s-%d-%d", common.own_pid(), now[0], now[1]);
}

function write_record(file, value) {
    let record = sprintf("%-63s\n", value);
    // Seeking flushes the write before verifying it under the exclusive lock.
    return file.write(record) == length(record) && file.seek(0) && trim(file.read("all") ?? "") == value;
}

// Allocate one fixed-size record before starting anything that may fill tmpfs.
// flock and overwriting its existing page need no new file or disk space.
function snapshot() {
    if (!common.ensure_dir(common.parent_dir(paths.generation)))
        die("Cannot initialize Forkop cancellation state");
    let file = fs.open(paths.generation, "a+");
    if (!file)
        die("Cannot initialize Forkop cancellation state");
    if (!file.lock("x")) { file.close(); die("Cannot initialize Forkop cancellation state"); }
    file.seek(0);
    let value = trim(file.read("all") ?? "");
    if (value == "") {
        value = nonce();
        if (!write_record(file, value)) {
            file.close();
            die("Cannot initialize Forkop cancellation state");
        }
    }
    file.close();
    return value;
}

function begin(initialize) {
    let current = initialize === false ? generation() : snapshot();
    token = getenv("FORKOP_ACTION_GENERATION") ?? current;
}

function cancelled() {
    if (token == null)
        begin();
    return token != generation();
}

function check() {
    if (cancelled())
        die("Forkop action cancelled by stop or restart");
}

function request() {
    if (fs.stat(paths.generation) == null) {
        // No new start can run without snapshot() succeeding first. A stop
        // of an older installation must still reach its handler on full tmpfs.
        try { snapshot(); }
        catch (e) { return ""; }
    }
    let next = nonce();
    let file = fs.open(paths.generation, "r+");
    if (!file)
        die("Cannot cancel the current Forkop action");
    if (!file.lock("x")) { file.close(); die("Cannot cancel the current Forkop action"); }
    let written = write_record(file, next);
    file.close();
    if (!written)
        die("Cannot cancel the current Forkop action");
    return next;
}

return { paths, generation, snapshot, begin, cancelled, check, request };
