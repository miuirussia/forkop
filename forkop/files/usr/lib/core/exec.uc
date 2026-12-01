// Every external command runs through here, as an argv array quoted for /bin/sh.

let fs = require("fs");
let common = require("core.common");

function quote(value) {
    return "'" + replace(common.as_string(value), /'/g, "'\\''") + "'";
}

function command_line(argv) {
    return join(" ", map(argv, quote));
}

// Exit status, with stdout and stderr left to the caller's.
function run(argv) {
    return system(command_line(argv));
}

// Exit status, with all output discarded.
function status(argv) {
    return system(command_line(argv) + " >/dev/null 2>&1");
}

function ok(argv) {
    return status(argv) == 0;
}

// { status, stdout }, with stderr discarded.
function capture(argv) {
    let pipe = fs.popen(command_line(argv) + " 2>/dev/null", "r");
    if (!pipe)
        return { status: 1, stdout: "" };
    let stdout = pipe.read("all");
    return { status: pipe.close(), stdout: stdout ?? "" };
}

// All at once, each writing to a file: with a ubus connection open, a child that exits while
// another's pipe is read interrupts that read for good.
function capture_parallel(commands) {
    let now = clock();
    let base = sprintf("/tmp/forkop-exec.%d.%d.%d", common.own_pid(), now[0], now[1]);
    let jobs = [];
    for (let i = 0; i < length(commands); i++)
        push(jobs, sprintf("{ %s >%s 2>/dev/null; echo $? >%s; } &", command_line(commands[i]), quote(base + "." + i), quote(base + "." + i + ".status")));
    system(join(" ", jobs) + " wait");
    let results = [];
    for (let i = 0; i < length(commands); i++) {
        push(results, { status: int(trim(fs.readfile(base + "." + i + ".status") ?? "1")), stdout: fs.readfile(base + "." + i) ?? "" });
        fs.unlink(base + "." + i);
        fs.unlink(base + "." + i + ".status");
    }
    return results;
}

// { status, output } with stderr folded into stdout.
function combined(argv) {
    let pipe = fs.popen(command_line(argv) + " 2>&1", "r");
    if (!pipe)
        return { status: 1, output: "" };
    let output = pipe.read("all");
    return { status: pipe.close(), output: output ?? "" };
}

// Closing the input pipe, including on the caller's death, terminates the child.
// Its supervisor reaps it; output goes to disk so silence cannot block control.
function monitored(argv, options) {
    let socket = require("socket");
    let now = clock(true);
    let base = sprintf("/tmp/forkop-command.%s.%d.%d", common.own_pid(), now[0], now[1]);
    let output_path = base + ".out", status_path = base + ".status";
    let supervisor = 'umask 077; output=$1; status=$2; shift 2; exec 3<&0; ' +
        '"$@" </dev/null 3<&- >"$output" 2>&1 & child=$!; ' +
        '(read -r ignored; kill -TERM "$child" 2>/dev/null; sleep 0.5; kill -KILL "$child" 2>/dev/null) <&3 & watcher=$!; ' +
        'wait "$child"; code=$?; kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null; echo "$code" >"$status"';
    let pipe = fs.popen(command_line([ "sh", "-c", supervisor, "sh", output_path, status_path, ...argv ]) + " 2>/dev/null", "w");
    if (!pipe)
        return { status: 1, output: "Cannot start geodata command" };
    let started = common.monotonic_ms(), advanced = started, size = 0;
    let error = "";
    while (fs.stat(status_path) == null) {
        let current = options.progress?.() ?? 0;
        now = common.monotonic_ms();
        if (current > size) { size = current; advanced = now; }
        if (options.cancelled?.())
            error = "Forkop action cancelled by stop or restart";
        else if (now - started >= (options.seconds ?? 600) * 1000)
            error = "Geodata download timed out";
        else if (options.idle_seconds != null && now - advanced >= options.idle_seconds * 1000)
            error = "Geodata download stalled: no data received";
        if (error != "")
            break;
        // A full filesystem can prevent the supervisor from publishing status.
        // Its closed pipe still tells us it exited, without waiting ten minutes.
        let flags = socket.poll(200, [ pipe, socket.POLLERR | socket.POLLHUP ])?.[0]?.[1] ?? 0;
        if (flags & (socket.POLLERR | socket.POLLHUP | socket.POLLNVAL)) {
            if (fs.stat(status_path) == null)
                error = "Cannot record geodata command result";
            break;
        }
    }
    pipe.close();
    let recorded = trim(fs.readfile(status_path) ?? "");
    if (!match(recorded, /^[0-9]+$/) && error == "")
        error = "Cannot record geodata command result";
    let result = { status: error == "" ? int(recorded) : 1, output: fs.readfile(output_path) ?? "" };
    fs.unlink(output_path);
    fs.unlink(status_path);
    return error != "" ? { status: 1, output: error } : result;
}

// stdout of a command that succeeded, null otherwise.
function output(argv) {
    let result = capture(argv);
    return result.status == 0 ? result.stdout : null;
}

// Writes text to the command's stdin and returns { status, stderr }.
function feed(argv, text) {
    let now = clock();
    let error_path = sprintf("/tmp/forkop-exec.%d.%d.err", now[0], now[1]);
    let pipe = fs.popen(command_line(argv) + " >/dev/null 2>" + quote(error_path), "w");
    if (!pipe)
        return { status: 1, stderr: "" };
    let written = pipe.write(common.as_string(text)) != null;
    let result = { status: pipe.close(), stderr: fs.readfile(error_path) ?? "" };
    fs.unlink(error_path);
    if (!written && result.status == 0)
        result.status = 1;
    return result;
}

// Detached: procd holds the service lock on fd 1000 while an init action runs, and an
// inheriting child would hold it past its parent.
function background(argv) {
    return system(command_line(argv) + " >/dev/null 2>&1 1000>&- &") == 0;
}

// The level goes into the tag the page reads alerts from and into the syslog priority.
const PRIORITIES = { info: "info", warn: "warning", error: "err" };

function log(level, message) {
    level = common.as_string(level);
    status([ "logger", "-t", "forkop", "-p", "user." + (PRIORITIES[level] ?? "notice"), "[" + level + "] " + common.as_string(message) ]);
}

return { command_line, run, status, ok, capture, capture_parallel, combined, monitored, output, feed, background, log };
