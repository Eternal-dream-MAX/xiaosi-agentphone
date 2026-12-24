"""Bounded, allowlisted fixture diagnostics (test/build only)."""
import threading
import subprocess
from pathlib import Path
STAGES=frozenset("entry profile-configured ready-registered ready probe-start probe-returned probe-ok seal-start seal-ok write-start write-ok read-start read-ok forget-start forget-ok absent-start absent-ok receipt-ok failed".split())
MAX_LINE=256
MAX_VISIBLE_STAGES=64
class StageLog:
    """Consume bounded chunks from BOTH pipes; print only exact whitelisted stages."""
    def __init__(self, phase):
        self.phase=phase;self.last="no-entry-marker";self.seen=set()
        self.visible=0;self.bytes=0;self.lock=threading.Lock()
    def accept(self, line):
        try: line=line.decode("ascii").strip()
        except UnicodeError:return
        prefix=f"AP_VAULT_STAGE {self.phase} "
        if not line.startswith(prefix):return
        stage=line[len(prefix):]
        if stage not in STAGES:return
        with self.lock:
            self.last=stage;self.seen.add(stage)
            if self.visible<MAX_VISIBLE_STAGES:
                self.visible+=1
                print(f"Direct vault stage: {self.phase} / {stage}",flush=True)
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
    def summary(self):
        with self.lock:return f"last-stage={self.last}; child-output-bytes={self.bytes}; only whitelisted labels printed"
    def complete(self):
        common={"entry","ready-registered","ready","probe-start","probe-returned","probe-ok","receipt-ok"}
        phase_need={
            "write":{"seal-ok","write-ok"},
            "read-forget":{"read-ok","forget-ok"},
            "absent":{"absent-ok"},
        }[self.phase]
        with self.lock:return (common|phase_need) <= self.seen and "failed" not in self.seen

def run_checked(exe,fixture,env,phase):
    proc=subprocess.Popen([str(exe),str(fixture)],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
    stages=StageLog(phase)
    readers=[threading.Thread(target=stages.drain,args=(pipe,),daemon=True) for pipe in (proc.stdout,proc.stderr)]
    for worker in readers:worker.start()
    timed_out=False
    try:code=proc.wait(timeout=90)
    except subprocess.TimeoutExpired:
        timed_out=True;proc.kill();code=proc.wait()
    finally:
        for worker in readers:worker.join(timeout=2)
    # Independent bounded receipt handles Windows GUI-subsystem missing stdout.
    path=Path(env['XIAOSI_FIXTURE_DIR'])/('phase-'+phase+'.stages')
    if path.is_file():
        with path.open('rb') as f:raw=f.read(4097)
        if len(raw)>4096:raise RuntimeError('Oversize native phase stage receipt')
        prefix=f'AP_VAULT_STAGE {phase} '.encode('ascii')
        accepted={prefix+name.encode('ascii') for name in STAGES}
        lines=raw.splitlines()
        if len(lines)>64 or any(line not in accepted for line in lines):raise RuntimeError('Unexpected fixed-label native stage receipt')
        for line in lines:stages.accept(line)
    if timed_out:raise RuntimeError(f"Direct native phase timed out: {phase}; {stages.summary()}")
    if code!=0 or not stages.complete():raise RuntimeError(f"Direct native phase failed: {phase}; exit={code}; {stages.summary()}")
