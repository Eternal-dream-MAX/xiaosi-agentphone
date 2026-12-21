"""Render the product SVG and brand the prebuilt Electron PE icon resources.

The Windows editor is deliberately in-place and restricted to RT_ICON and
RT_GROUP_ICON records. It never rewrites code, resizes a PE section, moves a
resource, or touches a signed executable. Resource layout references:
https://learn.microsoft.com/en-us/windows/win32/debug/pe-format
https://learn.microsoft.com/en-us/windows/win32/menurc/resource-file-formats
"""
from io import BytesIO
import mmap
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from PIL import Image


def rasterize(svg):
    """Builder-time Inkscape rendering; the shipped app needs no renderer tool."""
    exe = shutil.which("inkscape")
    if not exe:
        raise RuntimeError("Install Inkscape on the build computer to render public/brand-mark.svg")
    with tempfile.TemporaryDirectory() as t:
        png = Path(t) / "icon.png"
        subprocess.run(
            [exe, str(svg), "--export-width=1024", "--export-height=1024",
             f"--export-filename={png}"], check=True
        )
        with Image.open(png) as rendered:
            logo = rendered.convert("RGBA")
    if logo.size != (1024,1024) or not logo.getpixel((0,0))[3] == 0:
        raise ValueError("Expected transparent 1024×1024 product icon")
    return logo


def png(logo, size):
    with BytesIO() as data:
        logo.resize((size,size),Image.Resampling.LANCZOS).save(data,format="PNG",optimize=True)
        return data.getvalue()


def icns(logo):
    chunks=[]
    for size,tag in [(16,b"icp4"),(32,b"icp5"),(64,b"icp6"),(128,b"ic07"),
                     (256,b"ic08"),(512,b"ic09"),(1024,b"ic10")]:
        item=png(logo,size)
        chunks.append(tag + struct.pack(">I",len(item)+8) + item)
    data=b"".join(chunks)
    return b"icns" + struct.pack(">I",len(data)+8) + data


