"""Destructive lifecycle tests; hard restrict to disposable GitHub-hosted runners."""
import base64, hashlib, json, os, platform, plistlib, signal, struct, subprocess, sys, time, urllib.request
from pathlib import Path
from source_hashes import verify_sources
if not __debug__:raise RuntimeError('Optimized mode not allowed')
if os.environ.get('GITHUB_ACTIONS')!='true' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted':
    raise SystemExit('Use only on an empty GitHub-hosted Actions VM.')
art=Path(sys.argv[1]).resolve()
tmp=Path(os.environ['RUNNER_TEMP']).resolve()/'agentphone-native-evidence'
tmp.mkdir(exist_ok=False)
def call(cmd,**opts):
    return subprocess.run([str(x) for x in cmd],check=True,**opts)
def output(cmd):
    return subprocess.check_output([str(x) for x in cmd],text=True).strip()
def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()
def app_http(port):
    if not 0<int(port)<65536:raise RuntimeError('Invalid app listener')
    # Read only static assets of the matching installed PID on a clean hosted VM.
    no_proxy=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for path in ('index.html','app.js','styles.css'):
        with no_proxy.open('http://127.0.0.1:'+str(port)+'/'+('' if path=='index.html' else path),timeout=4) as response:
            assert response.status==200 and hashlib.sha256(response.read()).hexdigest()==manifest['appSourceSHA256']['public/'+path]
def topology(exe,target):
    with exe.open('rb') as f:
        header=f.read(64)
        if target.startswith('darwin'):
            assert header[:4]==bytes.fromhex('cffaedfe')
            assert struct.unpack_from('<I',header,4)[0]==(0x100000C if target.endswith('arm64') else 0x1000007)
        else:
            assert header[:2]==b'MZ';f.seek(struct.unpack_from('<I',header,60)[0])
            h=f.read(6);assert h[:4]==b'PE\0\0' and struct.unpack_from('<H',h,4)[0]==(0xAA64 if target.endswith('arm64') else 0x8664)
manifest=json.loads(next(art.glob('*.json')).read_bytes())
target=manifest['target'];version=manifest['version'];installer=art/manifest['file']
assert sha(installer)==manifest['sha256'] and installer.stat().st_size==manifest['bytes']
assert (platform.machine().lower() in ('aarch64','arm64'))==target.endswith('arm64'),platform.machine()
name='Xiaosi-AgentPhone 号码管理台';bid='cn.xiaosiai.agentphone.personal'

