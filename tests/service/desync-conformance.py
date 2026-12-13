#!/usr/bin/env python3
"""Exercise Forkop interchange and validation with an independently built core.

Run on Linux: python3 tests/service/desync-conformance.py --core /path/to/sing-box
Only isolated CLI commands run; no service or configuration is changed.
"""
import argparse
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", required=True, type=Path)
    core = str(parser.parse_args().core.resolve())

    def cli(verb, value=None):
        argv = [core, "desync", verb]
        if value is not None:
            argv.append(value if isinstance(value, str) else json.dumps(value))
        return subprocess.run(argv, text=True, capture_output=True, timeout=5)

    caps = cli("capabilities")
    assert caps.returncode == 0, caps.stderr
    capabilities = json.loads(caps.stdout)
    prefix = ('let f=require("singbox.features"); f.paths.binary=' + json.dumps(core) + ';'
              'f.desync_capabilities=()=>json(' + json.dumps(caps.stdout) + ');'
              'let d=require("config.desync");')

    def ucode(source, service=False):
        libraries = ["-L", str(ROOT / "forkop/files/usr/lib")]
        if service:
            # Only UCI/ubus are faked: CLI parsing and engine checks still run in
            # the independently built core. It has no release version ldflags.
            libraries += ["-L", str(ROOT / "tests/fakes")]
            source = 'f.version=()=>f.DESYNC_REQUIRED_VERSION;' + source
        return subprocess.run(["ucode", *libraries, "-"],
                              input=prefix + source, text=True, capture_output=True, timeout=5)

    supported = ucode('if (!f.desync_capabilities_supported(f.desync_capabilities())) die("Unsupported editor contract");')
    assert supported.returncode == 0, supported.stderr

    def uci_roundtrip(value, expand=False):
        source = 'let value=json(' + json.dumps(json.dumps(value)) + ');'
        if expand:
            source += 'value=d.options({desync_options:sprintf("%J",value)});'
        source += 'd.validate(value); d.check_core(value); print(sprintf("%J",d.import_strategy(d.export_strategy(value))));'
        return ucode(source)

    def accepted(options):
        checked = cli("check", options)
        assert checked.returncode == 0, (options, checked.stderr)
        canonical = json.loads(checked.stdout)
        exported = cli("export", checked.stdout)
        assert exported.returncode == 0, exported.stderr
        again = cli("check", exported.stdout)
        assert again.returncode == 0 and json.loads(again.stdout) == canonical, (options, again.stderr)
        for value in (options, canonical):
            imported = cli("import", value)
            assert imported.returncode == 0, imported.stderr
            uci = uci_roundtrip(value)
            # Durations use the core's spelling; explicit false/zero fields survive.
            assert uci.returncode == 0 and json.loads(uci.stdout) == json.loads(imported.stdout), (value, uci.stdout, uci.stderr)

    if capabilities.get("editor_version") == 2:
        editor = json.loads(cli("describe").stdout)
        assert editor["version"] == 2
        for entry in editor["presets"]:
            accepted({"preset": entry["name"]})
            canonical = json.loads(cli("check", {"preset": entry["name"]}).stdout)
            assert canonical == entry["options"], entry["name"]
        for options in [
            {"profiles": [], "auto_tune": False},
            {"profiles": [{"network": "tcp", "stages": [{"kind": "split", "pos": "1,midsld"}]}], "auto_tune": False, "socket": {"wscale": 0}},
            {"preset": "auto", "adaptive": {"udp": False, "quic_fallback": False, "relearn": False, "verify_bytes": 1024}},
            {"profiles": [{"network": "udp", "payload": ["quic_initial"], "stages": [{"kind": "fake", "blob": "quic_initial_v2", "repeats": 2}]}], "auto_tune": False},
        ]:
            accepted(options)
        if "fallback" in capabilities["schema"]["properties"]:
            accepted({"preset": "auto", "fallback": "Backup"})
            invalid = {"preset": "split", "auto_tune": False, "fallback": "Backup"}
            assert cli("check", invalid).returncode != 0, invalid
            assert uci_roundtrip(invalid).returncode != 0, invalid
        for options in [{"mode": "split"}, {"preset": "custom"}, {"profiles": [{"network": "tcp", "stages": []}]}, {"socket": {"wscale": 15}}, {"adaptive": {"verify_bytes": 1}}, {"routing_mark": 1}]:
            assert cli("check", options).returncode != 0, options
            assert uci_roundtrip(options).returncode != 0, options
        for text in ['preset=split auto_tune=false', json.dumps({"strategy": "preset=split auto_tune=true", "auto_tune": False})]:
            source = ('let service=require("service.desync"); print(sprintf("%J",service.dispatch("desync_validate",' + json.dumps(json.dumps({"source": text})) + ')));')
            response = ucode(source, service=True)
            assert response.returncode == 0, response.stderr
            result = json.loads(response.stdout)
            assert result["success"] and result["options"]["auto_tune"] is False, result
        print(f"PASS v2: {len(editor['presets'])} actual presets, explicit direct programs, TCP/UDP stages, socket zero, independent learning, bounds and raw imports")
        return

    fooling = json.loads((ROOT / "tests/fixtures/desync_fooling.json").read_text())
    for token in fooling["accepted"]:
        accepted({"preset": "custom", "mode": "fake_split", "fooling": token,
                  "auto_tune": False, "seqovl": 0})
    for token in fooling["rejected"]:
        value = {"mode": "fake_split", "fooling": token}
        assert cli("check", value).returncode != 0, token
        assert uci_roundtrip(value).returncode != 0, token
    for case in fooling["exports"]:
        result = cli("export", case["options"])
        assert result.returncode == 0 and result.stdout.strip() == case["strategy"], result.stdout

    for fixture in ["desync_extensions.json", "desync_chain.json"]:
        contract = json.loads((ROOT / "tests/fixtures" / fixture).read_text())
        for options in contract["accepted"]:
            accepted(options)
        for options in contract["rejected"]:
            assert cli("check", options).returncode != 0, options
            assert uci_roundtrip(options).returncode != 0, options
        for case in contract["imports"]:
            actual = uci_roundtrip(case["input"], expand=True)
            expected = cli("import", case["options"])
            assert actual.returncode == expected.returncode == 0, (case, actual.stderr, expected.stderr)
            assert json.loads(actual.stdout) == json.loads(expected.stdout), (case, actual.stdout, expected.stdout)
        for options in contract["rejected_imports"]:
            assert cli("check", options).returncode != 0, options
            assert uci_roundtrip(options, expand=True).returncode != 0, options
        print(f"PASS {fixture}: {len(contract['accepted'])} accepted, {len(contract['rejected'])} rejected; core/UCI interchange and effective overrides")

    def rpc(request):
        source = ('let service=require("service.desync"); print(sprintf("%J",'
                  'service.dispatch("desync_validate",' + json.dumps(json.dumps(request)) + ')));')
        response = ucode(source, service=True)
        assert response.returncode == 0, response.stderr
        return json.loads(response.stdout)

    for options in [{}, {"mode": "split", "adaptive": {"max_attempts": 2}},
                    {"preset": "", "mode": "split", "auto_tune": False, "seqovl": 0}]:
        reply = rpc({"options": options})
        assert reply["success"], reply
        runtime = ucode('print(sprintf("%J",d.options({desync_options:' +
                        json.dumps(json.dumps(options)) + '})));')
        assert runtime.returncode == 0, runtime.stderr
        assert reply["strategy"] == json.loads(runtime.stdout), (options, reply)
        expected = cli("check", runtime.stdout)
        assert expected.returncode == 0 and reply["options"] == json.loads(expected.stdout), reply

    for source in ["mode=split repeats=1 auto_tune=false", "", "mode=split\nseqovl=0",
                   json.dumps({"strategy": "preset=GT2 auto_tune=true quic_repeats=4",
                               "preset": "", "udp_mode": "auto", "auto_tune": False,
                               "quic_repeats": 0, "quic_desync": False})]:
        reply = rpc({"source": source})
        assert reply["success"], (source, reply)
        assert "strategy" not in reply["strategy"], reply
        expected = cli("check", reply["strategy"])
        assert expected.returncode == 0 and reply["options"] == json.loads(expected.stdout), reply
    for source in ["repeats=1.0", "mode=split mode=fake", 'routing_mark=1',
                   '{"bind_interface":"wan"}', "x" * 32769]:
        assert not rpc({"source": source})["success"], source
    print("PASS read-only RPC: shared defaults, raw core syntax, overrides, bounds and socket ownership")

    described = cli("describe")
    assert described.returncode == 0, described.stderr
    editor = json.loads(described.stdout)
    assert editor["version"] == 1
    assert {entry["name"] for entry in editor["presets"]} == set(capabilities["presets"])
    for entry in editor["presets"]:
        accepted({"preset": entry["name"]})
        canonical = cli("check", {"preset": entry["name"]})
        assert json.loads(canonical.stdout) == entry["options"], entry["name"]
    print(f"PASS dynamic editor contract: {len(editor['presets'])} preset recipes match actual core defaults; no pinned catalogue required")


if __name__ == "__main__":
    main()
