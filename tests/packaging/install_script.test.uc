let t = require("t");
let fs = require("fs");
let stub = require("stub");
let repo = require("repo");
let exec = require("core.exec");

// Run the real installer's functions with downloads and package manager commands replaced.
// Its main entry point never runs, so these tests touch only their temporary directory.
let source = replace(fs.readfile(repo.path("install.sh")), /\nmain "\$@"\s*$/, "\n");

function shell(body, expected_status, real_comparisons) {
    let dir = stub.tmpdir();
    let script = dir + "/test.sh";
    fs.writefile(script, source + "\nWORK=" + exec.command_line([ dir ]) + `
LOG=/dev/null
FORKOP_OLD=2.0.0 APP_OLD=2.0.0 I18N_OLD=2.0.0 CORE_OLD=1.14.4-r6 CORE_OLD_VARIANT=full
step() { :; }
log() { :; }
may_ask() { return 1; }
` + (real_comparisons ? "" : "vercmp() { echo 0; }\nolder() { return 1; }\n") + `
core_has_phobos() { return 0; }
download() { printf '%s\n' "$1" >>"$WORK/downloads"; : >"$2"; }
jsonfilter() {
    case "$*" in
        *@.install_command) printf '%s' "$INSTALL_COMMAND";;
        *) echo https://assets.example/release.json;;
    esac
}

read_manifest() {
    if [ "$2" = forkop ]; then printf '2.0.0\n2.0.0\n1.14.4-r6\n';
    else printf '1.14.4-r6\nv1.14.4-r6\n2.0.0\n'; fi
}
` + body);
    let result = exec.capture([ "/bin/sh", script ]);
    t.eq(result.status, expected_status ?? 0, result.stdout);
    return trim(result.stdout);
}

t.test("authenticated optional Accept headers parse with native curl", () => {
    let result = shell(`
GITHUB_TOKEN_OVERRIDE=github_pat_test
# Replace the final "-- URL" with --version, after all options have been parsed.
curl() {
    remaining=$#
    while [ "$remaining" -gt 2 ]; do
        argument=$1
        shift
        set -- "$@" "$argument"
        remaining=$((remaining - 1))
    done
    shift 2
    command curl "$@" --version
}
fetch https://api.github.com/repos/miuirussia/forkop/releases/assets/1 "$WORK/asset" application/octet-stream || {
    cat "$WORK/fetch.log"
    exit 1
}
fetch https://api.github.com/rate_limit "$WORK/api" || exit 1
fetch https://api.github.com/rate_limit "$WORK/api" '' || exit 1
echo native-curl-options-ok
`);
    t.contains(result, "native-curl-options-ok");
});

t.test("installer API downloads use the saved token or an environment override, keeping it away from other hosts", () => {
    let result = shell(`
uci() { echo github_pat_saved; }
curl() { cat; printf '%s\\n' "$@"; }
wget() { printf '%s\\n' "$@"; }
fetch https://api.github.com/repos/miuirussia/forkop/releases/latest "$WORK/api"
GITHUB_TOKEN_OVERRIDE=' github_pat_override '
fetch https://api.github.com/repos/miuirussia/forkop/releases/assets/1 "$WORK/asset" application/octet-stream
echo unauthenticated-downloads
fetch https://mirror.example/file "$WORK/mirror"
fetch https://mirror.example/file "$WORK/mirror" application/octet-stream
fetch https://api.github.com.evil.example/file "$WORK/other"
MIRROR=https://api.github.com
fetch https://api.github.com/mirror/file "$WORK/mirror"
`);
    let lines = split(result, "\n");
    t.eq(length(filter(lines, (line) => index(line, "github_pat_") != -1)), 2);
    t.eq(length(filter(lines, (line) => line == "Authorization: Bearer github_pat_saved")), 1);
    t.eq(length(filter(lines, (line) => line == "Authorization: Bearer github_pat_override")), 1);
    let downloads = split(result, "unauthenticated-downloads\n");
    t.contains(downloads[0], "--header\nAccept: application/octet-stream");
    t.excludes(downloads[0], "--header=Accept:");
    t.contains(downloads[1], "--header=Accept: application/octet-stream");
    t.excludes(downloads[1], "Authorization");
    t.excludes(result, "--location-trusted");
    t.excludes(shell(`
uci() { return 1; }
wget() { printf '%s\\n' "$@"; }
fetch https://api.github.com/rate_limit "$WORK/api"
`), "Authorization");
});

t.test("an authenticated standalone download without curl tells the user how to install it", () => {
    for (let manager in [ "apk", "opkg" ]) {
        let result = shell(`
PM=` + manager + `
GITHUB_TOKEN_OVERRIDE=github_pat_test
command() { return 1; }
fetch https://api.github.com/rate_limit "$WORK/api" 2>&1
`, 1);
        t.contains(result, "Install curl to use a GitHub token");
        t.contains(result, manager == "apk" ? "apk add curl" : "opkg install curl");
        t.excludes(result, "github_pat_test");
    }
});

