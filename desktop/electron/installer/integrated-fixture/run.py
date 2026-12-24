"""Extra native UI/OS vault fixture proposal. No external network or changed production files."""
import argparse
import hashlib
import json
import os
import platform
import subprocess
import sys
import tempfile
import threading
import zipfile
from pathlib import Path

TARGETS = {
    "darwin-arm64": "4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e",
    "darwin-x64": "5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f",
    "win32-arm64": "5d12016a128e277d8f765daccd6102ceae349f526b6f77879fb7b75fe8a55e94",
    "win32-x64": "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3",
}
FILES = {
    "server.mjs", "local-start.mjs", "public/index.html", "public/styles.css",
    "public/app.js", "public/settings.js", "public/brand-mark.svg",
    "desktop/electron/main.mjs", "desktop/electron/vault.mjs", "desktop/electron/policy.mjs",
    "desktop/electron/outbound.cjs",
}
PHASES = ("enter-save", "restore-forget", "forgotten-restart")
STAGES = frozenset("""
entry source-verified profile-configured ready-registered ready source-imported
vault-probe-start vault-probe-returned vault-state-ok reprobe-start reprobe-ok
seal-start seal-ok write-start write-ok read-start read-ok forget-start forget-ok
loopback-start loopback-ready renderer-start renderer-ready ui-save-wait ui-save-ok
ui-restore-wait ui-restore-ok ui-forget-wait ui-forget-ok ui-absent-wait ui-absent-ok
quit-start quit-ok
""".split())
MAX_LINE = 256
MAX_VISIBLE_STAGES = 64

class StageLog:
    """Consume bounded chunks from BOTH pipes; print only exact whitelisted stages."""
    def __init__(self, phase):
        self.phase=phase;self.last="no-entry-marker";self.seen=set()
        self.visible=0;self.bytes=0;self.lock=threading.Lock()
    def accept(self, line):
        try: line=line.decode("ascii").strip()
        except UnicodeError:return
        prefix=f"AP_UI_STAGE {self.phase} "
        if not line.startswith(prefix):return
        stage=line[len(prefix):]
        if stage not in STAGES:return
        with self.lock:
            self.last=stage;self.seen.add(stage)
            if self.visible<MAX_VISIBLE_STAGES:
                self.visible+=1
                print(f"Native UI stage: {self.phase} / {stage}",flush=True)
    def drain(self, stream):
        # No unbounded line reads. Truncate/discard any overlong or non-marker line.
        line=bytearray();overflow=False
        try:
            for chunk in iter(lambda:stream.read(4096),b""):
                with self.lock:self.bytes+=len(chunk)
                for byte in chunk:
                    if byte==10:
                        if not overflow:self.accept(bytes(line))
                        line.clear();overflow=False
                    elif not overflow:
                        if len(line)==MAX_LINE:line.clear();overflow=True
                        else:line.append(byte)
            if line and not overflow:self.accept(bytes(line))
        except (OSError,ValueError):
            return
    def merge_ledger(self, path):
        # Detached Windows GUI processes might not inherit stdout. Consult the
        # disposable fixed-label ledger, never arbitrary process output or secrets.
        if not path.is_file():return
        with path.open("rb") as file:raw=file.read(4097)
        require(len(raw)<=4096,"Native stage ledger exceeds limit")
        lines=raw.decode("ascii").splitlines()
        require(0<len(lines)<=MAX_VISIBLE_STAGES and all(stage in STAGES for stage in lines),
                "Native stage ledger contains unexpected data")
        with self.lock:
            for stage in lines:
                if stage not in self.seen and self.visible<MAX_VISIBLE_STAGES:
                    self.visible+=1
                    print(f"Native UI stage: {self.phase} / {stage} (ledger)",flush=True)
                self.seen.add(stage);self.last=stage
    def summary(self):
        with self.lock:return f"last-stage={self.last}; child-output-bytes={self.bytes}; only whitelisted labels printed"
    def complete(self):
        common={"entry","ready-registered","ready","vault-state-ok","loopback-ready","renderer-ready","quit-ok"}
        phase_need={
            "enter-save":{"seal-ok","write-ok","ui-save-ok"},
            "restore-forget":{"read-ok","ui-restore-ok","forget-ok","ui-forget-ok"},
            "forgotten-restart":{"ui-absent-ok"},
        }[self.phase]
        with self.lock:return (common|phase_need) <= self.seen

def require(ok, label):
    if not ok:
        raise RuntimeError(label)
def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()
def verify_manifest(source, manifest):
    require(manifest["version"] == "1.2.0", "Wrong frozen app version")
    target = manifest["target"]
    require(target in TARGETS and manifest["upstreamRuntimeSHA256"] == TARGETS[target], "Unpinned Electron archive")
    expected = manifest["appSourceSHA256"]
    require(set(expected) == FILES, "Not exactly 11 frozen app sources")
    for name in sorted(FILES):
        require(sha(source/name) == expected[name], f"Frozen source mismatch: {name}")
    return target
