// The suffixes hqUniqueAddress gives when a thread is taken: `-2` … `-999`.
const SUFFIXED = /^(.+)-([2-9]|[1-9]\d{1,2})$/

/** True when `child` is a later chat of `parent`'s task, told by the suffix a taken address gets. */
export function hqSameChainAddress(
  child: string,
  parent: string,
  threadExists: (address: string) => boolean
): boolean {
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
