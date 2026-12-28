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

type RefMatch = { chat: HqRouterChat; ref: string; via?: 'task' | 'address' }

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
  const needles = [
    ...refs.tasks.map((ref) => ({ ref, re: new RegExp(`\\b${escape(ref)}\\b`, 'i') })),
    ...refs.mrs.map((ref) => ({
      ref: `MR !${ref}`,
      re: new RegExp(`(?:!|merge_requests/|pull/|MR\\s*#?|PR\\s*#?)${ref}\\b`, 'i')
    })),
    ...refs.branches.map((ref) => ({ ref, re: new RegExp(escape(ref), 'i') }))
  ]
  const out: RefMatch[] = []
  for (const { ref, re } of needles) {
    const incomingTask = incoming && refs.tasks.includes(ref)
    for (const chat of chats) {
      const hit = matchRef(chat, ref, re, incomingTask)
      if (hit && !out.some((prior) => prior.chat.sessionId === chat.sessionId)) {
        out.push(hit)
      }
    }
  }
  return out
}
