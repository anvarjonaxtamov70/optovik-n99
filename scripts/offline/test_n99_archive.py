"""Synthetic data only. Run with python3 -B test_n99_archive.py."""
import io
from pathlib import Path
import sqlite3
import tempfile
import unittest
import zipfile

from n99_archive import check_pair, inspect, private_read


def sample(folder, label):
    db = folder / label
    con = sqlite3.connect(db)
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("CREATE TABLE _cf_KV(k TEXT PRIMARY KEY,v BLOB) WITHOUT ROWID")
        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        con.execute("INSERT INTO _cf_KV VALUES(?,?)", (label, b"private-placeholder"))
        con.commit()
        return {"main.sqlite": db.read_bytes(),
                "main.sqlite-wal": Path(str(db) + "-wal").read_bytes(),
                "BOOKMARK.txt": b"00000001-00000002-00000003-" + b"0" * 32}
    finally:
        con.close()


def pack(parts):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for key, value in parts.items():
            z.writestr(key, value)
    return out.getvalue()


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.parts = sample(self.directory, "journal")
        self.journal = pack(self.parts)
        self.anchor = pack(sample(self.directory, "anchor"))

    def test_wal_only_row_roundtrip(self):
        report = check_pair(self.journal, self.anchor)
        self.assertFalse(report["releaseAuthorized"])
        self.assertGreater(report["objects"]["journal"]["walFrames"], 0)
        self.assertEqual(report["objects"]["journal"]["rows"], 1)
        self.assertNotIn("private-placeholder", str(report))

    def test_same_archive(self):
        with self.assertRaises(ValueError):
            check_pair(self.anchor, self.anchor)

    def test_invalid_archives(self):
        wal = self.parts["main.sqlite-wal"]
        broken = bytearray(wal)
        broken[-1] ^= 1
        for change in ({"INCOMPLETE.txt": b"stop"}, {"../out": b"x"},
                       {"BOOKMARK.txt": b"bad"}, {"main.sqlite": b"bad"},
                       {"main.sqlite-wal": wal[:-1]}, {"main.sqlite-wal": broken},
                       {"main.sqlite-wal": b""}):
            with self.subTest(keys=list(change)), self.assertRaises((ValueError, sqlite3.Error)):
                inspect(pack({**self.parts, **change}))

    def test_required_parts(self):
        for missing in self.parts:
            with self.subTest(missing=missing), self.assertRaises(ValueError):
                inspect(pack({k: v for k, v in self.parts.items() if k != missing}))

    def test_private_files(self):
        p = self.directory / "export.zip"
        p.write_bytes(self.journal)
        p.chmod(0o644)
        with self.assertRaises(ValueError):
            private_read(p)
        p.chmod(0o600)
        self.assertEqual(private_read(p), self.journal)
        link = self.directory / "link"
        link.symlink_to(p)
        with self.assertRaises(OSError):
            private_read(link)


if __name__ == "__main__":
    unittest.main()
