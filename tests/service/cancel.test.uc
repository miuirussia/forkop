let t = require("t");
let fs = require("fs");
let stub = require("stub");
let cancel = require("service.cancel");

t.test("a stop invalidates the snapshot of an earlier action, and a fresh start uses the new generation", () => {
    cancel.paths.generation = stub.tmpdir() + "/generation";
    cancel.begin();
    t.ok(!cancel.cancelled());
    cancel.request();
    t.ok(cancel.cancelled());
    t.contains(t.throws(cancel.check).message, "cancelled");
    cancel.begin();
    t.ok(!cancel.cancelled(), "the next start is not poisoned by an old stop");
});

t.test("a snapshot taken before procd's lock still detects a stop received before the handler ran", () => {
    cancel.paths.generation = stub.tmpdir() + "/generation";
    let snapshot = cancel.snapshot();
    cancel.request();
    stub.env({ FORKOP_ACTION_GENERATION: snapshot });
    cancel.begin();
    t.ok(cancel.cancelled());
    stub.restore();
    cancel.begin();
});

t.test("cancellation overwrites the preallocated record without creating temporary files", () => {
    cancel.paths.generation = stub.tmpdir() + "/generation";
    cancel.begin();
    let before = fs.stat(cancel.paths.generation);
    let common = require("core.common"), write_atomic = common.write_file_atomic;
    common.write_file_atomic = () => die("tmpfs cannot allocate a temporary file");
    let requested = cancel.request();
    common.write_file_atomic = write_atomic;
    t.eq(cancel.generation(), requested);
    t.ok(cancel.cancelled());
    let after = fs.stat(cancel.paths.generation);
    t.eq([ after.inode, after.size ], [ before.inode, 64 ], "the existing inode and page are reused");
    cancel.begin();
});

t.test("a stop without a preexisting record still proceeds when allocation fails", () => {
    let root = stub.tmpdir();
    fs.writefile(root + "/not-a-directory", "");
    cancel.paths.generation = root + "/not-a-directory/generation";
    t.eq(cancel.request(), "");
    t.throws(() => cancel.begin(), "a new start cannot run without initializing cancellation");
});

t.done();
