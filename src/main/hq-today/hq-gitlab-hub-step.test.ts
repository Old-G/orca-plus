import { describe, expect, it } from 'vitest'
import {
  hqIntakeBellItem,
  hqIntakeKey,
  HQ_INTAKE_KIND,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { runHqGitLabMrNotes, type HqGitLabMrNotesDeps } from './hq-gitlab-mr-notes'
import { hqGitLabStepCards, isHqGitLabHubStep } from './hq-gitlab-hub-step'
import { hqGitLabTodoAsks, type HqGitLabTodo } from './hq-gitlab-todo-reader'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString()
const SIGN = '<sub>Журнал MCP к hub: запись о шаге, не обсуждение.</sub>'
const VERSION = `**Новая версия \`9c7632a7\` (context/a.md): the rule says who takes the call** — @ann\n\nРешение: matches the interview.\n\n${SIGN}`
const MERGED = `**Согласовано и влито. Владелец задетых зон (@ann); проверки hub зелёные на \`7e9db022\`** — @ann\n\n${SIGN}`
const MERGING = `<!-- hub-mcp-merged-for: ann sha=7e9db022 -->\n**Согласовано, вливаю. Владелец задетых зон (@ann)** — Ann (@ann) через Acme\n\n${SIGN}`
const WITHDRAWN = `**Отозвано: main moved ahead** — @ann\n\n${SIGN}`
const STEPS = [VERSION, MERGED, MERGING, WITHDRAWN]
const PEOPLE = [
  'Move the timeout to config',
  `> ${VERSION.replaceAll('\n', '\n> ')}\n\nwhy was this rule changed?`,
  `${VERSION}\n\nwhy was this rule changed?`,
  `Why was this rule changed?\n\n${VERSION}`,
  `Drop the line «${SIGN}» from the notes`,
  'not a repeat: that rule says when, this one says what\n\n<sub>— @ann через MCP к hub</sub>'
]

async function run(
  bodies: readonly string[],
  over: Partial<HqGitLabMrNotesDeps> = {}
): Promise<{ asked: string[]; sent: string[]; skipped: string[]; ingested: string[] }> {
  const out = {
    asked: [] as string[],
    sent: [] as string[],
    skipped: [] as string[],
    ingested: [] as string[]
  }
  await runHqGitLabMrNotes(
    {
      enabled: () => true,
      mechanical: () => true,
      listOpenMrs: async () => [
        {
          project_id: 11,
          iid: 7,
          title: 'DEV-1: calls',
          web_url: 'https://gitlab.com/acme/app/-/merge_requests/7',
          source_branch: 'feature/calls',
          updated_at: at(1)
        }
      ],
      listNotes: async () =>
        bodies.map((body, index) => ({
          id: index + 1,
          body,
          system: false,
          author: { username: 'ann', name: 'Ann' },
          created_at: at(2)
        })),
      owner: async () => 'owner',
      bots: async () => [],
      projects: async () => ['app'],
      ingest: (signal) => {
        out.ingested.push(signal.text)
        return { conversationId: 'c1', step: 'new', added: true, waitingIds: [] }
      },
      chatsOfBranch: async () => [],
      forward: async (_chat, _mr, note) => out.sent.push(note.body),
      askNoChat: async (_mr, note) => out.asked.push(note.body),
      skipStep: (_mr, note) => out.skipped.push(note.body),
      now: () => NOW,
      ...over
    },
    { cursor: 0 }
  )
  return out
}

describe('the hub journal in GitLab', () => {
  it('a step the hub journal wrote in an MR never becomes a router card', async () => {
    const none = await run(STEPS)
    expect(none.asked).toEqual([])
    expect(none.skipped).toEqual(STEPS)

    const ledger = await run(STEPS, { mechanical: () => false })
    expect(ledger.ingested).toEqual([])
    expect(ledger.skipped).toEqual(STEPS)
  })

  it('a hub journal step still reaches the chat on the MR’s branch', async () => {
    const chat = await run([VERSION], { chatsOfBranch: async () => ['chat-1'] })
    expect(chat).toEqual({ asked: [], sent: [VERSION], skipped: [], ingested: [] })
  })

  it("a person's comment on the owner's MR still becomes a card", async () => {
    const people = await run(PEOPLE)
    expect(people.asked).toEqual(PEOPLE)
    expect(people.skipped).toEqual([])
  })

  it('a hub journal step that names the owner still becomes a card', async () => {
    const named = VERSION.replace('matches the interview', '@owner, is this right?')
    expect(await run([named])).toMatchObject({ asked: [named], skipped: [] })
    expect(isHqGitLabHubStep(named, 'owner')).toBe(false)
    expect(isHqGitLabHubStep(VERSION.replace('matches', '@owner-two'), 'owner')).toBe(true)
  })

  it('a to-do carrying a journal step asks the owner only when the step names him', () => {
    const todo: HqGitLabTodo = {
      id: '1',
      action: 'mentioned',
      targetType: 'MergeRequest',
      targetUrl: 'https://gitlab.com/acme/app/-/merge_requests/7',
      targetState: 'opened',
      targetTitle: 'calls',
      mrAuthor: 'owner',
      repo: 'acme/app',
      authorName: 'Ann',
      authorUsername: 'ann',
      body: VERSION,
      createdAt: NOW
    }
    const ctx = { owner: 'owner', bots: new Set<string>() }
    expect(hqGitLabTodoAsks(todo, ctx)).toBe(false)
    expect(hqGitLabTodoAsks({ ...todo, body: `${VERSION} @owner` }, ctx)).toBe(true)
    expect(
      hqGitLabTodoAsks({ ...todo, body: VERSION.replace('matches', '@owner matches') }, ctx)
    ).toBe(true)
  })

  it('closes only the journal cards still waiting for a chat', () => {
    const card = (id: string, over: Partial<HqIntake>): PulseInboxItem => {
      const intake: HqIntake = {
        channel: 'gitlab',
        ts: `note:${id}`,
        threadTs: null,
        author: 'Ann',
        authorSlackId: null,
        venue: 'channel',
        text: VERSION,
        links: [],
        files: [],
        permalink: `https://gitlab.com/acme/app/-/merge_requests/7#note_${id}`,
        at: NOW,
        repoId: null,
        project: null,
        summary: 's',
        ...over
      }
      const item = hqIntakeBellItem(intake)
      return {
        id,
        kind: HQ_INTAKE_KIND,
        title: item.title,
        body: item.body ?? null,
        urgency: 'normal',
        refKind: null,
        refId: item.refId ?? null,
        actions: [],
        dedupeKey: hqIntakeKey(intake),
        createdAt: NOW,
        readAt: null,
        doneAt: null,
        doneAction: null
      } as PulseInboxItem
    }
    const cards = [
      card('1', {}),
      card('2', { text: PEOPLE[1] }),
      card('3', { text: VERSION.replace('matches', '@owner matches') }),
      card('4', { sent: { chat: 'chat-1', title: null, at: NOW } }),
      card('5', { channel: 'clickup' })
    ]
    expect(hqGitLabStepCards(cards, 'owner')).toEqual([
      { id: '1', link: 'https://gitlab.com/acme/app/-/merge_requests/7#note_1' }
    ])
  })
})
