import os, hashlib, json
import sys
root=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); files=[]
for d,_,fs in os.walk(root):
    for f in fs:
        p=os.path.relpath(os.path.join(d,f),root)
        if p=="sw.js" or "LICENSE" in p or p.endswith(".md") or p.startswith(("tools/",".git")): continue
        files.append(p)
files.sort()
h=hashlib.sha256()
for p in files: h.update(p.encode()); h.update(open(os.path.join(root,p),"rb").read())
ver=h.hexdigest()[:10]
src=open(os.path.join(root,"sw.js")).read()
start=src.index('const VERSION'); end=src.index('self.addEventListener("install"')
src=src[:start]+f'const VERSION = "ctl-{ver}";\nconst FILES = {json.dumps(["./"]+files, indent=1)};\n\n'+src[end:]
open(os.path.join(root,"sw.js"),"w").write(src)
print(len(files),"files; version",ver)
