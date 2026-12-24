"""Actual OS safeStorage, using an unmodified SHA-verified Electron runtime.
Separate from immutable installed-app launch (no debug mode in production).
"""
from pathlib import Path
import hashlib,json,os,platform,secrets,subprocess,sys,tempfile,urllib.request,zipfile
if os.environ.get('GITHUB_ACTIONS')!='true' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted':raise SystemExit('Hosted CI only')
here=Path(__file__).resolve().parent
rec=json.loads(next(Path(sys.argv[1]).glob('*.json')).read_bytes())
target=rec['target'];assert sys.platform in ('darwin','win32') and target.startswith(sys.platform)
assert (platform.machine().lower() in ('arm64','aarch64'))==target.endswith('arm64')
# Manifest digest and source must agree with the immutable package under test.
version='45.8.2'
asset=f'electron-v{version}-{target}.zip'
with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as d:
    root=Path(d); archive=root/'runtime.zip';runtime=root/'runtime';runtime.mkdir()
    url='https://github.com/electron/electron/releases/download/v'+version+'/'+asset
    with urllib.request.urlopen(url,timeout=120) as resp,archive.open('wb') as f:
        h=hashlib.sha256()
        for block in iter(lambda:resp.read(1024*1024),b''):f.write(block);h.update(block)
    if h.hexdigest()!=rec['upstreamRuntimeSHA256']:raise ValueError('untrusted runtime')
    if sys.platform=='darwin':
        subprocess.run(['ditto','-x','-k',archive,runtime],check=True)
        exe=runtime/'Electron.app/Contents/MacOS/Electron'
    else:
        with zipfile.ZipFile(archive) as z:z.extractall(runtime)
        exe=runtime/'electron.exe'
    profile=root/'vault';profile.mkdir()
    env=os.environ.copy();env.update(XIAOSI_FIXTURE_DIR=str(profile),XIAOSI_FIXTURE_SYNTHETIC='invalid-fixture-'+secrets.token_hex(32))
    for phase in ('write','read-forget','absent'):
        env['XIAOSI_FIXTURE_PHASE']=phase
        subprocess.run([str(exe),str(here/'secure-fixture')],env=env,check=True,timeout=90)
        assert (profile/('phase-'+phase+'.ok')).read_text()=='ok'
    if (profile/'credentials/agentphone-v1.bin').exists():raise RuntimeError('Forget did not erase the fixture')
print('OS safeStorage passed: write / new process restore & forget / new process verify absent',target)
