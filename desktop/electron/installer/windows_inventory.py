"""Read-only exact-product diagnostics for native disposable Windows CI.
No WMI Win32_Product, installer (re)configuration, registry writes or broad inventory.
"""
import ctypes
from ctypes import wintypes
from pathlib import Path
import uuid
import re
import subprocess
import json
import time
import base64
import struct

NS=uuid.UUID("EEBD47D8-3747-4982-BDC6-92EAD7BD7136")
USER_MANAGED,USER_UNMANAGED,MACHINE=1,2,4
ERROR_MORE_DATA,ERROR_NO_MORE_ITEMS,ERROR_UNKNOWN_PRODUCT,ERROR_UNKNOWN_PROPERTY=234,259,1605,1608

def code(version,target):
    return "{"+str(uuid.uuid5(NS,"product:"+version+":"+target)).upper()+"}"

def packed_guid(product_code):
    a,b,c,d,e=str(uuid.UUID(product_code)).upper().split("-")
    tail=d+e
    return a[::-1]+b[::-1]+c[::-1]+"".join(tail[i:i+2][::-1] for i in range(0,16,2))

def msi_api():
    return ctypes.WinDLL("msi.dll",use_last_error=True)

def configure(fn,args,result=wintypes.UINT):
    fn.argtypes=args;fn.restype=result
    return fn

def instances(product_code):
    """MSI 5 API enumeration, exact GUID/current user + machine only.
    Microsoft: MsiEnumProductsExW, MsiGetProductInfoExW.
    """
    lib=msi_api()
    LPWSTR=wintypes.LPWSTR;LPCWSTR=wintypes.LPCWSTR;DWORD=wintypes.DWORD
    pd=ctypes.POINTER(DWORD)
    enum=configure(lib.MsiEnumProductsExW,[LPCWSTR,LPCWSTR,DWORD,DWORD,LPWSTR,pd,LPWSTR,pd])
    query=configure(lib.MsiGetProductInfoExW,[LPCWSTR,LPCWSTR,DWORD,LPCWSTR,LPWSTR,pd])
    def property_value(ctx,sid,name,optional=False):
        cap=DWORD(2048);buf=ctypes.create_unicode_buffer(cap.value)
        rc=query(product_code,sid or None,ctx,name,buf,ctypes.byref(cap))
        if rc==ERROR_MORE_DATA:
            if cap.value>65536:raise RuntimeError("Unexpected MSI property size")
            cap.value+=1;buf=ctypes.create_unicode_buffer(cap.value)
            rc=query(product_code,sid or None,ctx,name,buf,ctypes.byref(cap))
        if rc==ERROR_UNKNOWN_PROPERTY and optional:return None
        if rc:raise RuntimeError(f"MsiGetProductInfoExW({name}) error {rc}")
        return buf.value
    results=[]
    for index in range(8):
        out=ctypes.create_unicode_buffer(39);ctx=DWORD();cap=DWORD(256);sid=ctypes.create_unicode_buffer(cap.value)
        rc=enum(product_code,None,USER_MANAGED|USER_UNMANAGED|MACHINE,index,out,ctypes.byref(ctx),sid,ctypes.byref(cap))
        if rc in (ERROR_NO_MORE_ITEMS,ERROR_UNKNOWN_PRODUCT):
            if rc==ERROR_UNKNOWN_PRODUCT and index:raise RuntimeError("MSI product disappeared during enumeration")
            break
        if rc:raise RuntimeError(f"MsiEnumProductsExW exact product error {rc}")
        if out.value.upper()!=product_code.upper() or ctx.value not in (USER_MANAGED,USER_UNMANAGED,MACHINE):raise RuntimeError("Unexpected MSI context or product code")
        props={key:property_value(ctx.value,sid.value,key,optional=(key=="LocalPackage"))
               for key in ("State","InstalledProductName","VersionString","AssignmentType","LocalPackage")}
        # SID is used solely for exact current user's registry lookup, never printed.
        results.append({"context":ctx.value,"sid":sid.value,"state":props["State"],
            "name":props["InstalledProductName"],"version":props["VersionString"],
            "assignment":props["AssignmentType"],"cachedPackageExists":bool(props["LocalPackage"] and Path(props["LocalPackage"]).is_file())})
    else:raise RuntimeError("Too many instances of exact target ProductCode")
    return results

