let t = require("t");
let fs = require("fs");
let stub = require("stub");
let common = require("core.common");
let exec = require("core.exec");
let repo = require("repo");

t.test("monitored commands preserve their output and exit status", () => {
    t.eq(exec.monitored([ "sh", "-c", "printf 'output'; printf 'error' >&2; exit 7" ], {}),
        { status: 7, output: "outputerror" });
});

t.test("failure to publish exit status is reported when the supervisor exits", () => {
    let real_popen = fs.popen;
    fs.popen = (command, mode) => real_popen(replace(command, /\/tmp\/forkop-command\.[^']+\.status/, "/dev/null/impossible"), mode);
    let started = common.monotonic_ms();
    let result = exec.monitored([ "true" ], { seconds: 10 });
    fs.popen = real_popen;
    t.eq(result, { status: 1, output: "Cannot record geodata command result" });
    t.ok(common.monotonic_ms() - started < 1500, "an exited supervisor cannot strand the lifecycle lock");
});

for (let mode in [ "cancel", "idle", "deadline" ])
    t.test("a silent child is reaped after " + mode + ", even when it ignores TERM", () => {
        let pid_file = stub.tmpdir() + "/pid";
        let options = mode == "cancel" ? { cancelled: () => fs.stat(pid_file) != null }
            : mode == "idle" ? { idle_seconds: 0.1 } : { seconds: 0.1 };
        let started = common.monotonic_ms();
        let result = exec.monitored([ "sh", "-c", 'trap "" TERM; echo $$ > "$1"; while :; do :; done', "sh", pid_file ], options);
        let pid = trim(fs.readfile(pid_file) ?? "");
        t.eq(result.status, 1);
        t.contains(result.output, mode == "cancel" ? "cancelled" : mode == "idle" ? "stalled" : "timed out");
        t.ok(common.monotonic_ms() - started < 3000, "cancellation and timeouts are prompt");
        t.ok(pid != "" && !common.pid_alive(pid), "the exact child was killed and reaped");
    });

t.test("new bytes reset the idle deadline without removing the total deadline", () => {
    let output = stub.tmpdir() + "/data";
    let result = exec.monitored([ "sh", "-c", 'for n in 1 2 3 4; do printf x >> "$1"; sleep 0.15; done', "sh", output ],
        { idle_seconds: 0.35, seconds: 3, progress: () => fs.stat(output)?.size ?? 0 });
    t.eq(result.status, 0);
    t.eq(fs.readfile(output), "xxxx");
});

t.test("a supervised download cannot outlive a worker that was terminated by procd", () => {
    let root = stub.tmpdir(), pid_file = root + "/child.pid", script = root + "/worker.uc";
    fs.writefile(script, 'require("core.exec").monitored([ "sh", "-c", \'trap "" TERM; echo $$ > "$1"; while :; do :; done\', "sh", ARGV[0] ], {});\n');
    let owner = trim(exec.output([ "sh", "-c", '"$@" >/dev/null 2>&1 & echo $!', "sh", "ucode", "-L", repo.path("forkop/files/usr/lib"), script, pid_file ]) ?? "");
    for (let i = 0; i < 50 && fs.stat(pid_file) == null; i++) sleep(20);
    let pid = trim(fs.readfile(pid_file) ?? "");
    exec.ok([ "kill", "-TERM", owner ]);
    for (let i = 0; i < 40 && common.pid_alive(pid); i++) sleep(100);
    t.ok(pid != "" && !common.pid_alive(pid), "closing the dead worker's pipe kills and reaps its child");
});

t.done();
