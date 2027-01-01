// Custom build (worktree-sweep): the removal of one worktree for scripts/orca-plus-worktree-sweep.mjs —
// read again, backed up, copied, cleared of saved work, removed, its branch deleted or kept.
import { existsSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import {
  backupRefName,
  dayStamp,
  isStaleProof,
  keepReasons,
  processInside
} from './orca-plus-worktree-sweep-rules.mjs'
import {
  archiveManifest,
  hiddenTracked,
  inspectIgnored,
  lockCheckout,
  readStatus
} from './orca-plus-worktree-sweep-files.mjs'
import {
  clearWorktree,
  putBack,
  readChanges,
  restoreHint,
  saveChanges
} from './orca-plus-worktree-sweep-snapshot.mjs'
import {
  checkoutKey,
  orcaEvidence,
  readOrca,
  removeCheckout,
  readProcesses
} from './orca-plus-worktree-sweep-orca.mjs'
import {
  deleteBranch,
  git,
  isServerProof,
  landedIn,
  pushedGone
} from './orca-plus-worktree-sweep-git.mjs'

/**
 * Reads the worktree again right before it goes. With `live`, the slow checks first (no checkout in the caches,
 * a pushed branch still HEAD on origin), then no process in it and Orca's view unchanged; last, so removal follows
 * at once, the same HEAD and branch, nothing uncommitted or hidden, the ignored files still copyable — and with
 * `sig`, the very ones just copied. Returns `{ manifest, changes, loose }`, or `{ why }` when it must stay.
 */
function recheck(row, ctx, { live, sig, changesSig }) {
  if (live) {
    const seen = readStatus(row.path)
    const deep = seen && inspectIgnored(row.path, seen, ctx.opts.maxCopyBytes, { deep: true })
    if (!deep || deep.over || deep.nested || deep.unreadable) {
      return { why: 'its ignored files changed: too big, unreadable or a checkout inside' }
    }
    const gone = pushedGone(row)
    const procs = readProcesses()
    const proc = procs ? processInside(procs, row.path) : 'running processes unread (lsof)'
    if (gone || proc) {
      return { why: gone ?? `a process works in it: ${proc}` }
    }
    const orca = readOrca(false)
    if (!orca) {
      return { why: 'Orca is not answering' }
    }
    const known = orca.byPath.get(row.path)
    if (
      ctx.opts.afterMerge &&
      checkoutKey(row.path, row.mainPath, row.head, row.branch, known) !== ctx.opts.afterMerge
    ) {
      return { why: 'the closed workspace changed' }
    }
    if ((known?.lastActivityAt ?? 0) > row.orcaActivityAt) {
      return { why: 'active in Orca since the check' }
    }
    // Why: a chat close does not count the tabs (Orca+ did), but one opened since then keeps it (Codex P2 24.11).
    if (known?.openTab && !row.orcaOpenTab) {
      return { why: 'a tab opened in it in Orca since the check' }
    }
    if ((known?.id ?? null) !== row.orcaId) {
      return { why: 'workspace or base changed since the check' }
    }
    const reasons = keepReasons({
      ...orcaEvidence(known, ctx.opts),
      underRoot: true,
      minIdleMs: 0,
      idleMs: null,
      dirtyCount: 0,
      hiddenCount: 0,
      landedIn: row.landedIn
    })
    if (reasons[0]) {
      return { why: reasons[0] }
    }
  }
  const head = git(row.path, 'rev-parse', 'HEAD')
  if (!head.ok || head.out !== row.head) {
    return { why: 'HEAD moved since the check' }
  }
  const ref = git(row.path, 'symbolic-ref', '-q', 'HEAD')
  if ((ref.ok ? ref.out.replace(/^refs\/heads\//, '') : null) !== row.branch) {
    return { why: 'its branch changed since the check' }
  }
  // Why: a server proof holds for this HEAD (checked above); a pushed one was rechecked by pushedGone;
  // a stale one claims nothing about the base.
  const claimsBase = !isServerProof(row.landedIn) && !isStaleProof(row.landedIn)
  if (claimsBase && !landedIn(row.path, row.mainPath, row.branch)) {
    return { why: 'base changed since the check' }
  }
  const status = readStatus(row.path)
  if (!status || (status.dirty.length > 0 && !row.uncommitted)) {
    return { why: 'uncommitted files appeared' }
  }
  const changes = row.uncommitted ? readChanges(row.path, ctx.opts.maxCopyBytes) : null
  if (changes?.why) {
    return { why: `uncommitted work cannot be saved: ${changes.why}` }
  }
  if (changes && changesSig !== undefined && changes.sig !== changesSig) {
    return { why: 'uncommitted files changed while they were saved' }
  }
  const hidden = hiddenTracked(row.path)
  if (!hidden || hidden.length > 0) {
    return { why: 'tracked files hidden from git status' }
  }
  const manifest = inspectIgnored(row.path, status, ctx.opts.maxCopyBytes, { deep: false })
  if (manifest.over || manifest.nested || manifest.unreadable) {
    return { why: 'its ignored files changed: too big, unreadable or a checkout inside' }
  }
  if (sig !== undefined && manifest.sig !== sig) {
    return { why: 'its ignored files changed while they were copied' }
  }
  return { manifest, changes, loose: status.loose }
}

export function removeOne(row, ctx) {
  const release = lockCheckout(ctx.opts.attic, row.path)
  if (!release) {
    return { ok: false, step: 'lock', err: 'another sweep is removing it' }
  }
  try {
    return removeLocked(row, ctx)
  } finally {
    release()
  }
}

function removeLocked(row, ctx) {
  const { now, log, opts } = ctx
  const before = recheck(row, ctx, { live: false })
  if (before.why) {
    return { ok: false, step: 'check before removal', err: before.why }
  }
  const { changes } = before
  const saved = changes ? saveChanges(row.path, row.head, changes) : null
  if (saved && !saved.ok) {
    return { ok: false, step: 'save of uncommitted files', err: saved.err }
  }
  const tip = saved?.commit ?? row.head
  const name = `${backupRefName(
    dayStamp(now),
    row.branch ?? `detached-${basename(row.path)}`,
    row.head
  )}${saved ? '-uncommitted' : ''}`
  // Why created, never moved (`''` = must not exist): a backup ref already there is another removal's, so
  // this one takes its own name and a failure here drops only its own (Codex P1 24.11, third review).
  const create = (ref) => (git(row.mainPath, 'update-ref', ref, tip, '').ok ? ref : null)
  const backup = create(name) ?? create(`${name}-${now}-${process.pid}`)
  if (!backup) {
    return { ok: false, step: 'backup ref', err: `git update-ref ${name} failed` }
  }
  const undo = (copy) => {
    git(row.mainPath, 'update-ref', '-d', backup, tip)
    if (copy) {
      rmSync(copy, { force: true })
    }
  }
  const copied = archiveManifest({
    repo: row.repo,
    wtPath: row.path,
    head: row.head,
    paths: [...before.manifest.paths, ...(changes?.secrets ?? [])],
    now,
    attic: opts.attic,
    // Untracked secrets are in no git object: this copy is their only one.
    saved: (changes?.secrets.length ?? 0) > 0
  })
  if (!copied.ok) {
    undo(null)
    return { ok: false, step: 'copy of ignored files', err: copied.err }
  }
  // Why again after the copy: an agent may have committed, a tab opened or a process written meanwhile.
  const after = recheck(row, ctx, {
    live: true,
    sig: before.manifest.sig,
    changesSig: changes?.sig
  })
  if (after.why) {
    undo(copied.copy)
    return { ok: false, step: 'check before removal', err: after.why }
  }
  const links = []
  let removed
  try {
    clearWorktree(row.path, {
      loose: after.loose,
      changes: after.changes,
      copied: after.manifest.paths,
      links
    })
    // Why no --delete-branch: Orca would delete the branch wherever it points by then; deleteBranch() checks.
    removed = removeCheckout(row)
  } catch (error) {
    removed = { ok: false, err: error.message }
  }
  if (!removed.ok || existsSync(row.path)) {
    const err = removed.err || removed.out || 'folder still there'
    if (existsSync(row.path)) {
      putBack(row.path, { links, commit: saved?.commit, changes, copy: saved && copied.copy })
    }
    // Why the ref and copy stay for saved work: what was put back is not proven whole.
    if (!saved) {
      undo(copied.copy)
    }
    return { ok: false, step: 'remove', err }
  }
  // Why: landedIn() proved the work is in the base; Orca keeps a branch it cannot prove merged (a rebased base).
  // A pushed or stale one is kept (keepsBranch).
  const branchDeleted = deleteBranch(row)
  const restoreWith = saved ? restoreHint(row.mainPath, backup, copied.copy) : undefined
  log({
    event: 'removed',
    repo: row.repo,
    path: row.path,
    branch: row.branch,
    head: row.head,
    landedIn: row.landedIn,
    backup,
    copy: copied.copy,
    branchDeleted,
    ...(saved ? { uncommitted: row.uncommitted, restore: restoreWith } : {}),
    trigger: opts.closedChat ? 'chat-close' : 'sweep'
  })
  return { ok: true, backup, copy: copied.copy, branchDeleted, restore: restoreWith }
}
