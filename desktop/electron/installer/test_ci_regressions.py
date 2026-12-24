"""Fast deterministic tests of CI tooling; actual OS checks are separate."""
import hashlib,io,os,subprocess,sys,tempfile,unittest
from pathlib import Path
import unittest.mock as mock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from native_brand import rasterize,png,icns,validate_logo,SVG_SHA256
from source_hashes import verify_sources
from stage_runner import StageLog
from native_runtime import PINS
from windows_inventory import packed_guid,verify_installed,verify_absent,verify_shell,USER_UNMANAGED
from build import TARGETS
class Gates(unittest.TestCase):
    def test_brand_pair(self):
        svg=Path(__file__).resolve().parents[3]/'public/brand-mark.svg'
        image=rasterize(svg)
        self.assertEqual(image.size,(1024,1024))
        self.assertEqual(image.getpixel((0,0))[3],0)
        self.assertTrue(png(image,256).startswith(bytes.fromhex('89504e47')))
        self.assertTrue(icns(image).startswith(b'icns'))
        with tempfile.TemporaryDirectory() as t:
            changed=Path(t)/'brand.svg';changed.write_bytes(svg.read_bytes()+b'\n')
            with self.assertRaisesRegex(ValueError,'SVG changed'):rasterize(changed)
        altered=image.copy()
        # A missing geometry/brand endpoint must be detected even with a
        # plausible RGBA PNG, not merely by generic dimensions.
        altered.putpixel((89*8,38*8),(0,0,0,255))
        with self.assertRaisesRegex(ValueError,'color/shape anchor changed'):validate_logo(altered)
        altered=image.copy();altered.putpixel((0,0),(0,0,0,255))
        with self.assertRaisesRegex(ValueError,'geometry|transparent'):validate_logo(altered)
    def test_crlf_provenance_and_reject_mutated_payload(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);repo=root/'repo';dest=root/'installed';repo.mkdir();dest.mkdir()
            def git(*args):return subprocess.run(['git','-C',repo,*args],check=True,capture_output=True)
            git('init','-q');git('config','core.autocrlf','false')
            manifest={'appSourceSHA256':{}}
            for n in range(11):
                rel=f'file{n}.mjs';original=b'first\nsecond\n'
                (repo/rel).write_bytes(original);(dest/rel).write_bytes(original)
                manifest['appSourceSHA256'][rel]=hashlib.sha256(original).hexdigest()
            git('add','.');git('-c','user.email=test@example.invalid','-c','user.name=fixture','commit','-qm','fixture')
            # Windows checkout-only CRLF must not invalidate installed release bytes.
            (repo/'file4.mjs').write_bytes(b'first\r\nsecond\r\n')
            with mock.patch('builtins.print'):
                result=verify_sources(dest,manifest,repo)
            self.assertEqual(result['file4.mjs']['checkout']['crlf'],2)
            self.assertEqual(result['file4.mjs']['installed']['lf'],2)
            self.assertNotEqual(result['file4.mjs']['checkout']['sha256'],result['file4.mjs']['installed']['sha256'])
            (dest/'file4.mjs').write_bytes(b'first\r\nsecond\r\n')
            with mock.patch('builtins.print'):
                with self.assertRaisesRegex(ValueError,'Installed byte mismatch: file4'):verify_sources(dest,manifest,repo)
            (dest/'file4.mjs').write_bytes(b'first\nsecond\n')
            manifest['appSourceSHA256']['file4.mjs']='0'*64
            with mock.patch('builtins.print'):
                with self.assertRaisesRegex(ValueError,'Committed Git blob mismatch: file4'):verify_sources(dest,manifest,repo)
    def test_stage_whitelist(self):
        s=StageLog('write')
        want=['entry','ready-registered','ready','probe-start','probe-returned','probe-ok','seal-ok','write-ok','receipt-ok']
        lines=[b'synthetic-private-value',b'x'*600,b'AP_VAULT_STAGE write raw-key',b'AP_VAULT_STAGE read-forget read-ok']
        with mock.patch('builtins.print') as log:
            s.drain(io.BytesIO(b'\n'.join(lines)+b'\n'))
            log.assert_not_called()
            for name in want[:-1]:s.accept(('AP_VAULT_STAGE write '+name).encode())
            self.assertFalse(s.complete())
            s.accept(b'AP_VAULT_STAGE write receipt-ok')
            self.assertTrue(s.complete())
    def test_exact_msi_inventory_acceptance(self):
        self.assertEqual(packed_guid('{12345678-1234-ABCD-EF12-0123456789AB}'),'876543214321DCBAFE211032547698BA')
        row={'context':USER_UNMANAGED,'state':'5','assignment':'0','name':'Xiaosi-AgentPhone','version':'1.2.0','cachedPackageExists':True}
        entry={'name':'Xiaosi-AgentPhone','version':'1.2.0','hidden':None,'noRemove':None,'uninstallExactMSI':True}
        verify_installed([row],[entry],'1.2.0')
        verify_installed([row],[dict(entry,version='1.2')],'1.2.0')
        for rows,arp in [
            ([],[entry]),([row,row],[entry]),([dict(row,context=4)],[entry]),
            ([dict(row,state='1')],[entry]),([dict(row,version='1.1.0')],[entry]),
            ([row],[]),([row],[dict(entry,hidden=1)]),([row],[dict(entry,noRemove=1)]),
            ([row],[dict(entry,uninstallExactMSI=False)])
        ]:
            with self.subTest(rows=rows,arp=arp):
                with self.assertRaises(AssertionError):verify_installed(rows,arp,'1.2.0')
        verify_absent([],[])
        with self.assertRaises(AssertionError):verify_absent([row],[])
        with self.assertRaises(AssertionError):verify_absent([],[entry])
    def test_programs_features_visible_entry(self):
        row={'name':'Xiaosi-AgentPhone','version':'1.2.0','uninstallVerb':True}
        verify_shell([row],'1.2.0');verify_shell([],None)
        for rows in ([],[row,row],[dict(row,uninstallVerb=False)],[dict(row,version='1.1.0')]):
            with self.assertRaises(AssertionError):verify_shell(rows,'1.2.0')
        with self.assertRaises(AssertionError):verify_shell([row],None)
    def test_runtime_pins(self):
        self.assertEqual(PINS,{target:info[1] for target,info in TARGETS.items()})
if __name__=='__main__':unittest.main()
