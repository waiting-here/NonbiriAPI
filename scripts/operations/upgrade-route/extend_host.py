"""Add after-open selection and optional pre-expanded installation to the reviewed dual-copy host kit."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import tempfile

HERE=Path(__file__).resolve().parent
PIN="37fd01755896917101ae9851fc0fd385275b38550166d0e596d90fa5af695c5f"

def extend(base,out):
    src=(base/"host_install.py").read_bytes()
    if hashlib.sha256(src).hexdigest()!=PIN or out.exists():
        raise ValueError("select the reviewed install driver and a fresh destination")
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        kit=Path(tmp)/"kit"
        shutil.copytree(base,kit)
        for n in ("after_open.py","after_open.sh","expanded_install.py"): shutil.copyfile(HERE/n,kit/n)
        s=src.decode()
        s=s.replace("import release_identity as release","import release_identity as release\nimport expanded_install")
        s=s.replace('        csha=subprocess.check_output(cmd,text=True,timeout=30).strip()',
            '        cmd.extend(expanded_install.admission_args(self))\n        csha=subprocess.check_output(cmd,text=True,timeout=30).strip()')
        s=s.replace('            need=self.reserve+self.c["raw_bytes"]',
            '            need=self.reserve+(0 if expanded_install.available(self,a) else self.c["raw_bytes"])')
        s=s.replace('space(self.dbdir)>=self.reserve+self.c["raw_bytes"]',
            'space(self.dbdir)>=self.reserve+(0 if expanded_install.available(self,a) else self.c["raw_bytes"])')
        s=s.replace('        if not ready.exists():',
            '        if not ready.exists():\n            expanded_install.adopt(self,a,tag)\n        if not ready.exists():')
        (kit/"host_install.py").write_text(s)
        os.rename(kit,out)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--base",type=Path,required=True)
    p.add_argument("--out",type=Path,required=True)
    a=p.parse_args()
    extend(a.base,a.out)
