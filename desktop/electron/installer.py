"""Build a system installer from a pinned upstream runtime and the source allowlist.
Build-only dependencies & native validation instructions: docs/INSTALLERS.md.
No signing identity, live account, or host user-data directory is consulted.
"""
import argparse
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import uuid
import xml.etree.ElementTree as E
import build as b

if not __debug__:
    raise RuntimeError('Installer validation requires non-optimized Python')

UPGRADE = 'EEBD47D8-3747-4982-BDC6-92EAD7BD7136'
NS = uuid.UUID(UPGRADE)
EXE = 'Xiaosi-AgentPhone.exe'


def guid(name):
    return str(uuid.uuid5(NS,name)).upper()


def ident(prefix, path):
    return prefix+hashlib.sha256(path.encode('utf-8')).hexdigest()[:28]


def wix(stage,bundle,version,target):
    """Generate a standard, transactional, per-user MSI with managed files only."""
    wx=E.Element('Wix',xmlns='http://schemas.microsoft.com/wix/2006/wi')
    sub=lambda parent,tag,**attrs:E.SubElement(parent,tag,attrs)
    p=sub(wx,'Product',Id=guid('product:'+version+':'+target),Name='Xiaosi-AgentPhone',
          Manufacturer='Xiaosi',Language='1033',Version=version,UpgradeCode=UPGRADE)
    sub(p,'Package',InstallerVersion='500',Compressed='yes',InstallScope='perUser')
    sub(p,'Media',Id='1',Cabinet='application.cab',EmbedCab='yes')
    # Mixed-case installation directory IDs are private MSI properties.
    sub(p,'Property',Id='ARPNOMODIFY',Value='1')
    sub(p,'Property',Id='MSIRESTARTMANAGERCONTROL',Value='Disable')
    up=sub(p,'Upgrade',Id=UPGRADE)
    sub(up,'UpgradeVersion',Minimum='0.0.1',IncludeMinimum='yes',Maximum=version,
        IncludeMaximum='no',Property='PREVIOUSVERSIONSINSTALLED')
    sub(up,'UpgradeVersion',Minimum=version,IncludeMinimum='yes',OnlyDetect='yes',Property='NEWERVERSIONDETECTED')
    sub(p,'Condition',Message='This version for another architecture, or a newer version, is already installed.').text='Installed OR NOT NEWERVERSIONDETECTED'
    seq=sub(p,'InstallExecuteSequence')
    sub(seq,'RemoveExistingProducts',After='InstallInitialize')
    droot=sub(p,'Directory',Id='TARGETDIR',Name='SourceDir')
    local=sub(droot,'Directory',Id='LocalAppDataFolder')
    programs=sub(local,'Directory',Id='ProgramsDir',Name='Programs')
    directory=sub(programs,'Directory',Id='AppDir',Name='Xiaosi-AgentPhone')
    menu=sub(droot,'Directory',Id='ProgramMenuFolder')
    feature=sub(p,'Feature',Id='Application',Title='Xiaosi-AgentPhone',Level='1')
    dirs={'':directory}
    clean=set()
    def marker(comp,name):
        sub(comp,'RegistryValue',Root='HKCU',Key=r'Software\Xiaosi\AgentPhoneInstaller\Components',Name=name,
            Type='integer',Value='1',KeyPath='yes')
    for file in sorted(bundle.rglob('*')):
        rel=file.relative_to(bundle).as_posix()
        if file.is_symlink() or not rel.isascii():raise ValueError('Unexpected non-portable Windows payload path')
        parent=str(Path(rel).parent.as_posix()); parent='' if parent=='.' else parent
        if file.is_dir():
            dirs[rel]=sub(dirs[parent],'Directory',Id=ident('D',rel),Name=file.name)
            continue
        cid=ident('C',rel);fid=ident('F',rel)
        c=sub(dirs[parent],'Component',Id=cid,Guid=guid('file:'+target+':'+rel),Win64='yes')
        sub(c,'File',Id=fid,Name=file.name,Source=file.relative_to(stage).as_posix())
        marker(c,cid)
        if parent not in clean:
            sub(c,'RemoveFolder',Id=ident('R',parent),On='uninstall');clean.add(parent)
        sub(feature,'ComponentRef',Id=cid)
    for rel,d in dirs.items():
        if rel not in clean:
            cid=ident('Empty',rel)
            c=sub(d,'Component',Id=cid,Guid=guid('dir:'+target+':'+rel),Win64='yes')
            marker(c,cid);sub(c,'RemoveFolder',Id=ident('R',rel),On='uninstall')
            sub(feature,'ComponentRef',Id=cid)
    c=sub(menu,'Component',Id='MenuEntry',Guid=guid('start-menu:'+target),Win64='yes')
    sub(c,'Shortcut',Id='StartMenuLink',Name='Xiaosi-AgentPhone',Target='[AppDir]'+EXE,WorkingDirectory='AppDir')
    sub(c,'RegistryValue',Root='HKCU',Key='Software\\Xiaosi\\AgentPhoneInstaller',Name='StartMenu',Type='integer',Value='1',KeyPath='yes')
    sub(feature,'ComponentRef',Id='MenuEntry')
    path=stage/'product.wxs'
    E.ElementTree(wx).write(path,encoding='UTF-8',xml_declaration=True)
    return path


def table(msi,name):
    lines=subprocess.check_output(['msiinfo','export',str(msi),name],text=True).splitlines()
    if len(lines)<3:raise ValueError('Missing MSI table '+name)
    cols=lines[0].split('\t')
    return [dict(zip(cols,r.split('\t'))) for r in lines[3:] if r and not r.isspace()]