def mac():
    dest=Path('/Applications')/(name+'.app')
    profile=Path.home()/'Library/Application Support'/name
    assert not dest.exists() and not profile.exists(),'Non-clean runner'
    profile.mkdir(parents=True); sentinel=profile/'ci-sentinel.txt';sentinel.write_text('keep')
    # Preserve permissions/owner and the access control entries, not mtime or size.
    def appdir():
        stat=output(['stat','-f','%Sp %u %g','/Applications'])
        acl=output(['ls','-lde','/Applications']).splitlines()[1:]
        return [stat,*acl]
    parent_before=appdir()
    call(['pkgutil','--expand-full',installer,tmp/'expanded'])
    package_info=list((tmp/'expanded').rglob('PackageInfo'));assert len(package_info)==1
    assert not list((tmp/'expanded').glob('*/Scripts'))
    # Synthetic previous-version install, not a fictional released MSI or PKG.
    old=tmp/'old-root'/(name+'.app')/'Contents';old.mkdir(parents=True)
    (old/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':bid,'CFBundleName':name,'CFBundleVersion':'1','CFBundleShortVersionString':'0.0.1','CFBundlePackageType':'APPL','CFBundleExecutable':'placeholder'}))
    (old/'MacOS').mkdir(); fake=old/'MacOS/placeholder';fake.write_text('#!/bin/sh\nexit 0\n');fake.chmod(0o755)
    (old/'retired-ci-file.txt').write_text('gone on upgrade')
    old_pkg=tmp/'previous.pkg'
    call(['pkgbuild','--root',tmp/'old-root','--identifier',bid,'--version','0.0.1','--install-location','/Applications',old_pkg])
    def install(pkg):
        call(['sudo','-n','/usr/sbin/installer','-pkg',pkg,'-target','/'])
    install(old_pkg);assert (dest/'Contents/retired-ci-file.txt').is_file()
    for _ in range(2):
        install(installer)
        assert parent_before==appdir() and sentinel.read_text()=='keep'
        assert not (dest/'Contents/retired-ci-file.txt').exists()
        assert 'version: '+version in output(['pkgutil','--pkg-info',bid])
        info=plistlib.loads((dest/'Contents/Info.plist').read_bytes());assert info['CFBundleIdentifier']==bid and info['CFBundleShortVersionString']==version
        topology(dest/'Contents/MacOS'/info['CFBundleExecutable'],target)
        verify_sources(dest/'Contents/Resources/app',manifest)
        call(['codesign','--verify','--strict','--deep',dest])
    # Only the installed application ID/path above is allowed. Never launch as root.
    probe=tmp/'find-window'
    call(['swiftc',Path(__file__).with_name('find-window.swift'),'-o',probe])
    call(['open','-a',dest])
    pid,wid=map(int,output([probe,dest,name]).split())
    try:
        lines=output(['lsof','-nP','-a','-p',str(pid),'-iTCP','-sTCP:LISTEN','-Fn']).splitlines()
        port,=[int(row.rsplit(':',1)[1]) for row in lines if row.startswith('n127.0.0.1:')]
        app_http(port);call(['screencapture','-x','-l',str(wid),tmp/'installed-window.png'])
    finally:
        os.kill(pid,signal.SIGTERM)
        for _ in range(100):
            try:os.kill(pid,0)
            except ProcessLookupError:break
            time.sleep(.1)
        else:raise RuntimeError('Installed app did not exit cleanly')
    call(['sudo','-n','mv',dest,tmp/'removed.app']);assert not dest.exists() and sentinel.read_text()=='keep'
    install(installer);verify_sources(dest/'Contents/Resources/app',manifest)
    assert parent_before==appdir() and sentinel.read_text()=='keep'

def windows():
    from windows_inventory import code,inspect,verify_installed,verify_absent,programs_shell,verify_shell
    dest=Path(os.environ['LOCALAPPDATA'])/'Programs/Xiaosi-AgentPhone'
    profile=Path(os.environ['APPDATA'])/name
    shortcut=Path(os.environ['APPDATA'])/'Microsoft/Windows/Start Menu/Programs/Xiaosi-AgentPhone.lnk'
    assert not dest.exists() and not profile.exists() and not shortcut.exists(),'Non-clean runner'
    profile.mkdir(parents=True);sentinel=profile/'ci-sentinel.txt';sentinel.write_text('keep')
    index=0;errors=[]
    new_code=code(version,target);old_code=code('0.0.1',target)
    identities={}
    def msiexec(op,pkg,expected=(0,)):
        nonlocal index;index+=1
        result=subprocess.run(['msiexec.exe',op,str(pkg),'/qn','/norestart','/l*v',str(tmp/('msi-%d.log'%index))])
        print('Native msiexec receipt',op,'exit',result.returncode,'expected',expected,flush=True)
        if result.returncode not in expected:raise RuntimeError('msiexec '+op+' returned '+str(result.returncode))
    def gate(label,fn):
        try:fn()
        except Exception as e:
            errors.append(label);print('FAILED Windows gate:',label,type(e).__name__,str(e),flush=True)
        else:print('PASSED Windows gate:',label,flush=True)
    def registration(which,wanted):
        rows,arp,sids=inspect(which,identities.get(which,()))
        identities[which]=sids
        if wanted:verify_installed(rows,arp,wanted)
        else:verify_absent(rows,arp)
    def no_preexisting():
        # Fail closed before performing an install on a nonclean disposable host.
        for which in (old_code,new_code):
            rows,arp,sids=inspect(which);identities[which]=sids
            verify_absent(rows,arp)
    no_preexisting()
    old=art/'ci-only/previous.msi';msiexec('/i',old);assert (dest/'retired-ci-file.txt').is_file()
    gate('initial older fixture registration',lambda:registration(old_code,'0.0.1'))
    stranger=dest/'unmanaged-ci-note.txt';stranger.write_text('not package owned')
    msiexec('/i',installer);exe=dest/'Xiaosi-AgentPhone.exe'
    assert shortcut.is_file() and not (dest/'retired-ci-file.txt').exists();topology(exe,target)
    verify_sources(dest/'resources/app',manifest);print('PASSED Windows gate: upgrade and immutable application payload',flush=True)
    gate('older product registration removed transactionally',lambda:registration(old_code,None))
    gate('new exact MSI/ARP registration',lambda:registration(new_code,version))
    gate('Programs and Features shows one product with uninstall verb',lambda:verify_shell(programs_shell(),version))
    ps='powershell.exe'
    def window():
        # Launch from the user's registered shortcut, not directly via a test binary.
        os.startfile(str(shortcut));filename=str(exe).replace("'","''")
        q=f"$q=$null; for($i=0;$i -lt 60 -and !$q;$i++) {{ $q=Get-Process|Where-Object {{$_.Path -eq '{filename}' -and $_.MainWindowHandle -ne 0}}|Select-Object -First 1; if(!$q){{Start-Sleep -Milliseconds 500}} }}; if(!$q){{exit 1}}; $q.Id"
        pid=int(output([ps,'-NoProfile','-Command',q]))
        try:
            encoded=base64.b64encode(name.encode()).decode()
            call([ps,'-NoProfile','-Command',f"$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}'));if((Get-Process -Id {pid}).MainWindowTitle -cne $t){{exit 1}}"])
            port=output([ps,'-NoProfile','-Command',f"(Get-NetTCPConnection -State Listen -OwningProcess {pid}|Where-Object LocalAddress -eq '127.0.0.1').LocalPort"])
            app_http(int(port))
            screenshot=str(tmp/'installed-window.png').replace("'","''")
            call([ps,'-NoProfile','-Command',"Add-Type -AssemblyName System.Windows.Forms;Add-Type -AssemblyName System.Drawing;$b=[Windows.Forms.Screen]::PrimaryScreen.Bounds;$im=New-Object Drawing.Bitmap $b.Width,$b.Height;$g=[Drawing.Graphics]::FromImage($im);$g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size);$im.Save('"+screenshot+"',[Drawing.Imaging.ImageFormat]::Png);$g.Dispose();$im.Dispose()"])
        finally:
            call([ps,'-NoProfile','-Command',f"$p=Get-Process -Id {pid};$p.CloseMainWindow()|Out-Null;if(!$p.WaitForExit(25000)){{exit 1}}"])
    gate('shortcut, exact application window, PID loopback source and screenshot',window)
    # A missing managed file must come back, an unmanaged neighbour must not be removed.
    def repair():
        (dest/'resources/app/public/styles.css').unlink()
        msiexec('/fa',installer);verify_sources(dest/'resources/app',manifest)
    gate('repair actual missing managed asset',repair)
    def downgrade():
        msiexec('/i',old,(1603,1638));verify_sources(dest/'resources/app',manifest)
    gate('reject older product installation; retain current bytes',downgrade)
    gate('registration preserved after repair/downgrade',lambda:registration(new_code,version))
    def uninstall():
        # Exercise Windows Installer's registered ProductCode instead of the
        # local package path; missing registration must not be masked.
        msiexec('/x',new_code)
        assert not exe.exists() and not shortcut.exists()
        assert sentinel.read_text()=='keep' and stranger.read_text()=='not package owned'
    gate('uninstall by registered product code and preserve user/neighbor files',uninstall)
    gate('product registrations gone after uninstall',lambda:registration(new_code,None))
    gate('Programs and Features entry gone after uninstall',lambda:verify_shell(programs_shell(),None))
    def reinstall():
        msiexec('/i',installer);verify_sources(dest/'resources/app',manifest)
        assert sentinel.read_text()=='keep' and stranger.read_text()=='not package owned'
        assert shortcut.is_file();topology(exe,target)
    gate('reinstall and retain unmanaged data',reinstall)
    gate('registration recreated on reinstall',lambda:registration(new_code,version))
    gate('Programs and Features entry recreated on reinstall',lambda:verify_shell(programs_shell(),version))
    gate('final uninstall by product code',uninstall)
    gate('registration removed after final uninstall',lambda:registration(new_code,None))
    gate('Programs and Features entry removed after final uninstall',lambda:verify_shell(programs_shell(),None))
    if errors:raise RuntimeError('Windows lifecycle failed gates: '+', '.join(errors))

if sys.platform=='darwin': mac()
elif sys.platform=='win32': windows()
else: raise SystemExit('Native Windows or macOS only')
print('Native lifecycle passed',target,version,manifest['sha256'])
