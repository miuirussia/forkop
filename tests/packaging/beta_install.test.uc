let t = require("t");
let fs = require("fs");
let stub = require("stub");
let repo = require("repo");
let exec = require("core.exec");
let source = replace(fs.readfile(getenv("FORKOP_INSTALLER_SOURCE") || repo.path("install.sh")), /\nmain "\$@"\s*$/, "\n");

function shell(body, status, installer_source) {
    let dir = stub.tmpdir();
    let script = dir + "/test.sh";
    fs.writefile(script, (installer_source ?? source) + "\nWORK=" + exec.command_line([ dir ]) + `
LOG=/dev/null
cleanup() { :; }
step() { :; }
log() { :; }
may_ask() { return 1; }
network_hint() { echo network-unavailable; }
core_has_phobos() { return 0; }
` + body);
    let result = exec.capture([ "/bin/sh", "-c", exec.command_line([ "/bin/sh", script ]) + " 2>&1" ]);
    t.eq(result.status, status ?? 0, result.stdout);
    return trim(result.stdout);
}

t.test("channel options require a known channel, explicit variant and compatible action", () => {
    for (let args in [ "--core-channel=nightly --variant base", "--core-channel=beta", "--core-channel=beta --variant huge",
        "--core-channel=beta --variant base --reinstall", "--core-channel=stable --variant full --uninstall" ])
        t.ok(shell("parse_args " + args + "\nprintf '%s' \"$BAD_ARG\"") != "", args);
    for (let channel in [ "stable", "beta" ])
        t.eq(shell("parse_args --core-channel=" + channel + " --variant tiny\nprintf '%s' \"$BAD_ARG|$CORE_CHANNEL|$VARIANT\""), "|" + channel + "|tiny");
});

t.test("ordinary updates follow prereleases unless stable is explicitly selected", () => {
    for (let row in [
        [ "1.15.0_beta4-r4", "", "prerelease" ],
        [ "1.15.0~rc.1-r1", "", "prerelease" ],
        [ "1.15.0-alpha.2-r1", "", "prerelease" ],
        [ "1.14.10-r3", "", "latest" ],
        [ "1.15.0_beta4-r4", "stable", "latest" ]
    ]) {
        t.eq(shell(`
CORE_OLD=` + row[0] + ` CORE_CHANNEL=` + row[1] + `
fetch_release() {
    [ "$1" = core ] || return 0
    if [ -n "$C_TAG" ]; then printf prerelease; else printf latest; fi
    C_VERSION=1.15.0-rc.2-r1 C_TAG=v1.15.0-rc.2-r1
    [ "$CORE_CHANNEL" != stable ] || C_VERSION=1.14.10-r3
}
discover_beta() { C_TAG=v1.15.0-rc.2-r1; }
decide_forkop() { :; }
decide_core() { :; }
choose_translation() { :; }
resolve_release
`), row[2]);
    }
});

