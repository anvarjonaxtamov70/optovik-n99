"""Offline check of two trusted Cloudflare SQLite export ZIPs, Python 3.11+.

Usage: python3 -I n99_archive.py JOURNAL.zip ANCHOR.zip
Use private, owner-only local files. No service connections, deployments, raw
data output or modifications of the input archives. The source of each archive
and the freshness of the live data must be checked independently.
"""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import struct
import sys
import tempfile
import zipfile

LIMIT = 64 * 1024 * 1024
FILES = {"main.sqlite", "main.sqlite-wal", "BOOKMARK.txt"}
MARK = re.compile(rb"[a-f0-9]{8}(?:-[a-f0-9]{8}){2}-[a-f0-9]{32}")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def private_read(path):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags), "rb") as source:
        before = os.fstat(source.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                and before.st_uid == os.getuid() and not before.st_mode & 0o077
                and 0 < before.st_size <= LIMIT, "private input")
        data = source.read(before.st_size + 1)
        after = os.fstat(source.fileno())
        require(before.st_size == len(data) == after.st_size
                and before.st_ctime_ns == after.st_ctime_ns
                and before.st_mtime_ns == after.st_mtime_ns, "input changed")
        return data


def wal_frames(wal):
    if not wal:
        return 0
    require(len(wal) >= 32, "short WAL")
    magic, version, size = struct.unpack_from(">III", wal)
    require(magic in (0x377f0682, 0x377f0683) and version == 3007000
            and 512 <= size <= 65536 and size & (size - 1) == 0, "WAL header")
    frames, remainder = divmod(len(wal) - 32, size + 24)
    require(frames > 0 and remainder == 0, "incomplete frames")
    last = len(wal) - size - 24
    require(struct.unpack_from(">I", wal, last + 4)[0] > 0, "uncommitted tail")
    return frames


def state(db):
    db.execute("PRAGMA trusted_schema=OFF")
    require(db.execute("PRAGMA integrity_check(1)").fetchall() == [("ok",)], "integrity")
    tables = db.execute("SELECT name FROM sqlite_schema WHERE type='table'").fetchall()
    require(tables == [("_cf_KV",)], "unexpected schema")
    count = db.execute('SELECT count(*) FROM "_cf_KV"').fetchone()[0]
    require(0 < count <= 1024, "row count")
    # Compare row content without exporting keys or values to the report.
    digest = hashlib.sha256()
    for row in db.execute('SELECT * FROM "_cf_KV" ORDER BY 1'):
        digest.update(hashlib.sha256(repr(row).encode()).digest())
    return count, digest.digest()


def inspect(data):
    require(0 < len(data) <= LIMIT, "archive size")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        require(len(entries) == len(FILES) and {e.filename for e in entries} == FILES,
                "unexpected, duplicate, incomplete or missing entry")
        require(all(e.orig_filename == e.filename and not e.flag_bits & 1
                    and e.compress_type == zipfile.ZIP_STORED
                    and e.compress_size == e.file_size
                    and not stat.S_ISLNK(e.external_attr >> 16) for e in entries)
                and sum(e.file_size for e in entries) <= LIMIT, "unsafe entry")
        require(archive.getinfo("BOOKMARK.txt").file_size <= 128, "bookmark size")
        bookmark = archive.read("BOOKMARK.txt").strip()
        require(MARK.fullmatch(bookmark), "bookmark")
        base = archive.read("main.sqlite")
        wal = archive.read("main.sqlite-wal")
    require(base.startswith(b"SQLite format 3\0"), "database header")
    frames = wal_frames(wal)
    with tempfile.TemporaryDirectory(prefix="private-check-") as tmp:
        path = Path(tmp).resolve() / "main.sqlite"
        path.write_bytes(base)
        Path(str(path) + "-wal").write_bytes(wal)
        with contextlib.closing(sqlite3.connect(path, timeout=1, isolation_level=None)) as db:
            db.execute("PRAGMA temp_store=MEMORY")
            before = state(db)
            # SQLite may silently ignore an invalid or truncated WAL. Require
            # that every supplied frame was recognized and checkpointed.
            if frames:
                result = db.execute("PRAGMA wal_checkpoint(FULL)").fetchone()
                require(result == (0, frames, frames), "WAL replay")
            require(db.execute("PRAGMA journal_mode=DELETE").fetchone() == ("delete",),
                    "checkpoint")
        with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1",
                                               uri=True)) as db:
            require(state(db) == before, "standalone copy differs")
        return {"rows": before[0], "walFrames": frames,
                "archiveSha256": hashlib.sha256(data).hexdigest(),
                "bookmarkSha256": hashlib.sha256(bookmark).hexdigest()}


def check_pair(journal, anchor):
    require(journal != anchor, "same archive")
    reports = {"journal": inspect(journal), "anchor": inspect(anchor)}
    require(reports["anchor"]["rows"] == 1, "anchor count")
    return {"status": "OFFLINE_SQLITE_CHECK_ONLY", "objects": reports,
            "liveStateVerified": False, "crossObjectAtomic": False,
            "logicalScopeVerified": False, "liveRestore": False,
            "releaseAuthorized": False}


if __name__ == "__main__":
    os.umask(0o077)
    try:
        require(len(sys.argv) == 3, "arguments")
        print(json.dumps(check_pair(*(private_read(p) for p in sys.argv[1:]))))
    except Exception:
        sys.exit("STOP: archive pair not verified. No live action.")
