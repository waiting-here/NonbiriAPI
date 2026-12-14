"""Compare the live SQLite object definitions with a pristine database created by the selected ELF."""
import hashlib
import json


def catalog_digest(conn):
    digest=hashlib.sha256()
    for row in conn.execute("""
        SELECT type,name,tbl_name,coalesce(sql,'') FROM sqlite_schema
        WHERE name NOT LIKE 'sqlite_%' AND type IN ('table','index','trigger','view')
        ORDER BY type,name
    """):
        digest.update(json.dumps(row,ensure_ascii=False,separators=(",",":")).encode()+b"\n")
    return digest.hexdigest()
