// Optional integration check: run in a disposable container with a dedicated
// 64 KiB /run/forkop-cancel-test tmpfs limited to 64 inodes.
let t = require("t");
let fs = require("fs");
let cancel = require("service.cancel");
let root = "/run/forkop-cancel-test";
if (getenv("FORKOP_FULL_TMPFS_TEST") != "1" || fs.stat(root)?.type != "directory")
    die("This check requires the dedicated disposable tmpfs");
cancel.paths.generation = root + "/generation";

t.test("a DAT filling tmpfs cannot prevent cancellation", () => {
    cancel.begin();
    let before = fs.stat(cancel.paths.generation);
    let filler = fs.open(root + "/filler", "w");
    let block = sprintf("%04096d", 0);
    let full = false;
    for (let i = 0; i < 64; i++) {
        if (filler.write(block) != length(block)) { full = true; break; }
    }
    filler.close();
    t.ok(full, "the dedicated tmpfs must actually be full");
    t.eq(fs.writefile(root + "/probe", block + block), null, "new data cannot be allocated");
    let requested = cancel.request();
    t.eq(cancel.generation(), requested);
    t.ok(cancel.cancelled());
    t.eq(fs.stat(cancel.paths.generation).inode, before.inode);
    fs.unlink(root + "/filler");
    fs.unlink(root + "/probe");
});

t.test("inode exhaustion cannot prevent cancellation", () => {
    cancel.begin();
    let full = false;
    for (let i = 0; i < 128; i++) {
        let file = fs.open(root + "/empty-" + i, "w");
        if (!file) { full = true; break; }
        file.close();
    }
    t.ok(full, "the dedicated tmpfs must run out of inodes");
    t.eq(fs.open(root + "/no-inode-left", "w"), null);
    let requested = cancel.request();
    t.eq(cancel.generation(), requested);
    t.ok(cancel.cancelled());
});

t.done();
