let t = require("t");
let fs = require("fs");
let stub = require("stub");
let repo = require("repo");
let exec = require("core.exec");

let root = stub.tmpdir();
let binary = root + "/forkop", init = root + "/init";
fs.writefile(binary, '#!/bin/sh\ncase "$1" in\ninitd_cancel) echo cancel >> "$0.calls"; echo cancelled > "$0.generation"; echo cancelled;;\ninitd_generation) cat "$0.generation";;\nesac\n');
fs.chmod(binary, 0700);
fs.writefile(init, replace(fs.readfile(repo.path("forkop/files/etc/init.d/forkop")), 'FORKOP_BIN="/usr/bin/forkop"', 'FORKOP_BIN="' + binary + '"'));

function preflight(action, nested) {
    return exec.capture([ "env", "FORKOP_RESTART_CHILD=" + (nested ? "1" : ""), "FORKOP_ACTION_GENERATION=earlier",
        "sh", "-c", 'action=$1; . "$2"; printf "%s|%s" "$FORKOP_ACTION_GENERATION" "$FORKOP_RESTART_CHILD"', "sh", action, init ]);
}

t.test("start snapshots the generation before rc.common enters procd's blocking lock", () => {
    fs.writefile(binary + ".generation", "current\n");
    t.eq(preflight("start", false), { status: 0, stdout: "current|" });
});

t.test("restart requests cancellation before the lock, and its nested stop/start preserve that snapshot", () => {
    t.eq(preflight("restart", false), { status: 0, stdout: "cancelled|" });
    t.eq(fs.readfile(binary + ".calls"), "cancel\n");
    fs.writefile(binary + ".generation", "newer-stop\n");
    t.eq(preflight("stop", true), { status: 0, stdout: "earlier|" });
    t.eq(preflight("start", true), { status: 0, stdout: "earlier|" }, "a concurrent stop cannot be hidden by taking a fresh snapshot");
    t.eq(fs.readfile(binary + ".calls"), "cancel\n", "the nested stop cannot cancel its own restart");
});

t.test("a failed cancellation exits the init script before waiting on procd", () => {
    fs.writefile(binary, "#!/bin/sh\nexit 9\n");
    t.eq(preflight("stop", false), { status: 9, stdout: "" });
});

t.test("a restart keeps its own cancellation token if a later stop arrives during preflight", () => {
    fs.writefile(binary, '#!/bin/sh\ncase "$1" in\ninitd_cancel) echo restart-token > "$0.generation"; echo restart-token; echo newer-stop > "$0.generation";;\ninitd_generation) cat "$0.generation";;\nesac\n');
    t.eq(preflight("restart", false), { status: 0, stdout: "restart-token|" },
        "reading the current generation separately would hide the newer stop");
});

t.done();
