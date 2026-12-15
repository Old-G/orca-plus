// Custom build (hq-feed-posts): the feed's «done» rows — commits in the owner's projects, agent
// sessions that finished, and messages Approve actually let out to people.
import type { HqFeedItem } from '../../shared/hq-feed'
import { PULSE_BELL_KIND } from '../../shared/pulse-bell'
import type { PulseDecision, PulseDraft, PulseInboxItem } from '../../shared/pulse-types'
import { BODY_MAX, TITLE_MAX, clip, webUrl } from './hq-feed-fields'

export type HqFeedCommit = {
  project: string
  hash: string
  at: number
  author: string
  subject: string
}

// Why: fixups and merges are bookkeeping; the feature commit says what was done.
const BOOKKEEPING_COMMIT = /^(?:fixup!|squash!|amend!|wip\b|merge\b)/i
// Why: «ok», «готово» or a bare question say nothing about what was done.
export const HQ_FEED_SESSION_SAID_MIN = 40
// Why: a ClickUp task created or a shell command approved is not a message a person reads.
const MESSAGE_DRAFT_KINDS = new Set<PulseDraft['kind']>(['message', 'clickup-comment'])
const LOG_FORMAT = '--format=%H%x1f%ct%x1f%an%x1f%s'

export const HQ_FEED_COMMIT_LOG_ARGS = [
  'log',
  '--branches',
  '--since=3.days',
  '--no-merges',
  '-n',
  '40',
  LOG_FORMAT
]

function parseCommits(project: string, text: string): HqFeedCommit[] {
  return text.split('\n').flatMap((line): HqFeedCommit[] => {
    const [hash, seconds, author, subject] = line.split('\x1f')
    const at = Number(seconds) * 1000
    return hash && subject && Number.isFinite(at) && at > 0
      ? [{ project, hash, at, author: author ?? '', subject }]
      : []
  })
}

/** Recent commits of every project; a project git cannot read is skipped. */
export async function readHqFeedCommits(
  projects: readonly { path: string; name: string }[],
  log: (cwd: string) => Promise<string>
): Promise<HqFeedCommit[]> {
  const perProject = await Promise.all(
    projects.map(async (project) =>
      parseCommits(project.name, await log(project.path).catch(() => ''))
    )
  )
  return perProject.flat()
}

/** Why (pulse-main-stalls, 15.12): a `git log` per repo every five minutes was ~700 git runs an
 *  hour, and most repos had not moved. A repo whose branch refs look the same is skipped — its
 *  commits are already in the feed — and read anyway once an hour in case the stamp missed a move. */
export const HQ_FEED_COMMITS_FULL_READ_MS = 60 * 60_000

export type HqFeedCommitReaderDeps = {
  log: (cwd: string) => Promise<string>
  /** Changes when the repo's branches move; null = cannot tell, read the log. */
  refsStamp: (cwd: string) => Promise<string | null>
  now: () => number
}

/** Like readHqFeedCommits, but an unchanged repo costs no git run (its last commits are reused),
 *  and only rows the feed does not hold yet are returned: a new hash, or a hash whose project moved.
 *  Why: two checkouts of one repo share commits and the feed keeps the project of the last row per
 *  hash, so the project is chosen over all repos; re-sending every cached row was a synchronous
 *  upsert of thousands of unchanged rows every five minutes. Everything is sent again hourly. */
