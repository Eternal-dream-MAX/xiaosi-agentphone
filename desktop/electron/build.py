"""Assemble offline native-window ZIPs with a Node/Chromium runtime.

Requires Python 3.9+, Pillow and librsvg2-bin for the pinned SVG; Linux macOS builds also use rcodesign 0.29.0.
On macOS use the native codesign tool. The Mac app is ad hoc, not notarized;
the Windows bundle is not Authenticode-signed. From repository root:
  python desktop/electron/build.py --target darwin-arm64 --output dist
Use --runtime pointing to a previously downloaded (still SHA-verified) official ZIP.
"""
import argparse
import hashlib
import json
import mmap
import os
from pathlib import Path, PurePosixPath
import platform
import plistlib
import shutil
import stat
import struct
import subprocess
import tempfile
import urllib.request
import zipfile

from native_brand import embed_windows_logo, icns, png, rasterize

HERE = Path(__file__).resolve().parent
VERSION = "1.2.0"
# Native build sequence stays ahead of earlier private builds; user-facing semver resets.
MAC_BUILD_VERSION = "162"
ELECTRON = "45.8.2"
APP = "Xiaosi-AgentPhone 号码管理台"
RELEASE_NAME = "Xiaosi-AgentPhone"
BUNDLE_ID = "cn.xiaosiai.agentphone.personal"
TARGETS = {
    "darwin-arm64": ("Mac-Apple-Silicon", "4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e", 0x100000C),
    "darwin-x64": ("Mac-Intel", "5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f", 0x1000007),
    "win32-arm64": ("Windows-ARM64", "5d12016a128e277d8f765daccd6102ceae349f526b6f77879fb7b75fe8a55e94", 0xAA64),
    "win32-x64": ("Windows-X64", "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3", 0x8664),
}
SOURCE = (
    "server.mjs", "local-start.mjs", "public/index.html", "public/styles.css", "public/app.js", "public/settings.js", "public/brand-mark.svg",
    "desktop/electron/main.mjs", "desktop/electron/vault.mjs", "desktop/electron/policy.mjs", "desktop/electron/outbound.cjs",
)
FUSE_MARK = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
# Electron's documented Fuse v1 settings: RunAsNode, NodeOptions incl. extra
# CAs, NodeCliInspectArgs, and extra file protocol privileges (unused here).
FUSES = (0, 2, 3, 7)
BUFSIZE = 1024 * 1024
STAMP = (2026, 12, 20, 0, 0, 0)


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(BUFSIZE), b""):
            h.update(block)
    return h.hexdigest()


def source_zip(target, supplied, stage):
    name = f"electron-v{ELECTRON}-{target}.zip"
    path = supplied or stage / name
    if not supplied:
        url = f"https://github.com/electron/electron/releases/download/v{ELECTRON}/{name}"
        with urllib.request.urlopen(url, timeout=150) as src, path.open("wb") as dst:
            shutil.copyfileobj(src, dst, BUFSIZE)
    if sha(path) != TARGETS[target][1]:
        raise ValueError(f"Runtime SHA-256 mismatch for {target}; refusing to unpack")
    return path


def unpack(archive, root):
    """Preserve vendor framework symlinks/permissions; reject a traversing path."""
    links = []
    seen = set()
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            name = PurePosixPath(item.filename)
            if name.is_absolute() or ".." in name.parts or "\\" in item.filename or name in seen:
                raise ValueError(f"Unsafe upstream archive member: {item.filename}")
            seen.add(name)
            dst = root.joinpath(*name.parts)
            dst.parent.mkdir(parents=True, exist_ok=True)
            perms = item.external_attr >> 16
            if item.is_dir():
                dst.mkdir(exist_ok=True)
            elif stat.S_ISLNK(perms):
                target = os.fsdecode(z.read(item))
                if not target or PurePosixPath(target).is_absolute() or "\\" in target:
                    raise ValueError("Invalid upstream framework symlink")
                links.append((dst, target))
            else:
                with z.open(item) as src, dst.open("xb") as out:
                    shutil.copyfileobj(src, out, BUFSIZE)
                dst.chmod(perms & 0o777 or 0o644)
        for dst, target in links:
            if not (dst.parent / target).resolve().is_relative_to(root.resolve()):
                raise ValueError("Escaping upstream framework symlink")
            dst.symlink_to(target)
        for dst, _ in links:
            if not dst.resolve().is_relative_to(root.resolve()) or not dst.exists():
                raise ValueError("Broken upstream framework symlink")


