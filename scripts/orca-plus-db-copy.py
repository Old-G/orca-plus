"""Copy one SQLite database, whole, while other processes keep writing to it.

Usage: python3 orca-plus-db-copy.py <source> <copy>

Why not `sqlite3 .backup`: it copies 100 pages at a time and starts over whenever another connection
writes between two portions, so a multi-GB database the running app writes to never finishes
(a ship stood on it for over half an hour, 22.12). One step reads the whole database in one snapshot.
"""
import os
import sqlite3
import sys
import time
from pathlib import Path

LOCK_WAIT_SECONDS = 10
PORTIONS_SECONDS = 60
PORTION_PAGES = 1000
BUSY_CODES = (5, 6)  # SQLITE_BUSY, SQLITE_LOCKED


class PortionsTookTooLong(Exception):
    pass


def back_up(src, dst, pages):
    started = time.monotonic()

    def watch(status, _remaining, _total):
        elapsed = time.monotonic() - started
        # Why: Connection.backup retries a locked database for ever.
        if status in BUSY_CODES and elapsed > LOCK_WAIT_SECONDS:
            raise TimeoutError(f"locked for over {LOCK_WAIT_SECONDS} s")
        if pages > 0 and elapsed > PORTIONS_SECONDS:
            raise PortionsTookTooLong

    src.backup(dst, pages=pages, progress=watch, sleep=0.01)


def copy(source, target):
    # Why rw and not ro: a journal left by a crashed writer is rolled back only by a connection that may
    # write; rw never creates a missing source.
    src = sqlite3.connect(f"{Path(source).resolve().as_uri()}?mode=rw", uri=True, timeout=LOCK_WAIT_SECONDS)
    try:
        dst = sqlite3.connect(target)
        try:
            # Why portions without a WAL: there one long read blocks every writer until it ends.
            if src.execute("pragma journal_mode").fetchone()[0] != "wal":
                try:
                    return back_up(src, dst, PORTION_PAGES)
                except PortionsTookTooLong:
                    pass
            back_up(src, dst, -1)
        finally:
            dst.close()
    finally:
        src.close()


def main():
    source, target = sys.argv[1:3]
    if os.path.exists(target):
        print(f"orca-plus-db-copy: {target} already exists, left as it is", file=sys.stderr)
        return 1
    try:
        copy(source, target)
    except (sqlite3.Error, OSError) as error:
        for leftover in (target, f"{target}-journal", f"{target}-wal", f"{target}-shm"):
            if os.path.exists(leftover):
                os.remove(leftover)
        print(f"orca-plus-db-copy: {source}: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
