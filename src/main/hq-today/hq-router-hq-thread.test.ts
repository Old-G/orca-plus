import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import * as slackBot from '../slack/slack-identity'
import * as slackReaderAccess from '../slack/slack-reader'
import * as slackReader from '../slack/slack-reader-token-store'
import { hqRouterAdmission } from './hq-router-guard'
import * as pages from '../hq-project-pages/hq-project-pages'
import { hqRouterUncertain } from './hq-router-triage'
import * as spaces from './hq-spaces'
import { hqRouterIntakeDeps } from './register-hq-router'

const now = Date.now()
const root = '1800000000.000001'
const reply: HqIntake = {
  channel: 'D100',
  ts: '1800000000.123456',
  threadTs: root,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'It is on the list',
  links: [],
  files: [],
  permalink: null,
  at: now,
  project: null,
  repoId: null,
  summary: ''
}
const space = {
  slug: 'work',
  name: 'Acme',
  color: '#aaa',
  messenger: 'slack',
  projects: ['support', 'integration'],
  repoIds: ['repo', 'api']
}
const placing = {
  spaces: [
    space,
    { ...space, slug: 'personal', messenger: 'other', projects: ['outside'], repoIds: ['off'] }
  ],
  groupRooms: new Map(),
  projectOfRepo: new Map([
    ['repo', 'support'],
    ['api', 'integration']
  ]),
  defaultRoom: null,
  complete: true
}