def verify_msi(msi,target,version):
    summary=subprocess.check_output(['msiinfo','suminfo',str(msi)],text=True)
    arch='Arm64' if target.endswith('arm64') else 'x64'
    assert ('Template: '+arch+';1033') in summary and 'Version: 500' in summary, summary
    props={r['Property']:r['Value'] for r in table(msi,'Property')}
    assert props['ProductVersion']==version and props['UpgradeCode'].strip('{}').upper()==UPGRADE
    assert props.get('ALLUSERS','')=='' and not props.get('MSIINSTALLPERUSER')
    sequence={r['Action']:int(r['Sequence']) for r in table(msi,'InstallExecuteSequence')}
    assert sequence['FindRelatedProducts']<sequence['InstallInitialize']<sequence['RemoveExistingProducts']<sequence['InstallFiles']<sequence['InstallFinalize']
    assert len(table(msi,'Upgrade'))==2 and all(int(r['Attributes'])&260==260 for r in table(msi,'Component'))
    registry=table(msi,'Registry')
    assert all(r['Root']=='1' for r in registry)
    assert {r['KeyPath'] for r in table(msi,'Component')} <= {r['Registry'] for r in registry}
    assert 'Source: 10' in summary # compressed, no elevated privileges required
    assert any(row['ActionProperty']=='NEWERVERSIONDETECTED' and int(row['Attributes'])&258==258 for row in table(msi,'Upgrade'))
    tables=subprocess.check_output(['msiinfo','tables',str(msi)],text=True).splitlines()
    assert 'CustomAction' not in tables or not table(msi,'CustomAction')
    assert all(not r['FileName'] and r['InstallMode']=='2' and (r['DirProperty']=='AppDir' or r['DirProperty'].startswith('D')) for r in table(msi,'RemoveFile'))
    assert any('NEWERVERSIONDETECTED' in r['Condition'] for r in table(msi,'LaunchCondition'))
    assert any(r['Target']=='[AppDir]'+EXE for r in table(msi,'Shortcut'))
    return props


def pack_msi(stage,bundle,out,target,version):
    # The runtime contains no locale-sensitive side paths for our renamed entry.
    # App.setName and the stable userData directory are independent of this filename.
    (bundle/(b.APP+'.exe')).rename(bundle/EXE)
    wer=bundle/(b.APP+'_wer.dll')
    if wer.exists():wer.rename(bundle/'Xiaosi-AgentPhone_wer.dll')
    bundle=bundle.rename(stage/'payload')
    shutil.copyfile(b.HERE.parent.parent/'LICENSE',bundle/'LICENSE-Xiaosi.txt')
    b.entry_arch(bundle/EXE,target)
    wix(stage,bundle,version,target)
    compile_msi(stage,out,target,version)


def compile_msi(stage,out,target,version):
    subprocess.run(['wixl','-a','x64','-o',str(out),'product.wxs'],cwd=stage,check=True)
    # wixl 0.106 does not expose ARM64 via CLI. Windows Installer's platform
    # discriminator is PID_TEMPLATE, not a setup stub. The cabinet still contains
    # the native ARM64 PE and all components are 64-bit on both platforms.
    arch='Arm64' if target.endswith('arm64') else 'x64'
    subprocess.run(['msibuild',str(out),'-s','Xiaosi-AgentPhone','Xiaosi',arch+';1033',
                    '{'+str(uuid.uuid4()).upper()+'}'],check=True)
    # Fail if the compiler did not place upgrade removal inside the transaction.
    verify_msi(out,target,version)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--target',required=True,choices=b.TARGETS);p.add_argument('--output',type=Path,required=True)
    p.add_argument('--runtime',type=Path);p.add_argument('--rcodesign')
    o=p.parse_args(); target=o.target;mac=target.startswith('darwin')
    os.umask(0o022)
    out=o.output.resolve();out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.installer-',dir=out) as t:
        stage=Path(t); vendor=stage/'vendor';vendor.mkdir()
        b.unpack(b.source_zip(target,o.runtime,stage),vendor)
        project=b.HERE.parent.parent
        file=stage/(f'{b.RELEASE_NAME}-{b.VERSION}-{b.TARGETS[target][0]}'+('.pkg' if mac else '.msi'))
        if mac:
            bundle=b.mac_package(vendor,stage,project,target,o.rcodesign)
            shutil.copyfile(project/'LICENSE',bundle/'Contents/Resources/LICENSE-Xiaosi.txt')
            b.seal_mac(bundle,o.rcodesign)
            subprocess.run(['node',str(b.HERE/'installer/mac-pkg.mjs'),str(bundle),str(file),b.BUNDLE_ID,
                            b.VERSION,b.MAC_BUILD_VERSION,('arm64' if 'arm64' in target else 'x86_64')],check=True)
        else:
            pack_msi(stage,b.windows_package(vendor,stage,project,target),file,target,b.VERSION)
        sources=(bundle/'Contents/Resources/app') if mac else (stage/'payload/resources/app')
        record={'file':file.name,'bytes':file.stat().st_size,'sha256':b.sha(file),'target':target,
                'version':b.VERSION,'upstreamRuntimeSHA256':b.TARGETS[target][1],
                'appSourceSHA256':{n:b.sha(sources/n) for n in b.SOURCE},
                'publisherSignature':False,'notarized':False}
        print(json.dumps(record,ensure_ascii=False),flush=True)
        file.replace(out/file.name)
        (out/(file.name+'.json')).write_text(json.dumps(record,indent=2)+'\n',encoding='utf-8')


if __name__=='__main__':main()
