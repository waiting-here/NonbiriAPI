"""Run the selected real fixture service on private loopback and probe both stations and the API."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time


def run(binary,db,key):
    assert {v for _,v in socket.if_nameindex()}=={"lo"} and os.stat("/proc/self/ns/net").st_ino!=os.stat("/proc/1/ns/net").st_ino
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        port=s.getsockname()[1]
    env=dict(PATH="/usr/bin:/bin",GOMAXPROCS="2",NONBIRI_DB_PATH=str(db),NONBIRI_MASTER_KEY_FILE=str(key),
        NONBIRI_LISTEN_ADDR="127.0.0.1:"+str(port),NONBIRI_SITE_BASE_URL="https://127.0.0.1",NONBIRI_ADMIN_HOST="127.0.0.2",
        NONBIRI_ADMIN_USERNAME="rehearsal",NONBIRI_ADMIN_PASSWORD=secrets.token_hex(24),NONBIRI_DISCORD_CLIENT_ID="123",
        NONBIRI_DISCORD_CLIENT_SECRET=secrets.token_hex(12))
    with open(os.devnull,"wb") as log:
        child=subprocess.Popen([binary],env=env,stdin=subprocess.DEVNULL,stdout=log,stderr=log,cwd=db.parent)
        def get(host,path,extra=None):
            with contextlib.closing(http.client.HTTPConnection("127.0.0.1",port,timeout=3)) as conn:
                conn.request("GET",path,headers={"Host":host,"X-Forwarded-Proto":"https",**(extra or {})})
                res=conn.getresponse()
                return res.status,res.read(4096)
        try:
            end=time.monotonic()+30
            while time.monotonic()<end:
                if child.poll() is not None: raise RuntimeError("application failed before ready")
                try:
                    if get("127.0.0.1","/readyz")[0]==200: break
                except OSError: pass
                time.sleep(.05)
            result={}
            for host,name in (("127.0.0.1","user_ready"),("127.0.0.2","admin_ready")):
                status,body=get(host,"/readyz")
                assert status==200 and json.loads(body)["status"]=="ready"
                result[name]=status
            status,body=get("127.0.0.1","/v1/models")
            caller=key.parent/"fixture-caller"
            if caller.exists():
                assert status==401, (status,body[:160])
                code,models=get("127.0.0.1","/v1/models",{"Authorization":"Bearer "+caller.read_text()})
                assert code==200 and json.loads(models)["object"]=="list", (code,models[:160])
                result["authorized_models"]=code
            else:
                assert status==503 and json.loads(body)["error"]["code"]=="maintenance"
            result["models_without_credentials"]=status
            assert Path("/proc/"+str(child.pid)+"/exe").resolve()==Path(binary).resolve()
        finally:
            child.terminate()
            child.wait(timeout=30)
        assert child.returncode==0
        result["process_exit"]=child.returncode
        return result

if __name__=="__main__":
    print(json.dumps(run(*map(Path,sys.argv[1:]))))
