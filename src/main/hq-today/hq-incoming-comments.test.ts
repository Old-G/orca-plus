import { src } from './hq-incoming-flow.fixture'
import { afterEach, expect, it, vi } from 'vitest'
import type { IncomingReviewRequest } from '../../shared/hq-incoming-review'
import { readHqIntake } from '../../shared/hq-slack-intake'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { bindIncomingHold } from './hq-incoming-hold'
import { reviewExternalSignal } from './hq-incoming-cards'
import { registerIncomingReview } from './hq-incoming-service'
import { incomingGitLabAccount } from './hq-incoming-source-account'
import { clickUpCardAccount } from './hq-router-scope'

const at = 1_800_000_001_000
const stamp = new Date(at).toISOString()
const mr = 'https://gitlab.com/example/example/-/merge_requests/8'
const owner = { id: 100, username: 'owner', state: 'active' }
let remaining = 0
const remote = vi.hoisted(() => ({ url: 'https://gitlab.com/example/example.git' }))
vi.mock('../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: async (args: string[]) => {
    const [command, option, host, path] = args
    if (
      command !== 'api' ||
      option !== '--hostname' ||
      host !== 'gitlab.com' ||
      args.length !== 4
    ) {
      throw new Error('Invalid read')
    }
    if (path === 'user') {
      return { stdout: JSON.stringify(owner) }
    }
    if (path === 'projects/10/merge_requests/8') {
      return {
        stdout: JSON.stringify({
          id: 80,
          iid: 8,
          project_id: 10,
          source_project_id: 10,
          source_branch: 'feature',
          web_url: mr,
          updated_at: stamp,
          state: 'opened',
          title: 'Update',
          author: owner,
          closed_at: null,
          merged_at: null
        })
      }
    }
    if (path === 'projects/10/merge_requests/8/notes/90' && remaining-- === 1) {
      return {
        stdout: JSON.stringify({
          id: 90,
          noteable_id: 80,
          noteable_iid: 8,
          project_id: 10,
          noteable_type: 'MergeRequest',
          author: { id: 200, username: 'reviewer', name: 'Reviewer', state: 'active' },
          system: false,
          body: src.text,
          created_at: stamp,
          updated_at: src.edit || stamp
        })
      }
    }
    throw new Error('Only the requested comment can be read once per action')
  }
}))
vi.mock('../git/remotes/repo-remote-queries', () => ({
  getRemoteUrl: async () => remote.url
}))
vi.mock('../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: async (host: string) =>
    host === 'gitlab-alias'
      ? { hostname: 'gitlab.com', resolved: true }
      : { hostname: null, resolved: false }
}))
vi.mock('./hq-spaces', () => ({
  hqPlacementRevision: () => 1,
  readHqSpacePlacing: async () => ({
    complete: true,
    projectOfRepo: new Map([['repo', 'example']]),
    spaces: [{ slug: 'room', repoIds: ['repo'], projects: ['example'] }]
  })
}))
vi.mock('./hq-router-guard', () => ({
  hqRouterAdmission: async () => ({ scope: 'scope', current: () => true })
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

let db: PulseDb
afterEach(() => {
  bindIncomingHold(undefined)
  db?.close()
  src.receiver = null
  src.text = 'Ready'
  src.edit = ''
  remote.url = 'https://gitlab.com/example/example.git'
})
async function openCard(provider: string) {
  db = new PulseDb(':memory:')
  const runtime = {
    pulseIntake: () => db.intake,
    pulseRouter: () => db.router,
    pulseHeadquarters: (room: string) => db.works.headquarters(room),
    pulseListWaitingReplyClaims: () => [],
    pulseListInbox: () => db.listInbox(),
    pulseAddInboxItem: (input: Parameters<PulseDb['addInboxItem']>[0]) => db.addInboxItem(input),
    pulseSetInboxCard: (id: string, change: Parameters<PulseDb['setInboxCard']>[1]) =>
      db.setInboxCard(id, change)
  } as unknown as OrcaRuntimeService
  const store = {
    getSettings: () => ({ hqPath: '/example', hqActiveSpace: 'room' }),
    getRepo: () => ({ id: 'repo', kind: 'git', path: '/example' })
  } as unknown as Store
  registerIncomingReview(store, runtime)
  const gitlab = provider === 'gitlab'
  const link = gitlab ? `${mr}#note_90` : 'https://app.clickup.com/t/aa12?comment=3'
  const full = `${'Long text '.repeat(640)}last line.`
  src.text = full
  const captured = reviewExternalSignal(
    runtime,
    {
      key: gitlab ? 'gitlab:example/example!8' : 'clickup:aa12',
      ts: gitlab ? 'note:90' : 'comment:3',
      link,
      at,
      text: gitlab ? full : full.slice(0, 2000),
      author: 'Reviewer',
      authorId: '200',
      fromOwner: false,
      forOwner: true,
      project: 'example',
      title: 'Task',
      reader: gitlab ? 'gitlab-mr-notes' : 'clickup-api'
    },
    gitlab
      ? {
          sourceAccount: incomingGitLabAccount(owner),
          sourceAuthorId: '200',
          sourceProjectId: 10,
          sourceUpdatedAt: stamp
        }
      : {
          sourceAccount: clickUpCardAccount({ id: '100', workspaceId: '20' }),
          sourceAuthorId: '200'
        },
    at
  )
  expect(captured).toBe(true)
  const item = db.listInbox()[0]
  expect(readHqIntake(item.refId)?.text.length).toBe(gitlab ? 4000 : 2000)
  const run = (request: IncomingReviewRequest) => {
    remaining = 1
    return src.receiver!({ sender: src.primary, senderFrame: src.primary.mainFrame }, request)
  }
  const inspect = async () => {
    const result = await run({ type: 'inspect', itemId: item.id })
    if (result.kind !== 'review') {
      throw new Error(result.kind)
    }
    return result.review
  }
  return { item, run, inspect, full }
}
it.each(['gitlab', 'clickup'])(
  'previews a full %s comment from a clipped card and never accepts the previous version',
  async (provider) => {
    const { item, run, inspect, full } = await openCard(provider)
    const review = await inspect()
    expect(review.blockers).toEqual([])
    expect(review.original).toBe(full)
    const target = review.targets.find((t) => t.kind === 'new')!
    const preview = (revision: string) =>
      run({
        type: 'preview',
        itemId: item.id,
        revision,
        workId: target.workId,
        target: target.id,
        body: 'Review',
        note: ''
      })
    const packet = await preview(review.revision)
    if (packet.kind !== 'preview') {
      throw new Error(packet.kind)
    }
    expect(packet.packet).toContain(full)
    src.text = `${full} More`
    src.edit = new Date(at + 1000).toISOString()
    expect((await run({ type: 'confirm', token: packet.token })).kind).toBe('changed')
    const revised = await inspect()
    expect(revised.original).toBe(src.text)
    expect(revised.revision).not.toBe(review.revision)
    src.text = `${full}${'X'.repeat(24000)}end`
    const oversized = await inspect()
    expect(oversized.original).toBe(src.text)
    expect((await preview(oversized.revision)).kind).toBe('unavailable')
    expect(db.listInbox()).toEqual([item])
  }
)

it('offers a destination when the checkout origin is an account-specific ssh alias', async () => {
  remote.url = 'git@gitlab-alias:example/example.git'
  const { inspect } = await openCard('gitlab')
  const review = await inspect()
  expect(review.targets.some((t) => t.kind === 'new')).toBe(true)
})

it('offers no destination when the ssh alias resolves to another host', async () => {
  remote.url = 'git@unknown-alias:example/example.git'
  const { inspect } = await openCard('gitlab')
  const review = await inspect()
  expect(review.targets.some((t) => t.kind === 'new')).toBe(false)
})
