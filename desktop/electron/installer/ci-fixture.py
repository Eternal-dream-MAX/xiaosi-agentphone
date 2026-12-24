"""Synthetic tiny old MSI. Never ship; only on isolated installer validation runs."""
from pathlib import Path
import sys
import tempfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import installer as i

target,output=sys.argv[1:]
if target not in ('win32-x64','win32-arm64'):raise ValueError(target)
out=Path(output).resolve();out.parent.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory() as t:
    stage=Path(t);bundle=stage/'payload';bundle.mkdir()
    (bundle/i.EXE).write_bytes(b'Inert CI-only prior version fixture; never run.')
    (bundle/'retired-ci-file.txt').write_text('This old component must be removed on upgrade.')
    i.wix(stage,bundle,'0.0.1',target)
    i.compile_msi(stage,out,target,'0.0.1')
