"""Stage only the 11 manifest-pinned app source Git blobs for native UI fixture."""
from pathlib import Path
import hashlib,json,os,subprocess,sys
NAMES={'server.mjs','local-start.mjs','public/index.html','public/styles.css','public/app.js',
       'public/settings.js','public/brand-mark.svg','desktop/electron/main.mjs','desktop/electron/vault.mjs',
       'desktop/electron/policy.mjs','desktop/electron/outbound.cjs'}
manifest=json.loads(Path(sys.argv[1]).read_bytes())
out=Path(sys.argv[2]).resolve()
if not out.is_relative_to(Path(os.environ['RUNNER_TEMP']).resolve()):raise RuntimeError('Destination must be runner temp')
if set(manifest['appSourceSHA256'])!=NAMES:raise RuntimeError('Unexpected app manifest scope')
out.mkdir(exist_ok=False)
for name in sorted(NAMES):
    data=subprocess.check_output(['git','cat-file','blob','HEAD:'+name])
    if hashlib.sha256(data).hexdigest()!=manifest['appSourceSHA256'][name]:raise RuntimeError('Committed source mismatch: '+name)
    file=out/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(data)
print('Staged 11 exact committed Git blobs for separate renderer+OS vault fixture',flush=True)