function published_update(versions, options, status) {
    let listing = map(versions, (version) => ({ tag_name: "v" + version,
        draft: false, prerelease: match(version, /-(alpha|beta|rc)\./) != null }));
    if (length(versions))
        push(listing, { tag_name: "v99.0.0-r1", draft: true, prerelease: false });
    return shell("LISTING=" + exec.command_line([ sprintf("%J", listing) ]) + `
PM=opkg CORE_OLD=1.15.0~rc.1-r1 CORE_OLD_VARIANT=base
FORKOP_OLD=2.1.2-r29 APP_OLD=2.1.2-r29 STABLE=1.15.0-r1
INCOMPATIBLE=0
native_rank() {
    case "$1" in
      1.14.10-r3) echo 1;;
      '1.15.0~rc.1-r1'|1.15.0_rc1-r1) echo 2;;
      '1.15.0~rc.2-r1'|1.15.0_rc2-r1) echo 3;;
      1.15.0-r1) echo 4;;
      '1.16.0~alpha.1-r1'|1.16.0_alpha1-r1) echo 5;;
      2.1.2-r29) echo 6;;
      2.1.2-r30) echo 7;;
      *) echo "unexpected comparison: $1" >&2; exit 9;;
    esac
}
opkg() {
    local left right
    left=$(native_rank "$2") && right=$(native_rank "$4") || exit 9
    if [ "$3" = '=' ]; then [ "$left" -eq "$right" ]; else [ "$left" -lt "$right" ]; fi
}
apk() {
    [ "$1" != add ] || { echo --force-reinstall; return; }
    local left right
    left=$(native_rank "$3") && right=$(native_rank "$4") || exit 9
    if [ "$left" -eq "$right" ]; then echo '=';
    elif [ "$left" -lt "$right" ]; then echo '<'; else echo '>'; fi
}
download() {
    local version required=2.1.2-r29
    case "$1" in
      */forkop/releases/latest|*/forkop/releases/tags/2.1.2-r29)
        printf '{"assets":[{"name":"release.json","url":"https://fixture/forkop.json"}]}' >"$2";;
      https://fixture/forkop.json)
        printf '{"schema":1,"name":"forkop","version":"2.1.2-r29","tag":"2.1.2-r29","requires":{}}' >"$2";;
      */sing-box-forkop/releases[?]*) printf '%s' "$LISTING" >"$2";;
      */sing-box-forkop/releases/latest|*/sing-box-forkop/releases/tags/v*)
        version=\${1##*/v}
        [ "\${1##*/}" != latest ] || version=$STABLE
        printf '{"assets":[{"name":"release.json","url":"https://fixture/%s"}]}' "$version" >"$2";;
      https://fixture/*)
        version=\${1##*/}
        [ "$INCOMPATIBLE|$version" != '1|1.16.0-alpha.1-r1' ] || required=2.1.2-r30
        printf '{"schema":1,"name":"sing-box-forkop","version":"%s","tag":"v%s","requires":{"forkop":"%s"}}' "$version" "$version" "$required" >"$2";;
      *) echo "unexpected download: $1"; exit 9;;
    esac
}
` + (options || "") + `
resolve_release
printf 'resolved=%s|%s|%s' "$CORE_ACTION" "$RESULT_CORE" "$CORE_DOWNGRADE"
`, status);
}

t.test("ordinary prerelease updates advance to the newest published stable or prerelease", () => {
    for (let manager in [ "opkg", "apk" ])
        for (let installed in [ "1.15.0-rc.1-r1", "1.15.0~rc.1-r1", "1.15.0_rc1-r1" ])
            for (let row in [
                [ [ "1.15.0-r1", "1.15.0-rc.1-r1" ], "1.15.0-r1" ],
                [ [ "1.16.0-alpha.1-r1", "1.15.0-r1" ], "1.16.0-alpha.1-r1" ],
                [ [ "1.14.10-r3", "1.15.0-rc.2-r1" ], "1.15.0-rc.2-r1" ]
            ])
                t.contains(published_update(row[0], "PM=" + manager + " CORE_OLD=" + installed),
                    "resolved=install|" + row[1] + "|0", manager + " " + installed);
});

for (let versions in [ [], [ "1.15.0-r1" ] ])
t.test("ordinary updates still reach stable with prerelease history " + sprintf("%J", versions), () => {
    t.contains(published_update(versions), "resolved=install|1.15.0-r1|0");
});

t.test("ordinary updates choose a compatible stable when a newer prerelease needs a newer Forkop", () => {
    for (let versions in [ [ "1.16.0-alpha.1-r1", "1.15.0-r1" ], [ "1.15.0-r1", "1.16.0-alpha.1-r1" ] ])
        t.contains(published_update(versions, "INCOMPATIBLE=1"), "resolved=install|1.15.0-r1|0");
    t.contains(published_update([ "1.16.0-alpha.1-r1", "1.15.0-rc.2-r1", "1.14.10-r3" ], "INCOMPATIBLE=1"),
        "resolved=install|1.15.0-rc.2-r1|0");
});

t.test("ordinary updates retain a newer installed prerelease", () => {
    t.contains(published_update([ "1.14.10-r3", "1.15.0-rc.1-r1" ], "CORE_OLD=1.15.0~rc.2-r1"),
        "resolved=none|1.15.0~rc.2-r1|0");
});