export function createHqFeedCommitReader(
  deps: HqFeedCommitReaderDeps
): (projects: readonly { path: string; name: string }[]) => Promise<HqFeedCommit[]> {
  const lastRead = new Map<string, { stamp: string; at: number; commits: HqFeedCommit[] }>()
  let sent = new Map<string, string>()
  let sentSince = Number.NEGATIVE_INFINITY
  return async (projects) => {
    const perProject = await Promise.all(
      projects.map(async (project): Promise<HqFeedCommit[]> => {
        // Why: stamp before log — a commit landing between them changes the next stamp, so it is
        // read on the next pass rather than lost.
        const stamp = await deps.refsStamp(project.path).catch(() => null)
        const last = lastRead.get(project.path)
        if (
          stamp !== null &&
          last?.stamp === stamp &&
          deps.now() - last.at < HQ_FEED_COMMITS_FULL_READ_MS
        ) {
          // Why: a repo shown under another name keeps that name, as a fresh read would.
          return last.commits.map((commit) => ({ ...commit, project: project.name }))
        }
        let text: string
        try {
          text = await deps.log(project.path)
        } catch {
          lastRead.delete(project.path)
          return []
        }
        const commits = parseCommits(project.name, text)
        if (stamp === null) {
          lastRead.delete(project.path)
        } else {
          lastRead.set(project.path, { stamp, at: deps.now(), commits })
        }
        return commits
      })
    )
    const latest = new Map<string, HqFeedCommit>()
    for (const commit of perProject.flat()) {
      latest.delete(commit.hash)
      latest.set(commit.hash, commit)
    }
    if (deps.now() - sentSince >= HQ_FEED_COMMITS_FULL_READ_MS) {
      sent = new Map()
      sentSince = deps.now()
    }
    const fresh = [...latest.values()].filter((commit) => sent.get(commit.hash) !== commit.project)
    sent = new Map([...latest.values()].map((commit) => [commit.hash, commit.project]))
    return fresh
  }
}

export function commitFeedItems(list: readonly HqFeedCommit[]): HqFeedItem[] {
  return list.flatMap((commit): HqFeedItem[] => {
    const subject = clip(commit.subject, TITLE_MAX)
    return subject && !BOOKKEEPING_COMMIT.test(subject)
      ? [
          {
            id: `commit:${commit.hash}`,
            source: 'git',
            kind: 'commit',
            at: commit.at,
            title: subject,
            body: null,
            url: null,
            project: clip(commit.project, 200),
            person: clip(commit.author, 200)
          }
        ]
      : []
  })
}

/** A finished agent turn: which session in which project, and the gist of what it said at the end. */
export function sessionFeedItems(items: readonly PulseInboxItem[]): HqFeedItem[] {
  return items.flatMap((item): HqFeedItem[] => {
    if (item.kind !== PULSE_BELL_KIND.agentFinished || !item.refId) {
      return []
    }
    let ref: unknown
    try {
      ref = JSON.parse(item.refId)
    } catch {
      return []
    }
    const field = (key: string): unknown =>
      ref && typeof ref === 'object' ? Reflect.get(ref, key) : undefined
    // Why: `full` keeps the report's lines (the feed's first-line post reads them); `said` is flat.
    const said = clip(field('full') ?? field('said'), BODY_MAX)
    const place = clip(field('place'), 200)
    if (!said || said.replace(/\s+/g, ' ').length < HQ_FEED_SESSION_SAID_MIN) {
      return []
    }
    return [
      {
        id: `session:${item.id}`,
        source: 'orca',
        kind: 'session',
        at: item.createdAt,
        title: clip(field('title'), TITLE_MAX) ?? place ?? 'Agent session',
        body: said,
        url: null,
        project: place ? (place.split(' / ')[0] ?? null) : null,
        person: clip(field('agent'), 200)
      }
    ]
  })
}

/** Approved messages to people that went out — not commands, not ones that never left. */
export function sentFeedItems(
  decisions: readonly PulseDecision[],
  drafts: readonly PulseDraft[]
): HqFeedItem[] {
  const delivered = new Map(
    drafts
      .filter((draft) => draft.status === 'sent' && MESSAGE_DRAFT_KINDS.has(draft.kind))
      .map((draft) => [draft.id, draft])
  )
  return decisions.flatMap((decision): HqFeedItem[] => {
    const draft = decision.draftId ? delivered.get(decision.draftId) : undefined
    const context = decision.sentContext
    if (
      decision.kind !== 'approval' ||
      (decision.outcome !== 'approved' && decision.outcome !== 'edited') ||
      !draft
    ) {
      return []
    }
    const service = context?.movedTo === 'clickup' ? 'ClickUp' : (context?.service ?? 'Slack')
    const to = context?.targetName ?? context?.taskName ?? draft.target
    return [
      {
        id: `orca:${decision.id}`,
        source: 'orca',
        kind: 'sent',
        at: decision.decidedAt,
        title: clip(to ? `${service} → ${to}` : service, TITLE_MAX) ?? 'Sent',
        body: clip(decision.body ?? draft.body, BODY_MAX),
        url: webUrl(context?.taskUrl),
        project: clip(context?.project ?? decision.project, 200),
        person: clip(context?.replyingTo, 200)
      }
    ]
  })
}
