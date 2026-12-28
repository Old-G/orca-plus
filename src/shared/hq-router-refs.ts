import type { HqRouterChat } from './hq-router'

const SLACK_LINK = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/

/** A link in the text to a Slack message, as channel and ts. */
export function hqRouterLinkedMessage(
  links: readonly string[]
): { channel: string; ts: string } | null {
  for (const link of links) {
    const match = SLACK_LINK.exec(link)
    if (match) {
      return { channel: match[1], ts: `${match[2]}.${match[3]}` }
    }
  }
  return null
}

const DEV = /\bDEV-\d{2,7}\b/gi
const MR =
  /(?:\/merge_requests\/(\d+)|\/pull\/(\d+)|(?:^|[\s(])!(\d{1,6})\b|\b(?:MR|PR)\s*#?(\d{1,6})\b)/gi
// Why this shape: a branch is named with a slash and a hyphen (`feat/new-thing`); links are cut first.
const BRANCH = /(?:^|[\s`'"(])([a-z][\w.-]*\/[\w.-]*-[\w./-]*[\w])(?=$|[\s`'".,;:)])/gim

/** Task ids, MR numbers and branch names the text names, as the strings a chat would carry. */
export function hqRouterRefs(text: string): { tasks: string[]; mrs: string[]; branches: string[] } {
  const tasks = [...new Set([...text.matchAll(DEV)].map((m) => m[0].toUpperCase()))]
  const mrs = [
    ...new Set([...text.matchAll(MR)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]).filter(Boolean))
  ]
  const bare = text.replace(/https?:\/\/\S+/g, ' ')
  const branches = [...new Set([...bare.matchAll(BRANCH)].map((m) => m[1]))]
  return { tasks, mrs, branches }
}

/** How surely a chat's MR is the linked one: its repository's link and no other, a bare number in a project
 *  of that name, the number alone, or the number under another repository (renamed, or not the same MR):
 *  that chat is never the address, yet it holds a send. */
export type HqRouterMrProof = 'link' | 'project' | 'number' | 'other'

type RefMatch = {
  chat: HqRouterChat
  ref: string
  via?: 'task' | 'address'
  /** Only for an MR the message links; a bare number names no repository. */
  mr?: HqRouterMrProof
  /** The chat's recorded task is this MR; without it the number stands in its title or report. */
  recorded?: boolean
}

const MR_LINK = /(https?:\/\/[^\s<>|"'()]+?)\/(?:-\/)?(?:merge_requests|pull)\/(\d+)/gi

type MrRepo = { host: string; path: string }

/** The repositories in whose links the text has this MR number, however the link spells them. */
function mrRepos(text: string, number: string): MrRepo[] {
  return [...text.matchAll(MR_LINK)].flatMap((m) => {
    if (m[2] !== number || !URL.canParse(m[1])) {
      return []
    }
    const { host, pathname } = new URL(m[1])
    const path = pathname
      .toLowerCase()
      .replace(/\/{2,}/g, '/')
      .replace(/(?:\.git)?\/?$/, '')
    return [{ host: host.replace(/^www\./, ''), path }]
  })
}

const slug = (name: string | null | undefined): string =>
  (name ?? '').toLowerCase().replace(/[_\s]+/g, '-')

function matchMr(
  chat: HqRouterChat,
  number: string,
  needle: RegExp,
  linked: readonly MrRepo[]
): RefMatch | null {
  const words = [chat.taskRef, chat.title, chat.lastReport].filter(Boolean).join('\n')
  if (!needle.test(words)) {
    return null
  }
  const ref = `MR !${number}`
  if (!linked.length) {
    return { chat, ref }
  }
  const own = mrRepos(words, number)
  const named = linked.some((repo) => slug(repo.path.split('/').at(-1)) === slug(chat.project))
  const bareTask = named && needle.test(chat.taskRef ?? '')
  if (own.length) {
    const at = (repo: MrRepo): MrRepo[] => linked.filter(({ path }) => path === repo.path)
    const exact = (repo: MrRepo): boolean => at(repo).some(({ host }) => host === repo.host)
    // Why every link: a report may mention another repository's MR of this number.
    const proved = own.every(exact)
    // Why the path alone is not «other»: one server may have two names.
    const near = own.some((repo) => at(repo).length > 0)
    const task = mrRepos(chat.taskRef ?? '', number)
    const recorded = task.length ? task.some(exact) : bareTask
    return { chat, ref, mr: proved ? 'link' : near ? 'number' : 'other', recorded }
  }
  return { chat, ref, mr: named ? 'project' : 'number', recorded: bareTask }
}

/** Beside the chat whose recorded task is the MR, a link in another chat's report is a mention, no proof. */
function withoutMentions(hits: readonly RefMatch[]): RefMatch[] {
  return hits.some((hit) => hit.recorded)
    ? hits.map((hit) =>
        hit.mr === 'link' && !hit.recorded ? { ...hit, mr: 'number' as const } : hit
      )
    : [...hits]
}

const MR_RANK: Record<HqRouterMrProof, number> = { link: 0, project: 1, number: 2, other: 3 }
/** The chat of the linked MR's own repository first. */
export const hqRouterMrOrder = (a: Pick<RefMatch, 'mr'>, b: Pick<RefMatch, 'mr'>): number =>
  a.mr && b.mr ? MR_RANK[a.mr] - MR_RANK[b.mr] : 0

function matchRef(
  chat: HqRouterChat,
  ref: string,
  needle: RegExp,
  incomingTask: boolean
): RefMatch | null {
  // A project slug can contain a different ticket. Only the chat name can hint at the work.
  if (incomingTask && chat.taskRef && needle.test(chat.taskRef)) {
    return { chat, ref, via: 'task' }
  }
  const title = incomingTask && chat.address === chat.title ? null : chat.title
  if ([chat.taskRef, title, chat.lastReport].some((field) => !!field && needle.test(field))) {
    return { chat, ref }
  }
  if (!incomingTask || chat.taskRef) {
    return null
  }
  const name = chat.address?.split('/').at(-1)
  return name && needle.test(name) ? { chat, ref, via: 'address' } : null
}

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The open chats that carry a ref the message names, and which ref matched. */
export function hqRouterRefMatches(
  text: string,
  chats: readonly HqRouterChat[],
  incoming = false
): RefMatch[] {
  const refs = hqRouterRefs(text)
  const byWords = (ref: string, needle: RegExp, incomingTask = false) =>
    chats.map((chat) => matchRef(chat, ref, needle, incomingTask))
  const found = [
    ...refs.tasks.flatMap((ref) => byWords(ref, new RegExp(`\\b${escape(ref)}\\b`, 'i'), incoming)),
    ...refs.mrs.flatMap((ref) => {
      const needle = new RegExp(`(?:!|merge_requests/|pull/|MR\\s*#?|PR\\s*#?)${ref}\\b`, 'i')
      const linked = mrRepos(text, ref)
      return withoutMentions(
        chats.flatMap((chat) => matchMr(chat, ref, needle, linked) ?? [])
      ).sort(hqRouterMrOrder)
    }),
    ...refs.branches.flatMap((ref) => byWords(ref, new RegExp(escape(ref), 'i')))
  ]
  const out: RefMatch[] = []
  // Why «other» last: the same chat may be proved by a branch or by a second MR.
  for (const hit of [
    ...found.filter((entry) => entry?.mr !== 'other'),
    ...found.filter((entry) => entry?.mr === 'other')
  ]) {
    if (hit && !out.some((prior) => prior.chat.sessionId === hit.chat.sessionId)) {
      out.push(hit)
    }
  }
  return out
}

/** The chats that carry the linked MR's number only under another repository, when no chat fits better. */
export function hqRouterOtherRepoChats(
  text: string,
  chats: readonly HqRouterChat[]
): HqRouterChat[] {
  const hits = hqRouterRefMatches(text, chats, true)
  return hits.every((hit) => hit.mr === 'other') ? hits.map((hit) => hit.chat) : []
}

/** The matches that dispute this chat. The exact link of the one MR named settles whose it is, so the same
 *  number elsewhere is then no rival. */
export function hqRouterRivals(text: string, hits: readonly RefMatch[], id: string): RefMatch[] {
  const settled =
    hqRouterRefs(text).mrs.length === 1 &&
    hits.some((hit) => hit.chat.sessionId === id && hit.mr === 'link')
  return hits.filter((hit) => hit.chat.sessionId !== id && !(settled && hit.mr === 'other'))
}
