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
    raw=subprocess.check_output(["powershell.exe","-NoProfile","-NonInteractive","-File",str(script)],text=True,timeout=30)
    result=json.loads(raw)
    if not isinstance(result,list) or len(result)>8:raise RuntimeError("Unexpected Programs and Features receipt")
    print("Programs and Features exact display-name entries:",result,flush=True)
    return result

def verify_shell(rows,wanted):
    if wanted is None:
        if rows:raise AssertionError("Programs and Features still displays product")
    elif len(rows)!=1 or rows[0].get("name")!="Xiaosi-AgentPhone" or not version_equivalent(rows[0].get("version"),wanted) or rows[0].get("uninstallVerb") is not True:
        raise AssertionError("Programs and Features does not show one expected version with uninstall verb")
