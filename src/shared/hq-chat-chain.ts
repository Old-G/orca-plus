// The suffixes hqUniqueAddress gives when a thread is taken: `-2` … `-999`.
const SUFFIXED = /^(.+)-([2-9]|[1-9]\d{1,2})$/

/** True when `child` is a later chat of `parent`'s task: on the same thread, or with the suffix a taken
 *  address gets. */
export function hqSameChainAddress(
  child: string,
  parent: string,
  threadExists: (address: string) => boolean
): boolean {
  if (child === parent) {
    return true
  }
  const next = SUFFIXED.exec(child)
  if (!next) {
    return false
  }
  if (next[1] === parent) {
    return true
  }
  const before = SUFFIXED.exec(parent)
  // Why the base must exist: `w-dev-100` and `w-dev-101` are two tasks, not chats of `w-dev`.
  return before?.[1] === next[1] && Number(next[2]) > Number(before[2]) && threadExists(next[1])
}

/** The threads a chat on `address` can go on with inside one chain: its own, the chat before it, the first. */
export function hqEarlierAddresses(address: string): string[] {
  const next = SUFFIXED.exec(address)
  if (!next) {
    return [address]
  }
  const before = Number(next[2]) - 1
  return [address, ...(before > 1 ? [`${next[1]}-${before}`] : []), next[1]]
}

/** The plan row a worker's address names (`w-t3f-…`), or null. */
const ROW = /\/w-([a-z]{1,4}\d+[a-z0-9]*)(?:-|$)/
/** A thread named as the next chat of a task: «chat 2», «продолжи…», «continue from …». */
const NEXT_CHAT = /[/-](?:chat-(?:[2-9]|[1-9]\d)(?:-|$)|prodolzh|continue-from)/
const SAME_WORDS = 4

function taskWords(address: string): string[] {
  return (
    address
      .slice(address.indexOf('/') + 1)
      .replace(/^w-/, '')
      // Why: a helper shares the ticket too; the words after it tell the task.
      .replace(/^dev-\d{4,}-/, '')
      .split('-')
  )
}

/** True when the later chat `child` goes on with `parent`'s task, by their recorded addresses. Outside one
 *  chain of addresses only for a chat `parent` launched itself: the same plan row, a thread named as the next
 *  chat, or the same first words. Two different plan rows are two tasks; one ticket alone can be a helper's. */
export function hqSameTaskAddress(
  child: string,
  parent: string,
  known: { launchedByIt: boolean; threadExists: (address: string) => boolean }
): boolean {
  if (hqSameChainAddress(child, parent, known.threadExists)) {
    return true
  }
  if (!known.launchedByIt) {
    return false
  }
  const rows = [ROW.exec(child)?.[1], ROW.exec(parent)?.[1]]
  if (rows[0] && rows[1]) {
    return rows[0] === rows[1]
  }
  if (NEXT_CHAT.test(child)) {
    return true
  }
  const before = taskWords(parent)
  const words = taskWords(child)
  return words.length >= SAME_WORDS && words.slice(0, SAME_WORDS).every((w, i) => w === before[i])
}