class PEIcons:
    def __init__(self, buf):
        if len(buf)<64 or buf[:2]!=b"MZ":
            raise ValueError("Expected a PE image")
        pointer=struct.unpack_from("<I",buf,60)[0]
        if buf[pointer:pointer+4]!=b"PE\0\0":
            raise ValueError("Invalid PE image")
        _machine,count,_time,_symbolptr,_symbols,opt_size,_chars=struct.unpack_from("<HHIIIHH",buf,pointer+4)
        opt=pointer+24
        if struct.unpack_from("<H",buf,opt)[0]!=0x20B or opt_size<112+8*5:
            raise ValueError("Expected PE32+ with Windows data directories")
        if struct.unpack_from("<II",buf,opt+112+4*8)!=(0,0):
            raise ValueError("Refusing to alter Authenticode-signed PE")
        section_table=opt+opt_size
        rsrc_rva,self.rsrc_size=struct.unpack_from("<II",buf,opt+112+2*8)
        raw=[]
        for i in range(count):
            off=section_table+40*i
            name=buf[off:off+8].rstrip(b"\0")
            _,rva,size,start=struct.unpack_from("<IIII",buf,off+8)
            if name==b".rsrc" and rva<=rsrc_rva<rva+size:
                raw.append((rva,size,start))
        if len(raw)!=1:
            raise ValueError("Expected a single .rsrc section for the PE resource directory")
        self.base,self.length,self.start=raw[0]
        self.buf=buf
        self.rsrc=self.loc(rsrc_rva,self.rsrc_size)
        self.directory=self.children(0)

    def loc(self, rva, length):
        delta=rva-self.base
        if not (0<=delta<=delta+length<=self.length and
                self.start+delta+length<=len(self.buf)):
            raise ValueError("Resource record points outside .rsrc")
        return self.start+delta

    def at(self, rel, length):
        if not 0<=rel<=rel+length<=self.rsrc_size:
            raise ValueError("Resource directory entry is out of bounds")
        return self.rsrc+rel

    def children(self, rel):
        off=self.at(rel,16)
        named,count=struct.unpack_from("<HH",self.buf,off+12)
        if named:
            raise ValueError("Expected ID-only Electron resource directory keys")
        result={}
        for i in range(count):
            key,entry=struct.unpack_from("<II",self.buf,self.at(rel+16+i*8,8))
            if key>0xFFFF or key in result:
                raise ValueError("Invalid or duplicate resource key")
            result[key]=entry
        return result

    def branch(self, ref):
        if not ref & 0x80000000:
            raise ValueError("Expected nested PE resource directory")
        return self.children(ref & 0x7fffffff)

    def records(self, kind):
        result={}
        for key,priority in self.branch(self.directory[kind]).items():
            for language,ref in self.branch(priority).items():
                if ref & 0x80000000:
                    raise ValueError("Invalid nested icon resource record")
                data=self.at(ref,16)
                pos,size,_,_=struct.unpack_from("<IIII",self.buf,data)
                result[key,language]=(data,self.loc(pos,size),size)
        return result

    def plan(self, logo):
        icons=self.records(3)
        groups=self.records(14)
        if not icons or not groups:
            raise ValueError("Electron does not contain standard Windows icon resources")
        writes={}
        cache={}
        updates=[]
        for (_,lang),(data,off,length) in groups.items():
            header=self.buf[off:off+length]
            zero,typ,n=struct.unpack_from("<HHH",header)
            if (zero,typ)!=(0,1) or n<1 or n>16 or len(header)!=6+14*n:
                raise ValueError("Unrecognized icon-group format")
            for k in range(n):
                i=6+14*k
                w,h,colors,reserved,planes,depth,size,key=struct.unpack_from("<BBBBHHIH",header,i)
                pixels=w or 256
                token=(key,lang)
                if token not in icons:
                    fallbacks=[origin for origin in icons if origin[0]==key]
                    if len(fallbacks)!=1:
                        raise ValueError("Icon resource referenced by group has ambiguous language")
                    token=fallbacks[0]
                ico=icons[token]
                if reserved or pixels!=(h or 256) or not 16<=pixels<=256 or size!=ico[2]:
                    raise ValueError("Unexpected upstream Electron icon layout")
                if pixels not in cache:
                    cache[pixels]=png(logo,pixels)
                body=cache[pixels]
                if len(body)>ico[2]:
                    # 256-color PNG preserves full per-pixel transparency while
                    # keeping the original PE resource allocation.
                    with BytesIO() as temp:
                        logo.resize((pixels,pixels),Image.Resampling.LANCZOS).quantize(colors=256).save(temp,format="PNG",optimize=True)
                        body=cache[pixels]=temp.getvalue()
                if len(body)>ico[2]:
                    raise ValueError(f"New {pixels}px icon exceeds upstream resource capacity")
                old=writes.get(token)
                if old is not None and old!=body:
                    raise ValueError("Icon ID used for different payloads")
                writes[token]=body
                # Group header must carry the exact per-image bytes and type.
                updates.append((off+i+2,b"\0\0"+struct.pack("<HHI",1,32,len(body))))
        if set(writes)!=set(icons):
            raise ValueError("Unreferenced upstream icon resource: refusing to leave old logos")
        for token,body in writes.items():
            data,p,size=icons[token]
            updates.extend([(data+4,struct.pack("<I",len(body))),(p,body.ljust(size,b"\0"))])
        return updates


def embed_windows_logo(executable,logo):
    with executable.open("r+b") as f, mmap.mmap(f.fileno(),0) as buf:
        updates=PEIcons(buf).plan(logo) # Validate the whole plan before any write.
        previous_end=-1
        for offset,data in sorted(updates):
            if offset<previous_end:
                raise ValueError("Overlapping PE icon modifications")
            previous_end=offset+len(data)
        for offset,data in updates:
            buf[offset:offset+len(data)]=data
        buf.flush()
    return updates