def registry_entries(product_code,sids):
    import winreg
    views=[("64",winreg.KEY_WOW64_64KEY),("32",winreg.KEY_WOW64_32KEY)]
    common=r"Software\Microsoft\Windows\CurrentVersion\Uninstall"+"\\"+product_code
    locations=[("HKCU/Uninstall",winreg.HKEY_CURRENT_USER,common),
               ("HKLM/Uninstall",winreg.HKEY_LOCAL_MACHINE,common)]
    # Installer-private registration supplements (not broadly enumerating any
    # other products or users). Keep current user/known exact machine context only.
    packed=packed_guid(product_code)
    for sid in set(sids):
        if sid:
            key=rf"Software\Microsoft\Windows\CurrentVersion\Installer\UserData\{sid}\Products\{packed}\InstallProperties"
            locations.append(("Installer/UserData/InstallProperties",winreg.HKEY_LOCAL_MACHINE,key))
    result=[]
    for label,hive,subkey in locations:
        for view,flag in views:
            try:handle=winreg.OpenKey(hive,subkey,0,winreg.KEY_READ|flag)
            except FileNotFoundError:continue
            with handle:
                def value(name):
                    try:return winreg.QueryValueEx(handle,name)[0]
                    except FileNotFoundError:return None
                uninstall=value("UninstallString")
                result.append({"location":label,"view":view,"name":value("DisplayName"),"version":value("DisplayVersion"),
                  "hidden":value("SystemComponent"),"noRemove":value("NoRemove"),"windowsInstaller":value("WindowsInstaller"),
                  "uninstallCommandPresent":bool(uninstall),
                  "uninstallExactMSI":isinstance(uninstall,str) and "msiexec" in uninstall.lower() and product_code.lower() in uninstall.lower()})
    return result

def version_equivalent(found,want):
    try:
        parts=[int(x) for x in str(found).split(".")]
        needle=[int(x) for x in want.split(".")]
        return len(parts)<=4 and (parts+[0]*4)[:4]==(needle+[0]*4)[:4]
    except (TypeError,ValueError):return False

def verify_installed(rows,arp,expected_version):
    """Don't allow absence, advertised-only, wrong context or hidden ARP to pass."""
    if len(rows)!=1:raise AssertionError(f"Expected one exact MSI instance; got {len(rows)}")
    row=rows[0]
    if not (row["context"]==USER_UNMANAGED and row["state"]=="5" and row["assignment"]=="0"
            and row["name"]=="Xiaosi-AgentPhone" and version_equivalent(row["version"],expected_version)
            and row["cachedPackageExists"]):
        raise AssertionError("Exact MSI installed registration/version/context mismatch")
    matching=[entry for entry in arp if entry["name"]=="Xiaosi-AgentPhone" and version_equivalent(entry["version"],expected_version)]
    if not matching:raise AssertionError("No exact visible-version ARP registry receipt")
    # Every duplicate view of the same product must remain visible/removable.
    if any(entry["hidden"] not in (None,0,"0") or entry["noRemove"] not in (None,0,"0") for entry in matching):
        raise AssertionError("Exact product registration is hidden or removes uninstall access")
    if not any(entry["uninstallExactMSI"] for entry in matching):
        raise AssertionError("No exact MSI uninstall command registration")

def inspect(product_code,sids=()):
    rows=instances(product_code)
    # Exact current account SID only, never list other users in Installer/UserData.
    sid=subprocess.check_output(["powershell.exe","-NoProfile","-NonInteractive","-Command",
        "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value"],text=True).strip()
    if not re.fullmatch(r"S-1-(?:[0-9]+-)*[0-9]+",sid):raise RuntimeError("Could not identify current MSI user context")
    user_sids=tuple({sid,*(sids or ()),*(r["sid"] or "S-1-5-18" for r in rows)})
    arp=registry_entries(product_code,user_sids)
    # Only product-specific values/flags. No raw uninstall command, paths or SID.
    print("Exact MSI registration",product_code,"instances:",[{k:v for k,v in row.items() if k!="sid"} for row in rows],"ARP:",arp,flush=True)
    return rows,arp,user_sids

def verify_absent(rows,arp):
    if rows or arp:raise AssertionError("Exact product registration remains")

def programs_shell():
    # Read the Programs and Features namespace for the current user's UI list.
    script=Path(__file__).with_name("windows-programs.ps1")
    # Cold Windows ARM Shell namespace startup can exceed the old 30s cap.
    # Distinguish slow host COM/UI-shell readiness from a parsed absent product,
    # and never convert timeout into an empty list or a passing gate.
    limit=90
    started=time.monotonic()
    print(f"Programs and Features read-only Shell query begin (timeout {limit}s)",flush=True)
    try:
        raw=subprocess.check_output(["powershell.exe","-NoProfile","-NonInteractive","-File",str(script)],text=True,timeout=limit)
    except subprocess.TimeoutExpired as e:
        raise RuntimeError(f"Programs and Features Shell query exceeded {limit}s; product visibility unverified") from e
    finally:
        print(f"Programs and Features Shell query elapsed {time.monotonic()-started:.1f}s",flush=True)
    result=json.loads(raw)
    if not isinstance(result,list) or len(result)>8:raise RuntimeError("Unexpected Programs and Features receipt")
    print("Programs and Features exact display-name entries:",result,flush=True)
    return result

def verify_shell(rows,wanted):
    if wanted is None:
        if rows:raise AssertionError("Programs and Features still displays product")
    elif len(rows)!=1 or rows[0].get("name")!="Xiaosi-AgentPhone" or not version_equivalent(rows[0].get("version"),wanted) or rows[0].get("uninstallVerb") is not True:
        raise AssertionError("Programs and Features does not show one expected version with uninstall verb")


