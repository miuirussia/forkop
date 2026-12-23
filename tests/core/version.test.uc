let t = require("t");
let version = require("core.version");

t.test("a version is at least the one it is compared with", () => {
    for (let pair in [
        [ "1.12.4", "1.12.4" ],
        [ "1.12.10", "1.12.4" ],
        [ "1.13.18-extended-2.6.5-f39", "1.13.18-extended-2.6.5" ],
        [ "2.0.36-r1", "2.0.36" ],
        [ "2.0.36-r10", "2.0.36-r2" ],
        // Leading zeroes are numeric noise.
        [ "1.012.4", "1.12.4" ]
    ])
        t.eq(version.version_at_least(pair[0], pair[1]), true, pair[0] + " >= " + pair[1]);
});

t.test("an older version is not", () => {
    for (let pair in [
        [ "1.12.3", "1.12.4" ],
        [ "1.9.0", "1.12.4" ],
        [ "1.13.18", "1.13.18-extended-2.6.5" ],
        [ "2.0.36", "2.0.36-r1" ],
        [ "2.0.36-r1", "2.0.37" ],
        // "~" sorts before an empty segment.
        [ "1.12.4~rc1", "1.12.4" ]
    ])
        t.eq(version.version_at_least(pair[0], pair[1]), false, pair[0] + " < " + pair[1]);
});

t.test("upstream prerelease versions sort before stable cores and compare numerically", () => {
    for (let pair in [
        [ "1.14.4-r6", "1.15.0-beta.4-r0+12" ],
        [ "1.15.0-alpha.1-r1", "1.15.0-beta.1-r1" ],
        [ "1.15.0-beta.4-r12", "1.15.0-beta.10-r1" ],
        [ "1.15.0-beta.4-r1", "1.15.0-beta.4-r2" ],
        [ "1.15.0-beta.4-r1", "1.15.0-beta.4-r1+2" ],
        [ "1.15.0-beta.4-r1", "1.15.0-rc.1-r1" ],
        [ "1.15.0-beta.4-r1", "1.15.0" ],
        [ "1.15.0-rc.1-r1", "1.15.0-r1" ]
    ]) {
        t.eq(version.version_compare(pair[0], pair[1]), -1, pair[0] + " < " + pair[1]);
        t.eq(version.version_compare(pair[1], pair[0]), 1);
    }
    t.eq(version.version_compare("1.15.0-beta.4-r1", "1.15.0~beta.4-r1"), 0);
    t.eq(version.version_compare("1.15.0-beta.4-r1", "1.15.0_beta4-r1"), 0);
    t.eq(version.version_compare("1.15.0_beta4-r1", "1.15.0-r1"), -1);
    t.eq(version.version_compare("1.15.0_beta4-r1", "1.15.0_beta10-r1"), -1);
});

t.done();
