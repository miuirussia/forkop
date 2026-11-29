#!/usr/bin/env python3
"""Exercise real uloop children/cancellation against an independently built core.

Run on Linux with ucode v0.0.20250529 built WITH ULOOP_SUPPORT, Python 3,
and sing-box-forkop containing the desync probe CLI:
    python3 tests/service/desync-runtime.py --core /path/to/sing-box

Only UCI is faked. The backend, uloop processes/timers, core, HTTP server,
Clash API authorization and signals are real. No installed service is changed.
"""
import argparse
import http.server
import json
import os
from pathlib import Path
import shlex
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request


ROOT = Path(__file__).resolve().parents[2]


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Target(http.server.BaseHTTPRequestHandler):
    hits = []
    hosts = []
    entered = threading.Event()
    release = threading.Event()

    def do_GET(self):
        self.hits.append(self.path)
        self.hosts.append(self.headers.get("Host"))
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/ok")
            self.end_headers()
            return
        if self.path == "/hang" or (self.path == "/sweep-deadline" and self.hits.count(self.path) > 2):
            self.entered.set()
            self.release.wait(20)
        try:
            self.send_response(200)
            self.send_header("Content-Length", "4096")
            self.end_headers()
            self.wfile.write(b"x" * 4096)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", required=True, type=Path)
    args = parser.parse_args()
    core = args.core.resolve()
    subprocess.run(["ucode", "-e", 'require("uloop");'], check=True)
    caps = json.loads(subprocess.check_output([str(core), "desync", "capabilities"]))
    assert caps["capability"] == "forkop-desync-v1" and caps["supported"]
    assert "--dns-server" in subprocess.check_output([str(core), "desync", "probe", "--help"], text=True)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Target)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    active = None
    with tempfile.TemporaryDirectory(prefix="forkop-desync-runtime-") as tmp:
        directory = Path(tmp)
        (directory / "fakes").mkdir()
        shutil.copy(ROOT / "tests/fakes/uci.uc", directory / "fakes/uci.uc")
        entry = directory / "entry.uc"
        wrapper = directory / "forkop"
        fixture_file = directory / "fixture.json"
        fixture_file.write_text(json.dumps({"settings": {"dns_server": "1.1.1.1", "bootstrap_dns_server": "1.1.1.1"},
                                           "section": [{".name": "dpi", "action": "desync", "desync_options": '{"preset":"split"}'}]}))
        entry.write_text('''let fs=require("fs");
let root=getenv("FORKOP_DESYNC_RUNTIME_DIR");
require("fixture").seed(json(fs.readfile(root+"/fixture.json")));
let features=require("singbox.features");
features.paths.binary=getenv("FORKOP_DESYNC_RUNTIME_CORE");
// Development binaries may have no release ldflag; all capabilities/checks remain real.
features.version=()=>require("core.constants").SB_REQUIRED_VERSION;
features.desync_capabilities=()=>json(require("core.exec").output([features.paths.binary,"desync","capabilities"]));
require("core.constants").FORKOP_BIN=root+"/forkop";
require("service.desync").paths.jobs=root+"/jobs";
exit(require("service.cli").main(ARGV,getenv("FORKOP_DESYNC_RUNTIME_LIB")));
''')
        wrapper.write_text("#!/bin/sh\nexec ucode " + " ".join(map(shlex.quote, [
            "-L", str(directory / "fakes"), "-L", str(ROOT / "tests/lib"),
            "-L", str(ROOT / "forkop/files/usr/lib"), str(entry)])) + ' "$@"\n')
        wrapper.chmod(0o700)
        env = {**os.environ, "FORKOP_DESYNC_RUNTIME_DIR": str(directory),
               "FORKOP_DESYNC_RUNTIME_CORE": str(core), "FORKOP_DESYNC_RUNTIME_LIB": str(ROOT / "forkop/files/usr/lib")}

        def call(method, payload=None, timeout=10):
            result = subprocess.run([str(wrapper), "desync_" + method, json.dumps(payload or {})],
                                    env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
            assert result.stdout, result.stderr
            value = json.loads(result.stdout)
            assert value["success"], value
            return value

        def wait_job(job, state, timeout=5):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                value = call("tune_progress", {"id": job["id"]})
                if value["state"] != "running":
                    assert value["state"] == state, value
                    assert list((directory / "jobs" / job["id"]).iterdir()) == [directory / "jobs" / job["id"] / "job.json"]
                    return value
                time.sleep(0.05)
            raise AssertionError("job did not finish: " + job["id"])

        port = free_port()
        active_config = directory / "active.json"
        active_config.write_text(json.dumps({"log": {"disabled": True},
            "outbounds": [{"type": "desync", "tag": "active-dpi", "preset": "split", "auto_tune": False}],
            "experimental": {"clash_api": {"external_controller": f"127.0.0.1:{port}", "secret": "backend-test-secret"}}}))
        before = active_config.read_bytes()
        active_log = (directory / "active.log").open("w+")
        active = subprocess.Popen([str(core), "run", "-c", str(active_config)], stdout=active_log, stderr=active_log)

        def api(method="GET", auth=True):
            headers = {"Authorization": "Bearer backend-test-secret"} if auth else {}
            return urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}/desync", headers=headers, method=method), timeout=2)

        try:
            deadline = time.monotonic() + 5
            while True:
                try:
                    with api() as response:
                        initial = json.load(response)
                    break
                except (urllib.error.URLError, ConnectionError):
                    if time.monotonic() >= deadline:
                        active_log.seek(0)
                        raise AssertionError(active_log.read())
                    time.sleep(0.05)
            try:
                api(auth=False)
                raise AssertionError("unauthenticated core diagnostics accepted")
            except urllib.error.HTTPError as error:
                assert error.code == 401, error.code
            assert "active-dpi" in initial["outbounds"]
            candidate = {"preset": "custom", "mode": "split", "split_pos": "1", "auto_tune": False}
            request = {"section": "dpi", "protocol": "http", "target": f"http://127.0.0.1:{server.server_port}/ok",
                       "candidates": [candidate], "timeout": 3, "max_bytes": 2048, "repetitions": 2}
            job = call("tune_start", request)
            result = wait_job(job, "completed", timeout=10)
            assert len(result["results"]) == 2 and all(item["success"] for item in result["results"]), result
            assert all(item["bytes"] == 2048 for item in result["results"]), result
            assert Target.hits.count("/ok") == 2, Target.hits

            adaptive = call("tune_start", {**request, "probe_mode": "adaptive", "repetitions": 1,
                "sni": "probe.example", "http_host": "www.probe.example",
                "candidates": [{"preset": "auto", "adaptive": {"max_attempts": 2}}]})
            result = wait_job(adaptive, "completed", timeout=10)
            selected = result["results"][0]
            assert selected["success"] and selected["selected_strategy"], result
            assert selected["options"]["auto_tune"] is False and selected["options"]["preset"] == "custom", result
            assert not ({"adaptive", "routing_mark", "bind_interface", "domain_resolver", "type", "tag"} & selected["options"].keys()), result
            assert selected["server_name"] == "probe.example" and selected["http_host"] == "www.probe.example", result
            assert Target.hosts[-1] == "www.probe.example", Target.hosts

            sweep = call("tune_start", {**request, "probe_mode": "sweep", "repetitions": 1})
            result = wait_job(sweep, "completed", timeout=10)
            assert result["completed"] == result["total"] == 2, result
            assert result["selected"] == "direct" and result["improved_over_direct"] is False, result
            assert result["resolved_address"] == f"127.0.0.1:{server.server_port}", result
            assert result["results"][0]["baseline"] is True and result["results"][0]["success"], result
            assert result["results"][1]["baseline"] is False and result["results"][1]["success"], result

            # The UDP decoy is unused by this HTTP probe but remains a valid part
            # of the strategy and is repeated in the core's full Sweep report.
            large_candidate = {**candidate, "udp_mode": "auto", "udp_fake_payload": "AAAA" * 950, "udp_repeats": 1}
            checked = json.loads(subprocess.check_output([str(core), "desync", "check", json.dumps(large_candidate)]))
            assert 3800 < len(json.dumps(checked, separators=(",", ":")).encode()) <= 4096
            large = call("tune_start", {**request, "probe_mode": "sweep", "repetitions": 5,
                "candidates": [large_candidate] * 32}, timeout=60)
            result = wait_job(large, "completed", timeout=60)
            assert result["completed"] == result["total"] == len(result["results"]) == 165, (result["state"], result.get("error"), result["completed"])
            assert all(item["success"] for item in result["results"]), "large Sweep lost successful trials"
            assert result["results"][-1]["options"]["udp_fake_payload"] == large_candidate["udp_fake_payload"]

            limited = call("tune_start", {**request, "probe_mode": "sweep", "repetitions": 1,
                "target": f"http://127.0.0.1:{server.server_port}/sweep-deadline", "timeout": 15,
                "max_duration": 2, "candidates": [candidate] * 8})
            result = wait_job(limited, "failed", timeout=5)
            assert result["error"] == "Probe timed out", result
            assert 2 <= result["completed"] < result["total"], result
            assert all(item["success"] and item["bytes"] == 2048 and item["duration_ms"] > 0 for item in result["results"][:2]), result
            assert all(not item["success"] for item in result["results"][2:]), result

            redirected = call("tune_start", {**request, "target": f"http://127.0.0.1:{server.server_port}/redirect", "repetitions": 1})
            result = wait_job(redirected, "completed", timeout=5)
            failed = result["results"][0]
            assert failed["success"] is False and failed["status"] == 302, result
            assert failed["error_kind"] == failed["stage"] == "redirect", result
            assert failed["redirect_url"] == request["target"], result

            Target.entered.clear()
            hanging = call("tune_start", {**request, "target": f"http://127.0.0.1:{server.server_port}/hang", "timeout": 15})
            assert Target.entered.wait(3), "probe did not reach the HTTP target"
            metadata = json.loads((directory / "jobs" / hanging["id"] / "job.json").read_text())
            child_pid = metadata["child_pid"]
            call("tune_cancel", {"id": hanging["id"]})
            result = wait_job(hanging, "cancelled", timeout=3)
            assert result["completed"] == 0, result
            assert not Path(f"/proc/{child_pid}").exists(), "cancelled core child survived"

            Target.entered.clear()
            hanging = call("tune_start", {**request, "probe_mode": "sweep", "target": f"http://127.0.0.1:{server.server_port}/hang", "timeout": 15})
            assert Target.entered.wait(3), "Sweep baseline did not reach the HTTP target"
            metadata = json.loads((directory / "jobs" / hanging["id"] / "job.json").read_text())
            child_pid = metadata["child_pid"]
            call("tune_cancel", {"id": hanging["id"]})
            wait_job(hanging, "cancelled", timeout=3)
            assert not Path(f"/proc/{child_pid}").exists(), "cancelled Sweep child survived"

            Target.entered.clear()
            timed = call("tune_start", {**request, "target": f"http://127.0.0.1:{server.server_port}/hang", "timeout": 1, "repetitions": 1})
            result = wait_job(timed, "completed", timeout=4)
            assert result["results"][0]["success"] is False, result
            assert active.poll() is None and active_config.read_bytes() == before
            with api() as response:
                assert json.load(response) == initial, "probes changed active learning/configuration"
            with api("DELETE") as response:
                assert response.status == 200
            print("PASS real worker HTTP, Adaptive winning recipe, SNI/Host, Sweep baseline and same IP, 32 large candidates x 5 trials, partial Sweep deadline results, redirects, byte cap, progress, cancellation/reaping, timeout, isolated active core and authenticated diagnostics/cache clear")
        finally:
            for metadata_file in (directory / "jobs").glob("*/job.json"):
                value = json.loads(metadata_file.read_text())
                if value["state"] == "running":
                    call("tune_cancel", {"id": value["id"]})
                    wait_job(value, "cancelled", timeout=3)
            active.terminate()
            active.wait(timeout=5)
            active_log.close()
            Target.release.set()
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
