"""Fetch the exact pinned archive once, for both native-only fixture processes."""
from pathlib import Path
import hashlib,json,os,platform,sys,urllib.request
RUNTIME='45.8.2'
PINS={
 'darwin-arm64':'4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e',
 'darwin-x64':'5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f',
 'win32-arm64':'5d12016a128e277d8f765daccd6102ceae349f526b6f77879fb7b75fe8a55e94',
 'win32-x64':'995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3',
}
def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()
def require_native(rec):
    if os.environ.get('GITHUB_ACTIONS')!='true' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted':raise SystemExit('Hosted CI only')
    arch=platform.machine().lower()
    target=sys.platform+'-'+('arm64' if arch in ('aarch64','arm64') else 'x64' if arch in ('x86_64','amd64') else 'unsupported')
    if target not in PINS or rec['target']!=target or rec['upstreamRuntimeSHA256']!=PINS[target]:raise RuntimeError('Unexpected OS runtime architecture or digest')
    return target
def verify(rec,archive):
    target=require_native(rec)
    if sha(archive)!=PINS[target]:raise RuntimeError('Wrong official runtime SHA256')
    return target
def main():
    rec=json.loads(Path(sys.argv[1]).read_bytes());out=Path(sys.argv[2]).resolve()
    target=require_native(rec)
    if not out.is_relative_to(Path(os.environ['RUNNER_TEMP']).resolve()):raise RuntimeError('Write outside runner temp refused')
    asset=f'electron-v{RUNTIME}-{target}.zip';url=f'https://github.com/electron/electron/releases/download/v{RUNTIME}/{asset}'
    with urllib.request.urlopen(url,timeout=150) as response,out.open('xb') as f:
        for block in iter(lambda:response.read(1024*1024),b''):f.write(block)
    verify(rec,out)
    print('Native fixture runtime SHA256 checked against pinned official archive:',target,flush=True)
if __name__=='__main__':main()