t.test("reinstall selects installed releases and forces Forkop, its page, translation and the same core build", () => {
    let result = shell(`
parse_args --reinstall --quiet --lang ru
resolve_release
printf '%s\n' "$BAD_ARG|$REINSTALL|$NEED_FORKOP$NEED_APP$NEED_I18N|$CORE_ACTION|$CORE_REINSTALL|$RESULT_CORE|$RESULT_VARIANT|$OPKG_FLAGS"
cat "$WORK/downloads"
`);
    t.eq(split(result, "\n"), [
        "|1|111|install|1|1.14.4-r6|full|--force-reinstall",
        "https://api.github.com/repos/miuirussia/forkop/releases/tags/2.0.0",
        "https://assets.example/release.json",
        "https://api.github.com/repos/miuirussia/sing-box-forkop/releases/tags/v1.14.4-r6",
        "https://assets.example/release.json"
    ]);
});

t.test("reinstall resolves equivalent prerelease spellings with the real version comparison flow", () => {
    for (let release in [ "1.15.0-alpha.1-r1", "1.15.0-beta.4-r1", "1.15.0-rc.2-r3",
        "1.14.4-r30", "1.13.18-extended-2.6.5-f165" ]) {
        let spellings = uniq([ release, replace(release, /-(alpha|beta|rc)\./, "~$1."),
            replace(release, /-(alpha|beta|rc)\./, "_$1") ]);
        for (let manager in [ "opkg", "apk" ]) {
            for (let installed in spellings) {
                let result = shell(`
PM=` + manager + ` CORE_OLD=` + installed + `
# Only exact comparisons succeed here: the real vercmp/older functions must
# recognize equivalent release spellings before deciding to reinstall.
opkg() { [ "$1" = compare-versions ] && [ "$2" = "$4" ] && [ "$3" = '=' ]; }
apk() {
    if [ "$1" = add ]; then echo --force-reinstall;
    elif [ "$3" = "$4" ]; then echo '='; else echo '>'; fi
}
read_manifest() {
    if [ "$2" = forkop ]; then printf '2.0.0\\n2.0.0\\n%s\\n' '` + release + `';
    else printf '%s\\nv%s\\n' '` + release + `' '` + release + `'; fi
}
fail() { cat "$WORK/downloads"; echo "$2"; exit "$1"; }
parse_args --reinstall --quiet
resolve_release
printf '%s\\n' "$CORE_ACTION|$CORE_REINSTALL|$RESULT_CORE|$RESULT_VARIANT"
cat "$WORK/downloads"
`, 0, true);
                t.contains(result, "/releases/tags/v" + release, manager + " " + installed);
                t.contains(result, "install|1|" + release + "|full", manager + " " + installed);
                t.excludes(result, "/releases/latest");
            }
        }
    }
});

