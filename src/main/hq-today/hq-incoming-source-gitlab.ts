import * as z from 'zod'
import {
  HQ_GITLAB_AUTHOR,
  HQ_GITLAB_AUTHOR_ID,
  HQ_MR_HOST,
  hqMrIntent,
  hqMrMentions,
  hqMrOutcome
} from '../../shared/hq-mr-watch'
import { slackTsAt } from '../../shared/hq-waiting-replies'
import { HQ_INTAKE_TEXT_MAX } from '../../shared/hq-slack-intake'
import { readHqWaitingTags } from '../../shared/hq-waiting-tags'
import { glabExecFileAsync } from '../git/command-runner/hosted-cli/glab-exec-file'
import { hqGitLabIsBot } from './hq-gitlab-todo-reader'
import { incomingGitLabAccount } from './hq-incoming-source-account'
import {
  hold,
  verified,
  type IncomingSourceInput,
  type SourceResult
} from './hq-incoming-source-types'

const id = z.number().int().positive()
const date = z.string().refine((value) => Number.isFinite(Date.parse(value)))
const viewer = z.object({
  id,
  username: z.string().min(1),
  state: z.literal('active'),
  bot: z.literal(false).optional()
})
const person = viewer.extend({ name: z.string().min(1) })
const request = z.object({
  id,
  iid: id,
  project_id: id,
  web_url: z.string(),
  updated_at: date,
  source_project_id: id.nullable(),
  source_branch: z.string().min(1).nullable(),
  state: z.enum(['opened', 'merged', 'closed']),
  title: z.string(),
  author: z.object({ id }),
  merged_at: date.nullable(),
  closed_at: date.nullable(),
  merged_by: z.object({ id, name: z.string() }).nullable().optional()
})
const note = z.object({
  id,
  project_id: id,
  noteable_id: id,
  noteable_iid: id,
  noteable_type: z.literal('MergeRequest'),
  author: person,
  system: z.literal(false),
  body: z.string().min(1),
  updated_at: date,
  created_at: date,
  type: z.string().nullable().optional(),
  position: z.unknown().optional()
})
const approvals = z.object({
  id,
  iid: id,
  project_id: id,
  approved_by: z.array(z.object({ user: person })).nonempty()
})

type Request = z.infer<typeof request>
type Read = (path: string) => Promise<unknown>

function gitLabRef(input: IncomingSourceInput, url: URL) {
  const match = /^\/((?:[\w][\w.-]*\/)+[\w][\w.-]*)\/-\/merge_requests\/([1-9]\d*)$/.exec(
    url.pathname
  )
  const projectId = input.sourceProjectId
  if (
    !match ||
    !projectId ||
    !Number.isSafeInteger(projectId) ||
    projectId < 1 ||
    url.hostname !== HQ_MR_HOST ||
    url.search ||
    !Number.isSafeInteger(Number(match[2]))
  ) {
    return null
  }
  const repo = match[1]
  const iid = Number(match[2])
  const noteId = /^#note_([1-9]\d*)$/.exec(url.hash)?.[1] ?? null
  const { waiting, intake } = input
  if (intake) {
    if (
      !noteId ||
      intake.ts !== `note:${noteId}` ||
      !input.sourceUpdatedAt ||
      !input.sourceAuthorId
    ) {
      return null
    }
  } else if (waiting) {
    const text = [waiting.title, readHqWaitingTags(waiting.detail).text, waiting.sourceRef].join(
      '\n'
    )
    if (
      url.hash ||
      waiting.replyAuthorId !== HQ_GITLAB_AUTHOR_ID ||
      input.author !== HQ_GITLAB_AUTHOR ||
      waiting.replyParts?.length ||
      input.sourceIntent !== hqMrIntent(waiting.title) ||
      !hqMrMentions(text).refs.some((ref) => ref.projectPath === repo && ref.iid === iid)
    ) {
      return null
    }
  }
  return { host: HQ_MR_HOST, projectId, repo, iid, noteId }
}

