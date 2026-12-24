"""Check Git repository provenance independently of the installed package."""
from pathlib import Path
import hashlib, subprocess

def sha(data):return hashlib.sha256(data).hexdigest()

def describe(data):
    crlf=data.count(b'\r\n')
    return {'sha256':sha(data),'bytes':len(data),'crlf':crlf,
            'lf':data.count(b'\n')-crlf,'cr':data.count(b'\r')-crlf}

def verify_sources(dest,manifest,source=Path('.')):
    """Never normalize actual installed bytes; CRLF diagnosis is a separate fact."""
    expected=manifest['appSourceSHA256']
    if len(expected)!=11:raise ValueError('Unexpected app source manifest scope')
    result={}
    for rel,want in sorted(expected.items()):
        # cat-file reads committed Git object bytes, not OS checkout conversions.
        blob=subprocess.check_output(['git','-C',str(source),'cat-file','blob','HEAD:'+rel])
        checkout=(source/rel).read_bytes()
        installed=(dest/rel).read_bytes()
        result[rel]={'expected':want,'git':describe(blob),'checkout':describe(checkout),'installed':describe(installed)}
        print('Source provenance:',rel,result[rel],flush=True)
        if sha(blob)!=want:raise ValueError('Committed Git blob mismatch: '+rel)
        if sha(installed)!=want:raise ValueError('Installed byte mismatch: '+rel)
        if sha(checkout)!=want:
            # It is explicitly not an installed byte mismatch; saved evidence
            # tells us if CRLF conversion (or other mutation) changed checkout.
            print('Native checkout differs from committed blob (not installation): '+rel,flush=True)
    return result
