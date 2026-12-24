"""Actual OS safeStorage, using an unmodified SHA-verified Electron runtime.
Separate from immutable installed-app launch (no debug mode in production).
"""
from pathlib import Path
import json,os,secrets,subprocess,sys,tempfile,zipfile
from native_runtime import verify
from stage_runner import run_checked
here=Path(__file__).resolve().parent
rec=json.loads(Path(sys.argv[1]).read_bytes());archive=Path(sys.argv[2]).resolve()
target=verify(rec,archive)
with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as d:
    root=Path(d);runtime=root/'runtime';runtime.mkdir()
    if sys.platform=='darwin':
        subprocess.run(['ditto','-x','-k',archive,runtime],check=True)
        exe=runtime/'Electron.app/Contents/MacOS/Electron'
    else:
        with zipfile.ZipFile(archive) as z:z.extractall(runtime)
        exe=runtime/'electron.exe'
    profile=root/'vault';profile.mkdir()
    env=os.environ.copy()
    for k in tuple(env):
        if k.startswith('XIAOSI_FIXTURE_') or k in ('NODE_OPTIONS','ELECTRON_RUN_AS_NODE','ELECTRON_ENABLE_LOGGING','ELECTRON_LOG_FILE'):env.pop(k,None)
    env.update(XIAOSI_FIXTURE_DIR=str(profile),XIAOSI_FIXTURE_SYNTHETIC='invalid-fixture-'+secrets.token_hex(32))
    for phase in ('write','read-forget','absent'):
        env['XIAOSI_FIXTURE_PHASE']=phase
        print('Direct native safeStorage phase begin:',phase,flush=True)
        run_checked(exe,here/'secure-fixture',env,phase)
        if (profile/('phase-'+phase+'.ok')).read_text()!='ok':raise RuntimeError('Missing phase receipt')
    if (profile/'credentials/agentphone-v1.bin').exists():raise RuntimeError('Forget did not erase the fixture')
print('OS safeStorage passed: write / new process restore & forget / new process verify absent',target)