t.test("explicit channels and reinstall retain their release selection", () => {
    t.contains(published_update([ "1.15.0-r1", "1.15.0-rc.2-r1" ], "CORE_CHANNEL=beta VARIANT=base"),
        "resolved=install|1.15.0-rc.2-r1|0");
    t.contains(published_update([ "1.15.0-r1" ], "CORE_CHANNEL=beta VARIANT=base", 1), "No published beta core");
    t.contains(published_update([ "1.16.0-alpha.1-r1" ], "CORE_CHANNEL=stable VARIANT=base STABLE=1.14.10-r3"),
        "resolved=install|1.14.10-r3|1");
    for (let manager in [ "opkg", "apk" ])
        t.contains(published_update([ "1.15.0-r1" ], "PM=" + manager + " REINSTALL=1"),
            "resolved=install|1.15.0-rc.1-r1|0");
});

t.test("real jsonfilter discovers only published fork betas, including with a mirror", () => {
    let result = shell(`
MIRROR=https://mirror.example
older() { [ "$1" = 1.15.0-beta.3-r1 ]; }
download() {
    printf '%s|%s\\n' "$1" "$MIRROR"
    cat >"$2" <<'JSON'
[
 {"tag_name":"v1.15.0-beta.3-r1","draft":false,"prerelease":true},
 {"tag_name":"v9.0.0-beta.1-r1","draft":true,"prerelease":true},
 {"tag_name":"v8.0.0-beta.1-r1","draft":false,"prerelease":false},
 {"tag_name":"v1.15.0-beta.4","draft":false,"prerelease":true},
 {"tag_name":"v1.15.0-beta.4-r2;bad","draft":false,"prerelease":true},
 {"tag_name":"v1.15.0-beta.4-r2","draft":false,"prerelease":true}
]
JSON
}
discover_beta
printf '%s|%s' "$C_TAG" "$MIRROR"
`);
    t.eq(result, "https://api.github.com/repos/miuirussia/sing-box-forkop/releases?per_page=10&page=1|\nv1.15.0-beta.4-r2|https://mirror.example");
});

t.test("discovery follows small pages and compares later published betas", () => {
    let result = shell(`
older() { [ "$1" = 1.15.0-beta.3-r1 ]; }
download() {
    echo "$1"
    case "$1" in
      *page=1)
        printf '[' >"$2"
        n=0
        while [ "$n" -lt 9 ]; do
            printf '{"tag_name":"upstream","draft":false,"prerelease":true},' >>"$2"
            n=$((n + 1))
        done
        printf '{"tag_name":"v1.15.0-beta.3-r1","draft":false,"prerelease":true}]' >>"$2";;
      *page=2) printf '[{"tag_name":"v1.15.0-beta.4-r2","draft":false,"prerelease":true}]' >"$2";;
      *) exit 9;;
    esac
}
discover_beta
echo "$C_TAG"
`);
    t.eq(split(result, "\n"), [
        "https://api.github.com/repos/miuirussia/sing-box-forkop/releases?per_page=10&page=1",
        "https://api.github.com/repos/miuirussia/sing-box-forkop/releases?per_page=10&page=2",
        "v1.15.0-beta.4-r2"
    ]);
});

t.test("discovery covers history beyond twenty small pages and keeps the highest beta", () => {
    let result = shell(`
older() { [ "$1" = 1.15.0-beta.3-r1 ] && [ "$2" = 1.15.0-beta.4-r2 ]; }
download() {
    page=\${1##*page=}
    echo "page=$page"
    [ "$page" -le 21 ] || exit 9
    if [ "$page" = 21 ]; then
        printf '[{"tag_name":"v1.15.0-beta.4-r2","draft":false,"prerelease":true}]' >"$2"
    else
        printf '[' >"$2"
        n=0
        while [ "$n" -lt 9 ]; do
            printf '{"tag_name":"upstream"},' >>"$2"
            n=$((n + 1))
        done
        printf '{"tag_name":"v1.15.0-beta.3-r1","draft":false,"prerelease":true}]' >>"$2"
    fi
}
discover_beta
echo "$C_TAG"
`);
    t.contains(result, "page=21\nv1.15.0-beta.4-r2");
});