it('routes a reply in a thread an HQ Lead wrote in to the chat leading that work now', async () => {
  const c = new PulseCore(':memory:')
  const router = pulseRouter(() => c)
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  mkdirSync(join(folder, 'projects'))
  mkdirSync(join(folder, 'runs'))
  const mocks = [
    vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true),
    vi
      .spyOn(slackReader, 'getSlackReaderMetadata')
      .mockReturnValue({ teamId: 'T1', user: { id: 'owner' } } as never),
    vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null),
    vi.spyOn(slackReaderAccess, 'withSlackReader').mockResolvedValue(null),
    vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue(placing),
    vi
      .spyOn(pages, 'listHqProjectPages')
      .mockResolvedValue([{ slug: 'integration', repoId: 'api', title: null } as never])
  ]
  // The place's rule names a project, as a default; the thread is more exact than it.
  c.db
    .prepare('INSERT OR REPLACE INTO ledger_rules(place,project,at) VALUES (?,?,1)')
    .run(`dm:${reply.authorSlackId}`, 'support')
  c.db
    .exec(`INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at) VALUES
    ('lead-1','acme/lead-1','_all','HQ','done',1,1),
    ('lead-2','acme/lead-2','_all','HQ','done',1,1),
    ('lead-3','acme/lead-3','_all','HQ','done',1,1),
    ('worker','acme/worker','work','integration','working',1,${now}),
    ('outside','private/secret','personal','outside','working',1,${now});
    INSERT INTO chat_roles(session_id,role,at) VALUES
    ('lead-1','lead',1), ('lead-2','lead',1), ('worker','worker',1), ('outside','worker',1);`)
  const bind = (ts: string, task: string, source = 'approve') =>
    c.db
      .prepare(
        'INSERT OR REPLACE INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES (?, ?, ?, ?, ?, ?, 1)'
      )
      .run(reply.channel, ts, root, task, task, source)
  bind(root, 'lead-1')
  let anchor: unknown = null
  const wired = {
    pulseGetSession: (id: string) => getSession(c, id),
    pulseRouter: () => router,
    pulseIntake: () => intake(() => c),
    parts: { host: { openedAgentSessionRecordStore: () => null } },
    pulseChats: () => ({ taskLocks: () => [] }),
    pulseLiveSessionOf: (id: string) => id,
    pulseRouterAnchor: () => ({ hint: () => anchor, dispatch: () => ({ auto: false }) })
  } as unknown as OrcaRuntimeService
  const store = {
    getSettings: () => ({ hqPath: folder }),
    getWorkspaceSession: () => ({}),
    updateSettings() {}
  } as never
  const deps = hqRouterIntakeDeps(store, wired, {} as never)
  const route = async (draft: HqIntake = reply, mark = false) =>
    (await deps.route!(draft, { mark }))!
  try {
    expect(await route()).toMatchObject({ target: 'lead-1', how: 'thread' })

    // A project named in the text does not outweigh the thread, though the place's rule names another.
    expect(await route({ ...reply, text: 'It is in integration' })).toMatchObject({
      target: 'lead-1',
      how: 'thread'
    })

    c.db.exec(
      "INSERT INTO lead_handovers (from_lead, to_lead, to_session_id, at) VALUES ('lead-1','acme/lead-2','lead-2',2)"
    )
    const passed = await route()
    expect(passed).toMatchObject({ target: 'lead-2', how: 'thread' })
    expect(passed.askFirst).toBeUndefined()
    const kept = { ...reply, route: passed }
    expect(await deps.routeAllowed!(kept)).toBe(true)
    const admit = (target: string) => hqRouterAdmission(wired, () => folder, kept, 'send', target)
    expect(await admit('lead-2')).not.toBeNull()
    expect(await admit('lead-1')).toBeNull()

    anchor = {
      ok: true,
      target: 'lead-2',
      chain: [{ kind: 'anchor', chat: 'lead-1' }],
      why: 'our message in this thread',
      anchor: { via: 'thread' }
    }
    expect(await route(reply, true)).toMatchObject({ target: 'lead-2', sendFirst: true })
    anchor = { ...(anchor as object), target: 'worker' }
    expect(await route(reply, true)).toMatchObject({ target: 'new', askFirst: true })
    anchor = null

    // The message names a task another open chat holds.
    c.db.exec("UPDATE sessions SET task_ref = 'DEV-321' WHERE session_id = 'worker'")
    expect(await route({ ...reply, text: 'Can we enable it for DEV-321?' })).toMatchObject({
      target: 'new'
    })
    const named = { ...kept, text: 'Can we enable it for DEV-321?' }
    expect(await hqRouterAdmission(wired, () => folder, named, 'send', 'lead-2')).toBeNull()

    // The next Lead has no recorded role: offered by its address, and it waits for the owner's Send.
    c.db
      .exec(`INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at) VALUES
      ('old','acme/lead-site-move-plan','_all','HQ','closed',1,1),
      ('next','acme/lead-site-move-plan-2','_all','HQ','done',1,1);
      INSERT INTO chat_links(session_id,parent_session_id,via,at) VALUES ('next','old','launch',1);
      UPDATE router_bindings SET task = 'old', chat = 'old' WHERE ts = '${root}'`)
    const offered = async (): Promise<void> => {
      for (const mark of [false, true]) {
        anchor = mark
          ? {
              ok: true,
              target: 'old',
              revive: true,
              chain: [{ kind: 'anchor', chat: 'old' }],
              why: 'our message in this thread',
              anchor: { via: 'thread' }
            }
          : null
        const guess = await route(reply, mark)
        expect(guess).toMatchObject({ target: 'next', how: 'thread', askFirst: true, auto: false })
        expect(guess.sendFirst).not.toBe(true)
        const card = { ...reply, route: guess }
        expect(await deps.routeAllowed!(card)).toBe(true)
        const send = (check: 'send' | 'manual') =>
          hqRouterAdmission(wired, () => folder, card, check, 'next')
        expect(await send('send')).toBeNull()
        expect(await send('manual')).not.toBeNull()
        expect(hqRouterUncertain(card)).toBe(false)
      }
    }
    await offered()
    // A Lead with a recorded role launched for other work: offered the same way, while the old one is closed.
    c.db.exec(`UPDATE sessions SET address = 'acme/lead-help-desk' WHERE session_id = 'next';
      INSERT INTO chat_roles(session_id,role,at) VALUES ('old','lead',1), ('next','lead',1)`)
    await offered()
    anchor = null
    c.db.exec("UPDATE sessions SET state = 'done', closed_at = NULL WHERE session_id = 'old'")
    const own = await route()
    expect(own).toMatchObject({ target: 'old', how: 'thread' })
    expect(own.askFirst).toBeUndefined()
    c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'old'")
    // The anchor passes through the closed chat to other open work: the owner decides.
    anchor = {
      ok: true,
      target: 'lead-3',
      chain: [
        { kind: 'anchor', chat: 'old' },
        { kind: 'lead', chat: 'lead-3' }
      ],
      why: 'our message in this thread',
      anchor: { via: 'thread' }
    }
    expect(await route(reply, true)).toMatchObject({ target: 'new', askFirst: true })
    anchor = null
    bind(root, 'lead-1')

    // No open successor: routed like an unbound thread. A chat of another room: the owner is asked.
    c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'lead-2'")
    const closed = await route()
    expect(closed).toMatchObject({ target: 'new' })
    expect(closed.askFirst).toBeUndefined()
    expect(await admit('lead-2')).toBeNull()
    bind(root, 'outside')
    expect(await route()).toMatchObject({ target: 'new', askFirst: true })

    bind(`choice:${root}`, 'lead-3', 'choice')
    expect(await route()).toMatchObject({ target: 'lead-3', how: 'thread' })

    // The owner's choice on a top-level message outranks the room chat its link is bound to.
    const linkedTs = '1800000000.000002'
    c.db
      .prepare(
        "INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES (?, ?, ?, 'worker', 'worker', 'approve', 1)"
      )
      .run(reply.channel, linkedTs, linkedTs)
    c.db.exec(`INSERT INTO conversations(id,key,title,session_id,created_at,last_at) VALUES
      ('linked','slack:${reply.channel}:${linkedTs}','linked','worker',1,1);
      INSERT INTO conversation_messages(conversation_id,ts,direction,author_id,text,reader,at,session_id) VALUES
      ('linked','${linkedTs}','out','owner','ours','slack',1,'worker')`)
    bind(`choice:${reply.ts}`, 'lead-3', 'choice')
    const link = `https://acme.slack.com/archives/${reply.channel}/p${linkedTs.replace('.', '')}`
    anchor = {
      ok: true,
      target: 'worker',
      chain: [{ kind: 'anchor', chat: 'worker' }],
      why: 'our message in this DM',
      anchor: { via: 'dm', channel: reply.channel, ts: linkedTs }
    }
    for (const threadTs of [null, reply.ts]) {
      for (const venue of ['dm', 'group'] as const) {
        const card = { ...reply, threadTs, venue, links: [link] }
        expect(await route(card)).toMatchObject({ target: 'lead-3', how: 'thread' })
        // The anchor names another chat: the mark waits for the owner's Send, with no triage.
        const marked = await route(card, true)
        expect(marked).toMatchObject({
          target: 'lead-3',
          how: 'thread',
          askFirst: true,
          auto: false
        })
        expect(marked.sendFirst).toBeUndefined()
        expect(marked.why).toContain('came from another chat')
        expect(hqRouterUncertain({ ...card, route: marked })).toBe(false)
      }
    }
    // An anchor on another message still conflicts with the choice.
    anchor = { ...(anchor as object), anchor: { via: 'dm', channel: reply.channel, ts: root } }
    expect(await route({ ...reply, threadTs: null, links: [link] }, true)).toMatchObject({
      target: 'new',
      askFirst: true
    })
  } finally {
    mocks.forEach((mock) => mock.mockRestore())
    c.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