def entry_arch(path, target):
    expected = TARGETS[target][2]
    with path.open("rb") as f:
        if target.startswith("darwin"):
            h = f.read(8)
            if h[:4] != b"\xcf\xfa\xed\xfe" or struct.unpack_from("<I", h, 4)[0] != expected:
                raise ValueError("Wrong Mach-O architecture")
        else:
            h = f.read(64)
            if h[:2] != b"MZ":
                raise ValueError("Wrong executable format")
            f.seek(struct.unpack_from("<I", h, 60)[0])
            h = f.read(96)
            if (h[:4] != b"PE\0\0" or struct.unpack_from("<H",h,4)[0] != expected or
                    struct.unpack_from("<H",h,92)[0] != 2):
                raise ValueError("Wrong PE architecture or GUI subsystem")


def flip_fuses(path):
    """From @electron/fuses' version-1 wire layout; fail closed on drift."""
    with path.open("r+b") as f, mmap.mmap(f.fileno(), 0) as binary:
        marker = binary.find(FUSE_MARK)
        if marker < 0 or binary.find(FUSE_MARK,marker+1) >= 0:
            raise ValueError("Expected one Fuse v1 marker in non-universal executable")
        start = marker + len(FUSE_MARK)
        ver, count = binary[start:start+2]
        if ver != 1 or count <= max(FUSES):
            raise ValueError("Unexpected Electron Fuse v1 wire")
        off = start+2
        for field in FUSES:
            if binary[off+field] not in b"01":
                raise ValueError("Cannot disable unknown or retired fuse")
        for field in FUSES:
            binary[off+field] = ord("0")
        binary.flush()


def copy_source(project, destination):
    destination.mkdir(parents=True, exist_ok=False)
    for name in SOURCE:
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(project / name, target)
    package = json.loads((project / "package.json").read_text(encoding="utf-8"))
    if package.get("name") != "agentphone-cn" or package.get("version") != VERSION:
        raise ValueError("Project name/version do not match this release")
    expected_entry = "desktop/electron/main.mjs"
    if package.get("main", expected_entry) != expected_entry:
        raise ValueError("Wrong Electron main in project package.json")
    package.update(main=expected_entry, productName=APP)
    (destination / "package.json").write_text(
        json.dumps(package, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    logo = rasterize(destination / "public/brand-mark.svg")
    (destination / "desktop/electron/icon.png").write_bytes(png(logo,256))
    return logo


def seal_mac(bundle, signer):
    if signer:
        subprocess.run([signer, "sign", str(bundle)], check=True)
    elif platform.system() == "Darwin":
        subprocess.run(["/usr/bin/codesign", "--deep", "--force", "--sign", "-", "--timestamp=none", str(bundle)], check=True)
        subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(bundle)], check=True)
    else:
        raise ValueError("For a cross-built Mac package, --rcodesign is mandatory")