t.test("discovery stops at two hundred pages and reports later page failures without selecting a partial result", () => {
    for (let mode in [ "limit", "network" ]) {
        let result = shell("FAIL_PAGE=" + (mode == "network" ? "2" : "201") + `
download() {
    page=\${1##*page=}
    echo "request=$page"
    [ "$page" != "$FAIL_PAGE" ] || return 1
    printf '[' >"$2"
    n=0
    while [ "$n" -lt 9 ]; do
        printf '{"tag_name":"upstream"},' >>"$2"
        n=$((n + 1))
    done
    printf '{"tag_name":"v1.15.0-beta.4-r2","draft":false,"prerelease":true}]' >>"$2"
}
discover_beta
echo unexpected-success
`, 1);
        t.contains(result, mode == "network" ? "Cannot discover published beta" : "Too many core releases");
        t.contains(result, "request=" + (mode == "network" ? "2" : "200") + "\n");
        t.excludes(result, "request=" + (mode == "network" ? "3" : "201") + "\n");
        t.excludes(result, "unexpected-success");
    }
});

if (exec.ok([ "sh", "-c", "(ulimit -v 32768) 2>/dev/null" ]))
t.test("asset-heavy discovery paginates with real jsonfilter under a 32 MiB address-space limit", () => {
    let dir = stub.tmpdir();
    let assets = [];
    for (let i = 0; i < 194; i++)
        push(assets, { id: i, name: "sing-box-forkop_1.15.0-beta.4-r2_base_aarch64_generic.apk",
            url: "https://api.github.com/repos/miuirussia/sing-box-forkop/releases/assets/" + i,
            label: sprintf("%01700d", 0), uploader: { login: "publisher", id: 1 },
            state: "uploaded", size: 10000000, download_count: 1 });
    let releases = [];
    for (let i = 0; i < 42; i++)
        push(releases, { tag_name: i == 41 ? "v1.15.0-beta.4-r2" : "v1.15.0-beta.3-r1",
            draft: false, prerelease: true, assets });
    fs.writefile(dir + "/100.1.json", sprintf("%J", releases));
    for (let page = 1; page <= 5; page++)
        fs.writefile(dir + "/10." + page + ".json", sprintf("%J", slice(releases, (page - 1) * 10, page * 10)));
    let body = "FIXTURES=" + exec.command_line([ dir ]) + `
jsonfilter() { (ulimit -v 32768; command jsonfilter "$@"); }
older() { [ "$1" = 1.15.0-beta.3-r1 ] && [ "$2" = 1.15.0-beta.4-r2 ]; }
download() {
    query=\${1##*per_page=}
    size=\${query%%&*}
    page=\${1##*page=}
    echo "page=$page"
    cp "$FIXTURES/$size.$page.json" "$2"
}
discover_beta
echo "$C_TAG"
[ ! -e "$WORK/core.releases" ] && [ ! -e "$WORK/core.tags" ] || exit 9
`;
    // The negative control must exceed the same parser budget; only pagination changes.
    let large_pages = replace(replace(source, "per_page=10&", "per_page=100&"), "'@[9]'", "'@[99]'");
    t.contains(shell(body, 1, large_pages), "Invalid beta release listing");
    let result = shell(body);
    t.contains(result, "page=5\nv1.15.0-beta.4-r2");
    t.excludes(result, "page=6");
});

t.test("discovery reports empty, malformed and inaccessible listings without falling back to stable", () => {
    for (let row in [ [ "printf '[]' >\"$2\"", "No published beta core" ],
        [ "printf '{\"message\":\"bad\"}' >\"$2\"", "Invalid beta release listing" ],
        [ "return 1", "Cannot discover published beta" ] ]) {
        let result = shell("download() { " + row[0] + "; }\ndiscover_beta\n", 1);
        t.contains(result, row[1]);
    }
});

t.test("explicit stable permits core rollback while ordinary update retains a newer core", () => {
    for (let channel in [ "", "stable" ]) {
        let result = shell(`
CORE_CHANNEL=` + channel + `
PM=opkg CORE_OLD=1.15.0~beta.4-r2 CORE_OLD_VARIANT=full VARIANT=full
C_VERSION=1.14.10-r3 RESULT_FORKOP=2.1.2-r29
opkg() { [ "$3" = '<<' ] && return 1; [ "$3" = '=' ] && return 1; }
decide_core
printf '%s|%s|%s' "$CORE_ACTION" "$CORE_DOWNGRADE" "$RESULT_CORE"
`);
        t.contains(result, channel == "stable" ? "install|1|1.14.10-r3" : "none|0|1.15.0~beta.4-r2");
    }
});