def capture_script(pid,screenshot,title):
    """Return a PowerShell offscreen, exact-owner HWND capture (no desktop pixels)."""
    if int(pid)<1:raise ValueError("Invalid app PID")
    path=base64.b64encode(str(screenshot).encode("utf-8")).decode("ascii")
    encoded_title=base64.b64encode(title.encode("utf-8")).decode("ascii")
    script=r"""
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class XiaosiWindowCapture {
    [StructLayout(LayoutKind.Sequential)] public struct RECT {public int Left,Top,Right,Bottom;}
    [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowRect(IntPtr hWnd,out RECT rect);
    [DllImport("user32.dll", SetLastError=true)] public static extern uint GetWindowThreadProcessId(IntPtr hWnd,out uint pid);
    [DllImport("user32.dll", SetLastError=true)] public static extern bool PrintWindow(IntPtr hWnd,IntPtr hdc,uint flags);
}
'@
$p=Get-Process -Id @@PID@@
$p.Refresh()
$expectedTitle=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@@TITLE@@'))
if ($p.MainWindowTitle -cne $expectedTitle) { throw 'Exact installed app title changed before capture' }
$hwnd=$p.MainWindowHandle
$owner=[uint32]0
if ($hwnd -eq [IntPtr]::Zero -or [XiaosiWindowCapture]::GetWindowThreadProcessId($hwnd,[ref]$owner) -eq 0 -or $owner -ne @@PID@@) {
    throw 'Exact installed application HWND ownership missing'
}
$rect=New-Object XiaosiWindowCapture+RECT
if (![XiaosiWindowCapture]::GetWindowRect($hwnd,[ref]$rect)) { throw 'GetWindowRect failed' }
$width=$rect.Right-$rect.Left
$height=$rect.Bottom-$rect.Top
if ($width -lt 400 -or $height -lt 500 -or $width -gt 5000 -or $height -gt 5000) { throw 'Invalid application window dimensions' }
$out=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@@PATH@@'))
$bmp=[Drawing.Bitmap]::new($width,$height,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
try {
    $g=[Drawing.Graphics]::FromImage($bmp)
    try {
        $hdc=$g.GetHdc()
        try {
            # PW_RENDERFULLCONTENT = 2; only this verified owner HWND is rendered.
            # No desktop screenshot, system prompt click or privacy preference change.
            $ok=[XiaosiWindowCapture]::PrintWindow($hwnd,$hdc,2)
        } finally { $g.ReleaseHdc($hdc) }
    } finally { $g.Dispose() }
    if (!$ok) { throw 'Exact HWND PrintWindow returned false' }
    # Exclude title/borders from content measurement. Blank, all-black, or
    # titlebar-only captures do not establish that the app UI was captured.
    $sum=0.0;$sum2=0.0;$count=0
    $colors=New-Object 'System.Collections.Generic.HashSet[int]'
    for ($r=0;$r -lt 40;$r++) {
        $y=80+[int](($height-100)*$r/39)
        for ($c=0;$c -lt 40;$c++) {
            $x=16+[int](($width-32)*$c/39)
            $pixel=$bmp.GetPixel($x,$y)
            $luma=0.2126*$pixel.R+0.7152*$pixel.G+0.0722*$pixel.B
            $sum+=$luma;$sum2+=$luma*$luma;$count++
            $null=$colors.Add($pixel.ToArgb())
        }
    }
    $variance=$sum2/$count-($sum/$count)*($sum/$count)
    if ($colors.Count -lt 12 -or $variance -lt 12.0) { throw 'Blank or titlebar-only application window capture' }
    $bmp.Save($out,[Drawing.Imaging.ImageFormat]::Png)
    Write-Output ("Owned HWND capture "+$width+"x"+$height+" client-sample colors="+$colors.Count+" luminance variance="+[Math]::Round($variance,2))
} finally { $bmp.Dispose() }
"""
    return script.replace("@@PID@@",str(int(pid))).replace("@@TITLE@@",encoded_title).replace("@@PATH@@",path)

def capture_owned_window(ps,pid,screenshot,title):
    """Never capture the entire desktop, including the runner privacy shell."""
    script=capture_script(pid,screenshot,title)
    last_error=None
    for attempt in range(3):
        try:
            subprocess.run([ps,"-NoProfile","-NonInteractive","-Command",script],check=True,timeout=25)
            with screenshot.open('rb') as f:header=f.read(24)
            if header[:8]!=bytes.fromhex("89504E470D0A1A0A") or header[12:16]!=b"IHDR":raise RuntimeError("Capture is not a PNG")
            width,height=struct.unpack(">II",header[16:24])
            if not (400<=width<=5000 and 500<=height<=5000 and screenshot.stat().st_size>1024):raise RuntimeError("Invalid PNG capture dimensions")
            return
        except (OSError,subprocess.SubprocessError,RuntimeError) as e:
            last_error=type(e).__name__
            screenshot.unlink(missing_ok=True) # only this test's own generated screenshot
            print("Exact HWND capture retry",attempt+1,"of 3",last_error,flush=True)
            if attempt<2:time.sleep(2)
    raise RuntimeError("Owned application screenshot unverified after three attempts: "+str(last_error))
