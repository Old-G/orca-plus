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

/** How surely a chat's MR is the linked one: its repository's link, a bare number in a project of that
 *  name, or a bare number alone. */
export type HqRouterMrProof = 'link' | 'project' | 'number'

type RefMatch = {
  chat: HqRouterChat
  ref: string
  via?: 'task' | 'address'
  /** Only for an MR the message links; a bare number names no repository. */
  mr?: HqRouterMrProof
}

const MR_LINK = /(https?:\/\/[^\s<>|"'()]+?)\/(?:-\/)?(?:merge_requests|pull)\/(\d+)/gi

type MrRepo = { host: string; path: string }

/** The repositories in whose links the text has this MR number, however the link spells them. */
function mrRepos(text: string, number: string): MrRepo[] {
  return [...text.matchAll(MR_LINK)].flatMap((m) => {
    if (m[2] !== number || !URL.canParse(m[1])) {
      return []
    }
    const { hostname, pathname } = new URL(m[1])
    const path = pathname
      .toLowerCase()
      .replace(/\/{2,}/g, '/')
      .replace(/(?:\.git)?\/?$/, '')
    return [{ host: hostname.replace(/^www\./, ''), path }]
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
  if (own.length) {
    const same = own.filter((repo) => linked.some(({ path }) => path === repo.path))
    const proved = same.some((repo) => linked.some(({ host }) => host === repo.host))
    // Why kept on another host: one server may have two names, and a dropped chat no longer holds a send.
    return same.length ? { chat, ref, mr: proved ? 'link' : 'number' } : null
  }
  const named = linked.some((repo) => slug(repo.path.split('/').at(-1)) === slug(chat.project))
  return { chat, ref, mr: named ? 'project' : 'number' }
}

const MR_RANK: Record<HqRouterMrProof, number> = { link: 0, project: 1, number: 2 }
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
      return chats.flatMap((chat) => matchMr(chat, ref, needle, linked) ?? []).sort(hqRouterMrOrder)
    }),
    ...refs.branches.flatMap((ref) => byWords(ref, new RegExp(escape(ref), 'i')))
  ]
  const out: RefMatch[] = []
  for (const hit of found) {
    if (hit && !out.some((prior) => prior.chat.sessionId === hit.chat.sessionId)) {
      out.push(hit)
    }
  }
  return out
}
