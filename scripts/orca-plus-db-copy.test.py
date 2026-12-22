"""python3 scripts/orca-plus-db-copy.test.py"""
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "orca-plus-db-copy.py")


def run(source, target, timeout=30):
    return subprocess.run([sys.executable, SCRIPT, source, target], capture_output=True, text=True, timeout=timeout)


class DbCopy(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory(prefix="db copy #")
        self.addCleanup(self.dir.cleanup)
        self.source = os.path.join(self.dir.name, "live.db")
        self.target = os.path.join(self.dir.name, "copy.db")

    def test_finishes_whole_while_another_connection_keeps_writing(self):
        live = sqlite3.connect(self.source, check_same_thread=False, isolation_level=None)
        live.execute("pragma journal_mode=wal")
        live.execute("create table t(i integer primary key, b blob)")
        live.execute("begin")
        live.executemany("insert into t(b) values(?)", ((os.urandom(4000),) for _ in range(20000)))
        live.execute("commit")
        # Only in the -wal: a copy of the main file alone would lose this row.
        live.execute("pragma wal_checkpoint(truncate)")
        live.execute("pragma wal_autocheckpoint=0")
        live.execute("create table sentinel(i)")
        live.execute("insert into sentinel values(7)")
        stop = threading.Event()

        def write():
            while not stop.is_set():
                live.execute("insert into t(b) values(x'00')")
                time.sleep(0.005)

        writer = threading.Thread(target=write)
        writer.start()
        try:
            result = run(self.source, self.target)
        finally:
            stop.set()
            writer.join()
        live.close()
        self.assertEqual(result.returncode, 0, result.stderr)
        copy = sqlite3.connect(self.target)
        self.assertEqual(copy.execute("pragma integrity_check").fetchone()[0], "ok")
        self.assertGreaterEqual(copy.execute("select count(*) from t").fetchone()[0], 20000)
        self.assertEqual(copy.execute("select i from sentinel").fetchall(), [(7,)])
        copy.close()

    def test_a_journal_left_by_a_crashed_writer_is_rolled_back(self):
        crash = (
            "import os,sqlite3,sys\n"
            "c=sqlite3.connect(sys.argv[1],isolation_level=None)\n"
            "c.execute('create table t(i)'); c.execute('insert into t values(1)')\n"
            "c.execute('pragma cache_size=1'); c.execute('begin')\n"
            "c.execute('update t set i=2')\n"
            "c.executemany('insert into t values(zeroblob(?))',((3000,) for _ in range(500)))\n"
            "os._exit(0)\n"
        )
        subprocess.run([sys.executable, "-c", crash, self.source], check=True)
        self.assertTrue(os.path.exists(f"{self.source}-journal"))
        result = run(self.source, self.target)
        self.assertEqual(result.returncode, 0, result.stderr)
        copy = sqlite3.connect(self.target)
        self.assertEqual(copy.execute("select i from t").fetchall(), [(1,)])
        copy.close()

    def test_an_existing_copy_is_never_touched(self):
        with open(self.target, "w") as f:
            f.write("older copy")
        self.assertEqual(run(os.path.join(self.dir.name, "missing.db"), self.target).returncode, 1)
        with open(self.target) as f:
            self.assertEqual(f.read(), "older copy")

    def test_a_file_that_is_not_sqlite_fails_and_leaves_nothing(self):
        with open(self.source, "w") as f:
            f.write("not a database " * 100)
        self.assertEqual(run(self.source, self.target).returncode, 1)
        self.assertFalse(os.path.exists(self.target))

    def test_a_locked_database_fails_instead_of_waiting_for_ever(self):
        holder = sqlite3.connect(self.source, isolation_level=None)
        holder.execute("create table t(i)")
        holder.execute("begin exclusive")
        self.assertEqual(run(self.source, self.target).returncode, 1)
        self.assertFalse(os.path.exists(self.target))
        holder.close()


if __name__ == "__main__":
    unittest.main()
