"""Whether orca-plus-ship.sh --review-later may put HEAD on the Mac before its review. Reads only.

    python3 -I scripts/orca-plus-review-later.py <review.py> <repo>

Exit 0 = may go, 3 = may not: an open P0/P1 on these commits, or an unreviewed change on a risky path of
REVIEW.md (sends to people, databases). Any other exit = could not tell; the ship then runs the usual review.
"""
import subprocess
import sys
from pathlib import Path

REFUSED = 3


def refusals(review, repo):
    state = review.load_state()
    if state is None:
        raise RuntimeError("no review state")
    project = review.project_for(repo)
    found = [f"{title} (open in the journal: {row})" for row, title in review.open_serious(project["slug"], repo)]
    block = state.get("blocks", {}).get(project["slug"])
    if block and subprocess.run(["git", "-C", repo, "merge-base", "--is-ancestor", block["head"], "HEAD"]).returncode == 0:
        found.append(f"{block['count']} P0/P1 stopped the ship at {block['at'][:16]}, the fix has no re-check yet")
    patterns = review.rules.risky_patterns(review.read_text(Path(repo) / "REVIEW.md"))
    if not patterns:
        raise RuntimeError("REVIEW.md names no risky paths")
    # `unseen` notes rebased copies in `state`; it is never saved here.
    unread = review.unseen(state, project, ["HEAD"], covered=review.ledger_covered(clean_only=True))
    risky = {path for item in unread for path, _ in review.commit_files(repo, item["sha"])
             if review.rules.is_risky(path, patterns)}
    return found + [f"unreviewed change on a risky path: {path}" for path in sorted(risky)]


def main():
    reviewer, repo = Path(sys.argv[1]), sys.argv[2]
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(reviewer.parent))
    review = __import__(reviewer.stem)
    found = refusals(review, repo)
    for line in found:
        print(f"--review-later refused: {line}")
    return REFUSED if found else 0


if __name__ == "__main__":
    sys.exit(main())
