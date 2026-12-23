import hashlib, os, re, shutil, subprocess, tempfile, threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import zip_longest
from pathlib import Path
from PIL import Image, ImageOps
from PyQt6.QtCore import QFile

FORMATS = set("jpg jpeg jpe jfif png apng webp bmp gif tif tiff heic heif avif jxl jp2 tga dng arw cr2 cr3 nef nrw orf raf rw2 pef srw raw 3fr".split())
MAGICK = shutil.which("magick")
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
RULES = ["Keep First by Name", "Keep Last by Name", "Keep Oldest", "Keep Newest", "Keep by Folder Priority", "Manual Selection"]

class Cancelled(Exception): pass

def check(stop):
    if stop.is_set():
        raise Cancelled()

def stamp(p):
    s = p.lstat()
    if not p.is_file() or p.is_symlink() or p.resolve(strict=True) != p:
        raise ValueError("File path changed")
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns

@dataclass(frozen=True)
class Photo:
    path: Path
    rank: int
    protected: bool
    state: tuple
    created: float

    def verify(self):
        if stamp(self.path) != self.state:
            raise ValueError(f"File changed: {self.path}")

    def name(self):
        parts = re.split(r"(\d+)", self.path.stem.casefold())
        return tuple(int(t) if i%2 else t for i,t in enumerate(parts)), self.path.name.casefold(), str(self.path)

def selection(group, rule):
    if rule == 5:
        return set()
    if any(x.protected for x in group):
        return {x for x in group if not x.protected}
    key = [Photo.name,Photo.name,lambda x:x.state[3],lambda x:x.state[3],lambda x:x.rank][rule]
    keep = (max if rule in (1,3) else min)(group,key=key)
    return set(group)-{keep}

def command(p):
    if not MAGICK:
        raise RuntimeError("Install ImageMagick 7 and add magick to PATH.")
    return [MAGICK,"-limit","thread","2","-limit","memory","384MiB","-limit","disk","2GiB",
            "-regard-warnings",str(p),"-coalesce","-auto-orient","+repage","-colorspace","sRGB","-alpha","on","-type","TrueColorAlpha"]

def preview(p):
    return subprocess.check_output(command(p)+["-delete","1--1","-thumbnail","640x420>","-depth","8","png:-"],
                                   creationflags=FLAGS,stderr=subprocess.DEVNULL,timeout=35)