async function verifyNote(
  read: Read,
  base: string,
  input: IncomingSourceInput,
  mr: Request,
  owner: number,
  noteId: string,
  refresh: boolean
) {
  if (mr.state !== 'opened' || mr.author.id !== owner || mr.source_project_id !== mr.project_id) {
    return null
  }
  const row = note.parse(await read(`${base}/notes/${noteId}`))
  const newer = refresh && Date.parse(row.updated_at) > Date.parse(input.sourceUpdatedAt ?? '')
  const displayed = row.body.trim()
  if (
    String(row.id) !== noteId ||
    row.project_id !== mr.project_id ||
    row.noteable_id !== mr.id ||
    row.noteable_iid !== mr.iid ||
    row.author.id === owner ||
    String(row.author.id) !== input.sourceAuthorId ||
    row.author.name !== input.author ||
    hqGitLabIsBot(row.author.username, new Set(), row.body) ||
    (!newer && row.updated_at !== input.sourceUpdatedAt) ||
    Date.parse(row.created_at) !== input.intake?.at ||
    Date.parse(row.updated_at) < Date.parse(row.created_at) ||
    !displayed ||
    (!newer && (refresh ? displayed.slice(0, HQ_INTAKE_TEXT_MAX) : displayed) !== input.original)
  ) {
    return null
  }
  return row
}

async function verifyFact(
  read: Read,
  base: string,
  input: IncomingSourceInput,
  mr: Request,
  repo: string
) {
  const { waiting, sourceIntent } = input
  const at = Math.round(Number(waiting?.replyTs) * 1000)
  if (
    !waiting ||
    !sourceIntent ||
    !Number.isSafeInteger(at) ||
    at < waiting.createdAt ||
    (mr.state === 'merged' && !mr.merged_at) ||
    (mr.state === 'closed' && !mr.closed_at) ||
    (input.sourceUpdatedAt && mr.updated_at !== input.sourceUpdatedAt)
  ) {
    return null
  }
  let approved: z.infer<typeof approvals> | null = null
  if (mr.state === 'opened' && sourceIntent === 'approve') {
    approved = approvals.parse(await read(`${base}/approvals`))
    if (approved.id !== mr.id || approved.iid !== mr.iid || approved.project_id !== mr.project_id) {
      return null
    }
  }
  const outcome = hqMrOutcome(
    { host: HQ_MR_HOST, projectPath: repo, iid: mr.iid },
    {
      state: mr.state,
      title: mr.title,
      url: mr.web_url,
      mergedBy: mr.merged_by?.name ?? null,
      mergedAt: mr.merged_at,
      closedAt: mr.closed_at,
      approvedBy: approved?.approved_by.map(({ user }) => user.name) ?? []
    },
    sourceIntent,
    at,
    waiting.createdAt
  )
  if (
    !outcome.done ||
    slackTsAt(outcome.at) !== waiting.replyTs ||
    `${HQ_GITLAB_AUTHOR}: ${outcome.text}` !== input.original
  ) {
    return null
  }
  return ['fact', sourceIntent, approved]
}

// The CLI has no connection revision. A more recent read invalidates the previous observation.
let observation = 0

export async function verifyGitLabSource(
  input: IncomingSourceInput,
  url: URL,
  refresh: boolean
): Promise<SourceResult> {
  const ref = gitLabRef(input, url)
  if (!ref) {
    return hold('The original GitLab project, merge request or comment is not confirmed.')
  }
  const started = ++observation
  const signal = AbortSignal.timeout(12_000)
  const read: Read = async (path) => {
    const { stdout } = await glabExecFileAsync(['api', '--hostname', HQ_MR_HOST, path], { signal })
    return JSON.parse(stdout)
  }
  const owner = viewer.parse(await read('user'))
  const account = incomingGitLabAccount(owner)
  if (!account || account !== (input.sourceAccount ?? input.intake?.sourceAccount)) {
    return hold('The original GitLab account is unavailable.')
  }
  const base = `projects/${String(ref.projectId)}/merge_requests/${String(ref.iid)}`
  const mr = request.parse(await read(base))
  if (
    mr.project_id !== ref.projectId ||
    mr.iid !== ref.iid ||
    mr.web_url !== url.origin + url.pathname
  ) {
    return hold('GitLab returned a different project or merge request.')
  }
  const comment = ref.noteId
    ? await verifyNote(read, base, input, mr, owner.id, ref.noteId, refresh)
    : null
  const content = ref.noteId
    ? comment && ['person', comment]
    : await verifyFact(read, base, input, mr, ref.repo)
  if (!content) {
    return hold('The GitLab author, comment or original merge request condition changed.')
  }
  const finalOwner = viewer.parse(await read('user'))
  if (incomingGitLabAccount(finalOwner) !== account || finalOwner.username !== owner.username) {
    return hold('The GitLab account changed during verification.')
  }
  const branch = mr.source_project_id === ref.projectId ? mr.source_branch : null
  return verified(
    input,
    account,
    [ref.host, ref.projectId, ref.iid, ref.noteId ?? mr.state],
    [owner, mr, ...content],
    () => started === observation && !signal.aborted,
    { ...ref, branch },
    comment ? { original: comment.body } : undefined
  )
}