t.test("both native version spellings upgrade from stable to beta and compatibility is enforced", () => {
    for (let manager in [ "opkg", "apk" ]) {
        let result = shell(`
PM=` + manager + ` CORE_CHANNEL=beta VARIANT=base
CORE_OLD=1.14.10-r3 CORE_OLD_VARIANT=full C_VERSION=1.15.0-beta.4-r2
RESULT_FORKOP=2.1.2-r29 C_FORKOP_MIN=2.1.2-r28
opkg() {
    case "$2|$3|$4" in
      '1.14.10-r3|<<|1.15.0~beta.4-r2'|'2.1.2-r29|=|2.1.2-r28') return 0;;
      *) return 1;;
    esac
}
apk() { case "$3|$4" in '1.14.10-r3|1.15.0_beta4-r2') echo '<';; *) echo '>';; esac; }
decide_core
printf '%s|%s|%s' "$CORE_ACTION" "$RESULT_CORE" "$RESULT_VARIANT"
`);
        t.eq(result, "install|1.15.0-beta.4-r2|base");
    }
    t.contains(shell(`
RESULT_CORE=1.15.0-beta.4-r2 C_VERSION=$RESULT_CORE RESULT_FORKOP=2.1.2-r27 C_FORKOP_MIN=2.1.2-r28
older() { return 0; }
check_compatible
`, 1), "needs forkop 2.1.2-r28");
});

t.test("simulation and transaction restrict opkg downgrade permission to the core file", () => {
    let result = shell(`
PM=opkg CORE_DOWNGRADE=1 FILE_CORE=core.pkg FILE_FORKOP=forkop.pkg
capture() {
    out=$1; shift
    echo "$*"
    printf 'Downgrading sing-box-forkop on root\\nInstalling forkop (2.1.2-r29)\\n' >"$out"
}
perform() { shift; echo "$*"; }
cp() { :; }
removals() { :; }
drop_dependencies() { :; }
refresh_db() { :; }
gone() { :; }
dropped() { :; }
check_installed() { return "$1"; }
preflight
transaction
`);
    let lines = split(result, "\n");
    t.eq(length(filter(lines, (line) => index(line, "--force-downgrade") >= 0)), 2);
    for (let line in lines)
        if (index(line, "--force-downgrade") >= 0) {
            t.contains(line, "core.pkg");
            t.excludes(line, "forkop.pkg");
        }
});

t.test("channel resolution rejects mismatched manifests and console-only cores before package changes", () => {
    for (let mode in [ "mismatch", "console", "stable" ]) {
        let result = shell(`
CORE_CHANNEL=` + (mode == "stable" ? "stable" : "beta") + `
FORKOP_OLD=2.1.2-r29 CORE_OLD='' VARIANT=base
FORKOP_INSTALL_FROM_LUCI=1
fetch_release() {
    if [ "$1" = forkop ]; then F_VERSION=2.1.2-r29;
    else
        C_VERSION=1.15.0-beta.4-r2 C_TAG=v1.15.0-beta.4-r2
        printf '` + (mode == "console" ? '{"install_command":"console-required"}' : '{}') + `' >"$WORK/core.json"
    fi
}
discover_beta() { C_TAG=` + (mode == "mismatch" ? "v1.15.0-beta.3-r1" : "v1.15.0-beta.4-r2") + `; }
resolve_release
`, 1);
        t.contains(result, mode == "mismatch" ? "Beta manifest does not match" :
            mode == "console" ? "requires installation from a console" : "not a stable fork release");
    }
});

const console_only_release = `
FORKOP_INSTALL_FROM_LUCI=1
CORE_OLD_VARIANT=base APP_OLD=$FORKOP_OLD
fetch_release() {
    if [ "$1" = forkop ]; then F_VERSION=2.1.2-r29;
    else
        C_VERSION=$SELECTED_CORE C_TAG=v$SELECTED_CORE
        printf '%s' '{"install_command":"console-required"}' >"$WORK/core.json"
    fi
}
discover_beta() { C_TAG=v$SELECTED_CORE; }
vercmp() {
    if [ "$1" = "$2" ]; then echo 0; return; fi
    case "$1|$2" in
        '1.15.0~beta.4-r2|1.14.10-r3') echo 1;;
        '1.14.10-r3|1.15.0-beta.4-r2'|'2.1.2-r28|2.1.2-r29') echo -1;;
        *) echo "unexpected comparison: $1 $2" >&2; exit 9;;
    esac
}
`;