def host_target():
    machine=platform.machine().lower()
    require(machine in ("x86_64","amd64","arm64","aarch64"), "Unsupported machine")
    return f"{sys.platform}-{'arm64' if machine in ('arm64','aarch64') else 'x64'}"
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--source",required=True,type=Path,help="Frozen candidate source directory")
    ap.add_argument("--manifest",required=True,type=Path,help="Exact immutable installer manifest for this OS and architecture")
    ap.add_argument("--runtime-zip",type=Path,help="Existing official Electron 45.8.2 archive; this fixture does not download")
    ap.add_argument("--verify-only",action="store_true",help="Read-only source and optional ZIP hash check (any OS)")
    args=ap.parse_args()
    source=args.source.resolve(strict=True); manifest_path=args.manifest.resolve(strict=True)
    manifest=json.loads(manifest_path.read_text(encoding="utf-8"))
    target=verify_manifest(source,manifest)
    runtime=args.runtime_zip.resolve(strict=True) if args.runtime_zip else None
    if runtime:
        require(sha(runtime)==TARGETS[target],"Electron ZIP SHA-256 mismatch")
    if args.verify_only:
        print(f"Verified 11 frozen source hashes for {target}; native workflow NOT executed")
        return
    require(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted",
            "Native fixture is limited to disposable GitHub-hosted native runners")
    require(target==host_target() and runtime is not None, "Native architecture and verified local runtime required")
    temp=Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    here=Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="agentphone-integrated-vault-",dir=temp) as d:
        root=Path(d); profile=root/"profile";profile.mkdir(mode=0o700)
        (root/"fixture-marker.txt").write_text("disposable-vault-ui-fixture-v1",encoding="utf-8")
        dest=root/"runtime";dest.mkdir()
        if sys.platform=="darwin":
            subprocess.run(["ditto","-x","-k",str(runtime),str(dest)],check=True,timeout=120)
            exe=dest/"Electron.app/Contents/MacOS/Electron"
        else:
            with zipfile.ZipFile(runtime) as archive:
                archive.extractall(dest)
            exe=dest/"electron.exe"
        require(exe.is_file(),"Official Electron executable missing")
        env=os.environ.copy()
        # Electron child gets explicit isolated profile and candidate SHA manifest only.
        for k in tuple(env):
            if k.startswith("AP_UI_FIXTURE_") or k in ("NODE_OPTIONS","ELECTRON_RUN_AS_NODE","ELECTRON_ENABLE_LOGGING","ELECTRON_LOG_FILE"):
                env.pop(k,None)
        env.update(AP_UI_FIXTURE_PROFILE=str(profile),AP_UI_FIXTURE_SOURCE=str(source),AP_UI_FIXTURE_MANIFEST=str(manifest_path))
        digest=None; pids=set()
        for phase in PHASES:
            env["AP_UI_FIXTURE_PHASE"]=phase
            if digest:env["AP_UI_FIXTURE_EXPECTED_SHA"]=digest
            proc=subprocess.Popen([str(exe),str(here)],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
            stages=StageLog(phase)
            readers=[threading.Thread(target=stages.drain,args=(pipe,),daemon=True)
                     for pipe in (proc.stdout,proc.stderr)]
            for worker in readers:worker.start()
            timed_out=False
            try:
                result=proc.wait(timeout=100)
            except subprocess.TimeoutExpired:
                timed_out=True;proc.kill();result=proc.wait()
            finally:
                for worker in readers:worker.join(timeout=2)
            # Never print raw Electron output or exception strings from the child.
            stages.merge_ledger(root/(phase+".stages"))
            if timed_out:
                raise RuntimeError(f"Native phase timeout: {phase}; {stages.summary()}") from None
            require(result==0,f"Native phase failed: {phase}; exit={result}; {stages.summary()}")
            require(stages.complete(),f"Missing native lifecycle stage evidence: {phase}; {stages.summary()}")
            record=json.loads((root/(phase+".json")).read_text(encoding="utf-8"))
            require(record["phase"]==phase and record["target"]==target and record["sourceHashes"]==11,
                    "Invalid native phase receipt")
            require(record["pid"]==proc.pid and record["pid"] not in pids,"Distinct Electron host processes required")
            pids.add(record["pid"])
            require(record["localServerClosed"] and record["providerViolations"]==0,"Local closure or provider boundary failed")
            if phase=="enter-save":
                digest=record.pop("syntheticComparisonDigest")
                require(len(digest)==64 and all(c in "0123456789abcdef" for c in digest),"Comparison digest missing")
                require(record["ciphertextPresent"] and record["providerReadCount"]>=5,"First UI save not proved")
            elif phase=="restore-forget":
                require(not record["ciphertextPresent"] and record["providerReadCount"]>=5,"Restore and forget not proved")
            else:
                require(not record["ciphertextPresent"] and record["providerReadCount"]==0,"Unexpected restoration after forget")
            print(json.dumps(record,sort_keys=True),flush=True) # no key, comparison digest, account or profile path
        require(not (profile/"credentials/agentphone-v1.bin").exists(),"Forget file unexpectedly remains")
    print(f"Extra frozen-source native UI + real safeStorage lifecycle passed: {target}; not an installed-app E2E")
if __name__=="__main__":
    main()
