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
BUSY_CODES = (5, 6)  # SQLITE_BUSY, SQLITE_LOCKED


def copy(source, target):
    started = time.monotonic()

    def give_up_on_lock(status, _remaining, _total):
        # Why: Connection.backup retries a locked database for ever.
        if status in BUSY_CODES and time.monotonic() - started > LOCK_WAIT_SECONDS:
            raise TimeoutError(f"locked for over {LOCK_WAIT_SECONDS} s")

    src = sqlite3.connect(f"{Path(source).resolve().as_uri()}?mode=ro", uri=True, timeout=1)
    try:
        dst = sqlite3.connect(target)
        try:
            src.backup(dst, pages=-1, progress=give_up_on_lock)
        finally:
            dst.close()
    finally:
        src.close()


def main():
    source, target = sys.argv[1:3]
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