t.test("core ordering uses native prerelease versions for both package managers", () => {
    // Each row is one version in raw, opkg and apk spelling, ordered oldest first.
    let versions = [
        [ "1.13.18-extended-2.6.5-f165" ],
        [ "1.14.4-r30" ],
        [ "1.15.0-alpha.1-r1", "1.15.0~alpha.1-r1", "1.15.0_alpha1-r1" ],
        [ "1.15.0-beta.4-r1", "1.15.0~beta.4-r1", "1.15.0_beta4-r1" ],
        [ "1.15.0-beta.4-r2", "1.15.0~beta.4-r2", "1.15.0_beta4-r2" ],
        [ "1.15.0-beta.10-r1", "1.15.0~beta.10-r1", "1.15.0_beta10-r1" ],
        [ "1.15.0-rc.2-r1", "1.15.0~rc.2-r1", "1.15.0_rc2-r1" ],
        [ "1.15.0-r1" ],
        [ "1.15.0-r2" ]
    ];
    for (let manager in [ "opkg", "apk" ]) {
        let body = "PM=" + manager + "\nnative_rank() {\ncase \"$1\" in\n";
        for (let i = 0; i < length(versions); i++)
            body += (versions[i][manager == "apk" ? 2 : 1] ?? versions[i][0]) + ") echo " + i + ";;\n";
        body += `*) return 1;;
esac
}
# Invalid spellings fail, as native package managers do. The table supplies
# native ordering without teaching these fakes the installer's normalization.
opkg() {
    local left right
    left=$(native_rank "$2") && right=$(native_rank "$4") || return 1
    if [ "$3" = '=' ]; then [ "$left" -eq "$right" ]; else [ "$left" -lt "$right" ]; fi
}
apk() {
    local left right
    left=$(native_rank "$3") && right=$(native_rank "$4") || return 1
    if [ "$left" -eq "$right" ]; then echo '=';
    elif [ "$left" -lt "$right" ]; then echo '<'; else echo '>'; fi
}
`;
        let expected = [];
        for (let i = 0; i < length(versions); i++) {
            for (let left in versions[i]) {
                for (let right in versions[i]) {
                    body += "vercmp " + left + " " + right + "\n";
                    push(expected, "0");
                }
                if (i + 1 < length(versions)) {
                    for (let right in versions[i + 1]) {
                        body += "vercmp " + left + " " + right + "\nvercmp " + right + " " + left + "\n";
                        push(expected, "-1", "1");
                    }
                }
            }
        }
        body += `
check_compatible() { :; }
info() { :; }
CORE_OLD=1.14.4-r30 C_VERSION=1.15.0-beta.4-r1
decide_core
echo "$CORE_ACTION|$CORE_REINSTALL|$RESULT_CORE"
CORE_ACTION=none CORE_REINSTALL=0
CORE_OLD=1.15.0_beta4-r1 C_VERSION=1.15.0-beta.4-r2
decide_core
echo "$CORE_ACTION|$CORE_REINSTALL|$RESULT_CORE"
CORE_ACTION=none CORE_REINSTALL=0
CORE_OLD=1.15.0_beta10-r1 C_VERSION=1.15.0-beta.4-r2
decide_core
echo "$CORE_ACTION|$CORE_REINSTALL|$RESULT_CORE"
`;
        push(expected, "install|0|1.15.0-beta.4-r1", "install|0|1.15.0-beta.4-r2", "none|0|1.15.0_beta10-r1");
        let actual = split(shell(body, 0, true), "\n");
        t.eq(length(actual), length(expected), manager);
        for (let i = 0; i < length(expected); i++)
            t.eq(actual[i], expected[i], manager + " comparison " + i);
    }
});

t.test("reinstall still refuses a different prerelease revision", () => {
    let result = shell(`
CORE_OLD=1.15.0_beta4-r1
read_manifest() {
    if [ "$2" = forkop ]; then printf '2.0.0\\n2.0.0\\n';
    else printf '1.15.0-beta.4-r2\\nv1.15.0-beta.4-r2\\n'; fi
}
fail() { echo "$2"; exit "$1"; }
REINSTALL=1
resolve_release
`, 1, true);
    t.eq(result, "release");
});

t.test("a mirror supplies the installed releases, while a regular update still asks for latest", () => {
    t.eq(shell(`
REINSTALL=1 MIRROR=https://mirror.example
resolve_release
cat "$WORK/downloads"
`), "https://mirror.example/miuirussia/forkop/releases/download/2.0.0/release.json\n" +
        "https://mirror.example/miuirussia/sing-box-forkop/releases/download/v1.14.4-r6/release.json");
    let update = shell(`
resolve_release
printf '%s\n' "$NEED_FORKOP$NEED_APP$NEED_I18N|$CORE_ACTION|$CORE_REINSTALL|$OPKG_FLAGS"
cat "$WORK/downloads"
`);
    t.contains(update, "000|none|0|");
    t.contains(update, "https://api.github.com/repos/miuirussia/forkop/releases/latest");
    t.contains(update, "https://api.github.com/repos/miuirussia/sing-box-forkop/releases/latest");
});

t.test("reinstall asks for the interface translation and removes the old translation for English", () => {
    for (let russian in [ true, false ]) {
        let result = shell(`
REINSTALL=1 CORE_ACTION=install I18N=1
may_ask() { return 0; }
question_block() { :; }
ask() { printf '%s\n' "$1"; return ` + (russian ? "0" : "1") + `; }
choose_translation
plan_removals
printf '%s\n' "$I18N|$NEED_I18N|$REMOVE_PKGS"
`);
        t.eq(split(result, "\n"), [ "Install the Russian translation of the Forkop page?",
            russian ? "1|1|" : "0|0|luci-i18n-forkop-ru" ]);
    }
});

t.test("an explicit translation choice decides which package to keep without asking", () => {
    for (let choice in [ "keep", "ru", "en" ]) {
        let result = shell(`
parse_args --reinstall --translation=` + choice + `
CORE_ACTION=install
I18N=1 NEED_I18N=1
may_ask() { echo "unexpected prompt"; return 0; }
choose_translation
plan_removals
printf '%s\\n' "$BAD_ARG|$I18N|$NEED_I18N|$REMOVE_PKGS"
`);
        t.eq(result, choice == "en" ? "|0|0|luci-i18n-forkop-ru" : "|1|1|");
    }
    t.eq(shell(`
parse_args --reinstall --translation=ru
I18N_OLD=''
decide_forkop
choose_translation
printf '%s\\n' "$BAD_ARG|$I18N|$NEED_I18N"
`), "|1|1");
});