t.test("LuCI retains the core despite a console-only release, including during a Forkop update", () => {
    for (let row in [
        [ "", "1.15.0~beta.4-r2", "1.14.10-r3", "2.1.2-r29", "0" ],
        [ "", "1.15.0~beta.4-r2", "1.14.10-r3", "2.1.2-r28", "1" ],
        [ "stable", "1.14.10-r3", "1.14.10-r3", "2.1.2-r29", "0" ],
        [ "beta", "1.15.0-beta.4-r2", "1.15.0-beta.4-r2", "2.1.2-r29", "0" ]
    ]) {
        let result = shell("CORE_CHANNEL=" + row[0] + " CORE_OLD=" + row[1] +
            " SELECTED_CORE=" + row[2] + " FORKOP_OLD=" + row[3] + " VARIANT=base\n" +
            console_only_release + `
resolve_release
printf 'resolved=%s|%s|%s' "$CORE_ACTION" "$RESULT_CORE" "$NEED_FORKOP"
`);
        t.contains(result, "resolved=none|" + row[1] + "|" + row[4]);
        t.excludes(result, "requires installation from a console");
    }
});

t.test("LuCI still refuses selected console-only beta upgrades, stable rollbacks and build replacements", () => {
    for (let row in [
        [ "beta", "1.14.10-r3", "1.15.0-beta.4-r2", "base" ],
        [ "stable", "1.15.0~beta.4-r2", "1.14.10-r3", "base" ],
        [ "stable", "1.14.10-r3", "1.14.10-r3", "tiny" ]
    ]) {
        let result = shell("CORE_CHANNEL=" + row[0] + " CORE_OLD=" + row[1] +
            " SELECTED_CORE=" + row[2] + " VARIANT=" + row[3] + " FORKOP_OLD=2.1.2-r29\n" +
            console_only_release + "resolve_release\necho unexpected-success\n", 1);
        t.contains(result, "requires installation from a console");
        t.excludes(result, "unexpected-success");
    }
});

t.test("an explicit stable rollback cannot violate the installed Forkop minimum core requirement", () => {
    let result = shell(`
CORE_CHANNEL=stable VARIANT=base CORE_OLD=1.15.0_beta4-r2 CORE_OLD_VARIANT=base
C_VERSION=1.14.10-r3 RESULT_FORKOP=2.1.2-r30 F_CORE_MIN=1.15.0-beta.4-r2
vercmp() { if [ "$1" = 1.14.10-r3 ]; then echo -1; else echo 1; fi; }
decide_core
`, 1);
    t.contains(result, "needs sing-box-forkop 1.15.0-beta.4-r2");
});

t.test("API limits with a mirror identify token authentication and mirror asset failures stay pinned to the beta tag", () => {
    t.contains(shell(`
MIRROR=https://mirror.example GITHUB_TOKEN_OVERRIDE=github_pat_test
download() { return 3; }
discover_beta
`, 1), "request limit for this token");
    let result = shell(`
MIRROR=https://mirror.example C_TAG=v1.15.0-beta.4-r2 CORE_CHANNEL=beta
download() { echo "$1"; return 1; }
fetch_release core
`, 1);
    t.contains(result, "https://mirror.example/miuirussia/sing-box-forkop/releases/download/v1.15.0-beta.4-r2/release.json");
    t.contains(result, "Cannot download the information");
    t.excludes(result, "releases/latest");
});