def mac_package(root, stage, project, target, signer):
    bundle = stage / (APP + ".app")
    (root / "Electron.app").rename(bundle)
    contents = bundle / "Contents"
    res = contents / "Resources"
    entry = contents / "MacOS/Electron"
    entry_arch(entry,target)
    framework = contents / "Frameworks/Electron Framework.framework/Electron Framework"
    entry_arch(framework,target)
    flip_fuses(framework.resolve())
    (res / "default_app.asar").unlink(missing_ok=True)
    icon = copy_source(project,res / "app")
    meta = contents / "Info.plist"
    p = plistlib.loads(meta.read_bytes())
    p.update(CFBundleDisplayName=APP, CFBundleName=APP, CFBundleIdentifier=BUNDLE_ID,
             CFBundleIconFile="AppIcon.icns", CFBundleShortVersionString=VERSION,
             CFBundleVersion=MAC_BUILD_VERSION, CFBundleDevelopmentRegion="zh_CN",
             LSMinimumSystemVersion="13.5", LSApplicationCategoryType="public.app-category.utilities")
    meta.write_bytes(plistlib.dumps(p))
    # Keep upstream helper executable names to preserve Chromium's discovery paths.
    for helper in (contents / "Frameworks").glob("Electron Helper*.app"):
        info = helper / "Contents/Info.plist"
        h = plistlib.loads(info.read_bytes())
        old = h.get("CFBundleIdentifier","")
        if not old.startswith("com.github.Electron.helper"):
            raise ValueError("Unexpected Electron helper ID")
        role = helper.stem.partition(" (")[2].rstrip(")").lower()
        executable = helper / "Contents/MacOS" / helper.stem
        entry_arch(executable,target)
        h.update(CFBundleExecutable=helper.stem,CFBundleVersion=MAC_BUILD_VERSION,
                 CFBundleIdentifier=BUNDLE_ID+".helper"+("."+role if role else ""))
        info.write_bytes(plistlib.dumps(h))
    (res / "AppIcon.icns").write_bytes(icns(icon))
    for name in ("LICENSE","LICENSES.chromium.html"):
        shutil.copyfile(root / name, res / name)
    seal_mac(bundle, signer)
    return bundle


def windows_package(root,stage,project,target):
    bundle=stage / APP
    root.rename(bundle)
    original=bundle / "electron.exe"
    entry_arch(original,target)
    flip_fuses(original)
    logo=copy_source(project,bundle / "resources/app")
    embed_windows_logo(original,logo)
    original.rename(bundle / (APP + ".exe"))
    wer=bundle / "electron_wer.dll"
    if wer.exists():
        wer.rename(bundle / (APP + "_wer.dll"))
    (bundle / "resources/default_app.asar").unlink(missing_ok=True)
    return bundle


def zip_one(out, file, name):
    mode=file.lstat().st_mode
    is_dir=stat.S_ISDIR(mode)
    info=zipfile.ZipInfo(name + ("/" if is_dir else ""),STAMP)
    info.create_system=3
    info.external_attr=(mode & 0xFFFF) << 16
    if stat.S_ISLNK(mode):
        out.writestr(info,os.fsencode(os.readlink(file)),compress_type=zipfile.ZIP_STORED)
    elif stat.S_ISREG(mode):
        info.compress_type=zipfile.ZIP_DEFLATED
        with file.open("rb") as src,out.open(info,"w") as dst:
            shutil.copyfileobj(src,dst,BUFSIZE)
    elif is_dir:
        info.external_attr |= 0x10
        out.writestr(info,b"")
    else:
        raise ValueError(f"Unexpected output member: {name}")


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--target",choices=TARGETS,required=True)
    p.add_argument("--project",type=Path,default=HERE.parent.parent)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--runtime",type=Path)
    p.add_argument("--rcodesign")
    o=p.parse_args()
    project=o.project.resolve();output=o.output.resolve()
    output.mkdir(parents=True,exist_ok=True)
    file=output/f"{RELEASE_NAME}-{VERSION}-{TARGETS[o.target][0]}.zip"
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix=".standalone-",dir=output) as t:
        stage=Path(t);vendor=stage / "vendor"
        vendor.mkdir()
        archive=source_zip(o.target,o.runtime,stage)
        unpack(archive,vendor)
        ismac=o.target.startswith("darwin")
        if ismac:
            bundle=mac_package(vendor,stage,project,o.target,o.rcodesign)
        else:
            bundle=windows_package(vendor,stage,project,o.target)
        guide=(HERE / ("Mac-先看这里.txt" if ismac else "Windows-先看这里.txt"))
        tempzip=stage / "release.zip"
        # zipfile retains safe framework links as Unix symlinks, not duplicate assets.
        with zipfile.ZipFile(tempzip,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=6,allowZip64=True) as out:
            zip_one(out,guide,"先看这里.txt")
            project_license=project / "LICENSE"
            if project_license.is_file():
                zip_one(out,project_license,"LICENSE-Xiaosi.txt")
            for member in sorted(bundle.rglob("*")):
                zip_one(out,member,member.relative_to(stage).as_posix())
        tempzip.replace(file)
    print(file,file.stat().st_size,sha(file),flush=True)


if __name__=="__main__":
    main()