t.test("reinstall refuses a third-party package and an apk without reinstall support before downloading", () => {
    for (let fixture in [
        [ "FORK_URL=https://fork.example", "foreign_fork" ],
        [ "PM=apk\napk() { echo 'apk add help'; }", "apk_reinstall" ]
    ]) {
        t.eq(shell(fixture[0] + `
REINSTALL=1
download() { echo 'unexpected download'; }
fail() { printf '%s\\n' "$2"; exit "$1"; }
resolve_release
`, 1), fixture[1]);
    }
    t.contains(shell(`
REINSTALL=1 PM=apk
apk() { printf '%s\\n' '  --force-reinstall'; }
resolve_release
cat "$WORK/downloads"
`), "/releases/tags/2.0.0");
});

t.test("LuCI reinstall checks the installed release's console-only command before fetching the core", () => {
    let result = shell(`
REINSTALL=1 FORKOP_INSTALL_FROM_LUCI=1 INSTALL_COMMAND='sh installer-from-console.sh'
finish() { cat "$WORK/downloads"; printf '%s\\n' "$2"; exit "$1"; }
resolve_release
`, 1);
    t.eq(split(result, "\n"), [
        "[!] Forkop 2.0.0 installs only with this command in a console:",
        "sh installer-from-console.sh",
        "https://api.github.com/repos/miuirussia/forkop/releases/tags/2.0.0",
        "https://assets.example/release.json",
        "command_only"
    ]);
});

t.test("reinstall cannot be combined with removal or changing the core build", () => {
    for (let args in [ "--uninstall", "--variant tiny", "--variant" ])
        t.eq(shell("parse_args --reinstall " + args + "\nprintf '%s' \"$BAD_ARG\"\n"), "reinstall");
    for (let args in [ "--translation=ru", "--reinstall --translation=de", "--reinstall --translation=" ])
        t.eq(shell("parse_args " + args + "\nprintf '%s' \"$BAD_ARG\"\n"), "translation");
});

t.test("both package managers simulate and perform forced reinstalls, including the core", () => {
    for (let pm in [ "opkg", "apk" ]) {
        let result = shell(`
REINSTALL=1 PM=` + pm + ` CORE_REINSTALL=1 OPKG_FLAGS=--force-reinstall
FILE_CORE=core.pkg FILE_FORKOP=forkop.pkg FILE_APP=page.pkg FILE_I18N=ru.pkg
capture() {
    out=$1
    shift
    printf '%s\n' "$*"
    printf 'Installing forkop (2.0.0)\nInstalling luci-app-forkop (2.0.0)\nInstalling luci-i18n-forkop-ru (2.0.0)\n' >"$out"
}
perform() { shift; printf '%s\n' "$*"; }
cp() { :; }
removals() { :; }
world_drop() { :; }
drop_dependencies() { :; }
refresh_db() { :; }
gone() { :; }
dropped() { :; }
check_installed() { return "$1"; }
preflight
transaction
`);
        if (pm == "apk") {
            t.contains(result, "apk add --simulate --allow-untrusted --no-network --repositories-file /dev/null --force-reinstall core.pkg forkop.pkg page.pkg ru.pkg");
            t.contains(result, "detached apk add --allow-untrusted --no-network --repositories-file /dev/null --force-reinstall core.pkg forkop.pkg page.pkg ru.pkg");
        }
        else {
            t.contains(result, "opkg --noaction --force-depends --force-overwrite --force-space --force-reinstall install core.pkg forkop.pkg page.pkg ru.pkg");
            t.contains(result, "detached opkg install --force-reinstall --force-overwrite --force-space core.pkg");
            t.contains(result, "detached opkg install --force-overwrite --force-space --force-reinstall forkop.pkg page.pkg ru.pkg");
        }
    }
});

t.test("the r23 core refuses legacy Forkop while a joint r8/r23 upgrade is compatible", () => {
    // Package ordering is already covered by the version tests. Exercise the
    // installer's compatibility gate with the release's new declared minimum.
    for (let version in [ "2.1.2-r7", "2.1.2-r8" ]) {
        let legacy = version == "2.1.2-r7";
        let result = shell(`
RESULT_FORKOP=` + version + `
RESULT_CORE=1.14.4-r29 C_VERSION=1.14.4-r29 C_FORKOP_MIN=2.1.2-r8 F_CORE_MIN=1.14.4-r29
older() { [ "$1" = 2.1.2-r7 ] && [ "$2" = 2.1.2-r8 ]; }
fail() { echo "$2"; exit "$1"; }
check_compatible
echo compatible
`, legacy ? 1 : 0);
        t.eq(result, legacy ? "incompatible" : "compatible");
    }
});
t.done();