// apk mkpkg is available in the Linux test image; every package and database stays in WORK.
if (exec.ok([ "sh", "-c", "command -v apk >/dev/null" ]))
t.test("real apk installs the selected published beta and explicitly returns to stable through installer transactions", () => {
    let result = shell(`
PM=apk EXT=apk ARCH=aarch64_generic QUIET=1
mkdir -p "$WORK/root" "$WORK/remote"
command apk mkpkg --info name:sing-box-forkop --info version:1.14.10-r3 --output "$WORK/stable.apk" || exit 9
command apk mkpkg --info name:sing-box-forkop --info version:1.15.0_beta4-r2 --output "$WORK/remote/sing-box-forkop_1.15.0-beta.4-r2_base_aarch64_generic.apk" || exit 9
apk() {
    if [ "$1" = add ]; then
        [ "$(id -u)" = 0 ] || set -- "$@" --usermode
        command apk --root "$WORK/root" --initdb "$@"
    else command apk --root "$WORK/root" "$@"; fi
}
apk add --allow-untrusted --no-network --repositories-file /dev/null "$WORK/stable.apk" >/dev/null || exit 9
printf '[]' >"$WORK/remote/empty"
printf '[{"tag_name":"v1.15.0-beta.4-r2","draft":false,"prerelease":true}]' >"$WORK/remote/list"
printf '{"schema":1,"name":"forkop","version":"2.1.2-r29","tag":"2.1.2-r29","requires":{"sing-box-forkop":"1.14.10-r3"}}' >"$WORK/remote/forkop.json"
printf '{"assets":[{"name":"release.json","url":"https://fixture/forkop.json"}]}' >"$WORK/remote/forkop.release"
printf '{"schema":1,"name":"sing-box-forkop","version":"1.15.0-beta.4-r2","tag":"v1.15.0-beta.4-r2","requires":{"forkop":"2.1.2-r28"}}' >"$WORK/remote/core.json"
printf '{"assets":[{"name":"release.json","url":"https://fixture/core.json"},{"name":"SHA256SUMS","url":"https://fixture/SHA256SUMS"},{"name":"sing-box-forkop_1.15.0-beta.4-r2_base_aarch64_generic.apk","url":"https://fixture/sing-box-forkop_1.15.0-beta.4-r2_base_aarch64_generic.apk"}]}' >"$WORK/remote/core.release"
(cd "$WORK/remote" && sha256sum *.apk >SHA256SUMS)
download() {
    case "$1" in
      */forkop/releases/latest) cp "$WORK/remote/forkop.release" "$2";;
      */sing-box-forkop/releases[?]*) cp "$WORK/remote/list" "$2";;
      */sing-box-forkop/releases/tags/v1.15.0-beta.4-r2) cp "$WORK/remote/core.release" "$2";;
      https://fixture/*) cp "$WORK/remote/\${1##*/}" "$2";;
      *) echo "unexpected download: $1"; exit 9;;
    esac
}
FORKOP_OLD=2.1.2-r29 APP_OLD=$FORKOP_OLD CORE_OLD=1.14.10-r3 CORE_OLD_VARIANT=base
parse_args --core-channel=beta --variant base
resolve_release
[ "$CORE_ACTION|$C_TAG|$RESULT_VARIANT" = 'install|v1.15.0-beta.4-r2|base' ] || exit 9
get_package core "$(core_file "$CORE_VARIANT")"
FILE_CORE=$GOT
# Keep the real transaction and apk commands; isolate router-global bookkeeping.
refresh_db() { : >"$WORK/db"; }
removals() { :; }
world_drop() { :; }
gone() { :; }
dropped() { :; }
check_installed() { return "$1"; }
detached() { "$@"; }
: >"$WORK/db"
preflight
transaction
grep -Fx 'V:1.15.0_beta4-r2' "$WORK/root/lib/apk/db/installed" || exit 9
# The default stable update retains the installed beta.
CORE_OLD=1.15.0_beta4-r2 C_VERSION=1.14.10-r3 CORE_CHANNEL='' CORE_ACTION=none
C_FORKOP_MIN=2.1.2-r28
RESULT_FORKOP=2.1.2-r29
decide_core
[ "$CORE_ACTION" = none ] || exit 9
# An explicit stable choice permits the native package downgrade.
CORE_CHANNEL=stable
decide_core
[ "$CORE_ACTION|$CORE_DOWNGRADE" = 'install|1' ] || exit 9
FILE_CORE=$WORK/stable.apk
preflight
transaction
grep -Fx 'V:1.14.10-r3' "$WORK/root/lib/apk/db/installed" || exit 9
`);
    t.contains(result, "V:1.15.0_beta4-r2");
    t.contains(result, "V:1.14.10-r3");
});

t.done();