def png_blocks(im,stop):
    # Emit the same length-delimited 16-bit PAM stream as ImageMagick.
    pending=bytearray()
    for i in range(im.n_frames):
        check(stop)
        im.seek(i)
        frame=ImageOps.exif_transpose(im).convert("RGBA")
        w,h=frame.size
        pending.extend(f"P7\nWIDTH {w}\nHEIGHT {h}\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n".encode())
        rows=max(1,65536//w)
        for y in range(0,h,rows):
            check(stop)
            buf=frame.crop((0,y,w,min(y+rows,h))).tobytes()
            expanded=bytearray(len(buf)*2)
            expanded[::2]=buf
            expanded[1::2]=buf
            pending.extend(expanded)
            while len(pending)>=262144:
                yield bytes(pending[:262144])
                del pending[:262144]
    if pending: yield bytes(pending)

def pixels(x,stop):
    check(stop)
    x.verify()
    with x.path.open("rb") as f:
        header=f.read(26)
        if header.startswith(b"\x89PNG\r\n\x1a\n"):
            f.seek(0)
            with Image.open(f) as im:
                if header[24]<=8:
                    yield from png_blocks(im,stop)
                    x.verify()
                    return
                if im.n_frames>1:
                    raise ValueError("16-bit APNG skipped to avoid precision loss")
    with tempfile.TemporaryFile() as err:
        proc = subprocess.Popen(command(x.path)+["-depth","16","pam:-"], stdout=subprocess.PIPE,stderr=err,creationflags=FLAGS)
        timer = threading.Timer(120,proc.kill)
        timer.start()
        try:
            seen = False
            while chunk := proc.stdout.read(262144):
                check(stop)
                seen = True
                yield chunk
            if proc.wait() or not seen:
                err.seek(0)
                raise ValueError(err.read(500).decode(errors="replace") or "Decode failed or timed out")
            x.verify()
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            proc.stdout.close()

def digest(x,stop):
    h = hashlib.blake2b()
    for block in pixels(x,stop):
        h.update(block)
    return h.digest()

def identical(a,b,stop):
    left,right = pixels(a,stop),pixels(b,stop)
    try:
        return all(u==v for u,v in zip_longest(left,right))
    finally:
        left.close()
        right.close()

def validate(roots):
    if not roots or not any(not ref for p,ref in roots):
        raise ValueError("Add a folder to scan.")
    for i,(p,ref) in enumerate(roots):
        if not p.is_dir() or p.resolve()!=p:
            raise ValueError(f"Folder unavailable: {p}")
        if any(p.is_relative_to(q) or q.is_relative_to(p) for q,_ in roots[:i]):
            raise ValueError("Choose separate folders without nested or duplicate paths.")

def scan(roots,stop,report):
    validate(roots)
    files,errors,buckets = [],[],{}
    for rank,(root,ref) in enumerate(roots):
        for folder,dirs,names in os.walk(root,onerror=lambda e:errors.append(str(e))):
            check(stop)
            base=Path(folder)
            dirs[:]=[d for d in dirs if not (base/d).is_symlink() and not (base/d).is_junction()]
            for name in names:
                check(stop)
                p=base/name
                if p.suffix[1:].lower() not in FORMATS or p.is_symlink(): continue
                try:
                    s=p.stat()
                    files.append(Photo(p,rank,ref,stamp(p),getattr(s,"st_birthtime",s.st_ctime)))
                except Exception as e: errors.append(f"{p} — {e}")
            report(len(files),0,"Finding images")
    def read(x):
        try: return digest(x,stop)
        except Cancelled: raise
        except Exception as e: return str(e)
    with ThreadPoolExecutor(max_workers=2) as pool:
        for start in range(0,len(files),32):
            check(stop)
            batch=files[start:start+32]
            for i,(x,key) in enumerate(zip(batch,pool.map(read,batch)),start+1):
                check(stop)
                if isinstance(key,str): errors.append(f"{x.path} — {key}")
                else: buckets.setdefault(key,[]).append(x)
                report(i,len(files),"Reading pixels")
    compare=any(ref for p,ref in roots)
    groups=[]
    candidates=[g for g in buckets.values() if len(g)>1 and (not compare or len({x.protected for x in g})==2)]
    for i,g in enumerate(candidates,1):
        check(stop)
        report(i,len(candidates),"Verifying matches")
        try:
            if all(identical(g[0],x,stop) for x in g[1:]):
                groups.append(sorted(g,key=Photo.name))
            else: errors.append(f"Verification mismatch: {g[0].path}")
        except Cancelled: raise
        except Exception as e: errors.append(f"{g[0].path} — {e}")
    check(stop)
    return groups,errors,len(files)

def cleanup(groups,chosen,roots,dest,prune,stop,report):
    validate(roots)
    if dest is not None:
        dest=dest.resolve(strict=True)
        if not dest.is_dir() or any(dest.is_relative_to(p) or p.is_relative_to(dest) for p,_ in roots):
            raise ValueError("Choose a destination separate from all scan folders.")
    done,errors,n=0,[],0
    for g in groups:
        victims=[x for x in g if x in chosen]
        if not victims: continue
        keep=next((x for x in g if x.protected),next((x for x in g if x not in chosen),None))
        if not keep or any(x.protected for x in victims):
            raise ValueError("Unsafe selection. Keep at least one copy and all references.")
        for x in victims:
            if stop.is_set(): return done,errors
            n+=1
            report(n,len(chosen),"Rechecking files")
            try:
                root,ref=roots[x.rank]
                if ref or not x.path.is_relative_to(root) or not identical(keep,x,stop):
                    raise ValueError("Protection or pixel check failed")
                target=None
                if dest:
                    target=dest/x.path.name
                    k=1
                    while os.path.lexists(target):
                        target=dest/f"{x.path.stem} ({k}){x.path.suffix}"
                        k+=1
                    if dest.resolve(strict=True)!=dest: raise ValueError("Destination changed")
                keep.verify()
                x.verify()
                check(stop)
                f=QFile(str(x.path))
                if not (f.rename(str(target)) if target else f.moveToTrash()):
                    raise OSError(f.errorString())
                done+=1
                if prune:
                    d=x.path.parent
                    while d!=root and d.is_relative_to(root) and d.resolve()==d:
                        try: d.rmdir()
                        except OSError: break
                        d=d.parent
            except Cancelled: return done,errors
            except Exception as e: errors.append(f"{x.path} — {e}")
    return done,errors


