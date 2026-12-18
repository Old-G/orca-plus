// Custom build (hq-plus-chat-tree, owner 04.11): the left column's «By work» view — each open chat under
// the chat that started it or handed it work, in any project, from recorded links only. A handoff is the
// same chat going on: the new chat takes the old one's place, and children of either hang under it.
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { compareHqChatPlacement, type HqChatItem } from '../hq/hq-chat-list'
import { hqChatSessionId } from '../hq/hq-chat-cleanup'

/** The chats that started others, each with the chats under it; lone chats are left out. */
export type HqPlusTreeRow = {
  item: HqChatItem
  /** 0 for a chat nobody open started. */
  depth: number
  /** Custom build (hq-plus-work-view): the open chats right under this one (0 for an older chat of a line). */
  children: number
  /** Custom build (hq-plus-work-view): an older open chat of the same line, after a handoff. */
  earlier: boolean
  /**
   * Custom build (hq-plus-work-view): for a top row, the first chat of the work it hangs from when that
   * chat is closed — the lead whose workers outlived it; null when nobody started it.
   */
  startedBy: string | null
}

const MAX_HOPS = 64

type Node = {
  head: HqChatItem
  /** Older open chats of the same line, still open after a handoff. */
  earlier: HqChatItem[]
  children: Node[]
}

function sessionOf(item: HqChatItem): string | null {
  return item.kind === 'chat' ? item.tab.entityId || hqChatSessionId(item.tab.id) : null
}

/** Custom build (hq-stable-chat-order, owner 25.11): a line keeps its place by its newest chat's; what
 *  the chats do never reorders the tree. */
function sortNodes(nodes: Node[]): Node[] {
  return nodes
    .sort((a, b) => compareHqChatPlacement(a.head, b.head))
    .map((node) => {
      node.children = sortNodes(node.children)
      return node
    })
}

/** The handoff line a chat belongs to, named by its first chat: walks `continues` back. */
export function hqPlusLineOf(links: HqChatLinksResult | null): (sessionId: string) => string {
  const previous = new Map(
    (links?.continues ?? []).map((step) => [step.sessionId, step.fromSessionId])
  )
  return (sessionId) => {
    let current = sessionId
    const seen = new Set([current])
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      const from = previous.get(current)
      if (!from || seen.has(from)) {
        break
      }
      seen.add(from)
      current = from
    }
    return current
  }
}

/** Each line's parent chat: the earliest link from any chat of the line to a chat of another line. */
export function hqPlusParentOfLine(
  links: HqChatLinksResult | null,
  lineOf: (sessionId: string) => string
): { parentOfLine: Map<string, string>; launchedLines: Set<string> } {
  const parentOfLine = new Map<string, string>()
  const launchedLines = new Set<string>()
  // Why: the earliest fact wins, as it does when a link is written.
  for (const link of [...(links?.links ?? [])].sort((a, b) => a.at - b.at)) {
    const line = lineOf(link.sessionId)
    // Why: a chat writing to its own continuation is one line, not a parent.
    if (!parentOfLine.has(line) && lineOf(link.parentSessionId) !== line) {
      parentOfLine.set(line, link.parentSessionId)
      if (link.via === 'launch') {
        launchedLines.add(line)
      }
    }
  }
  return { parentOfLine, launchedLines }
}

export function hqPlusChatTree(
  items: readonly HqChatItem[],
  links: HqChatLinksResult | null,
  /** Custom build (hq-lead-always-shown): a lead heads its own tree before it starts any chat. */
  isLead: (item: HqChatItem) => boolean = () => false,
  /** Board gives independent project leads a team even when another open lead launched them. */
  isProjectLead?: (item: HqChatItem) => boolean
): HqPlusTreeRow[] {
  const previous = new Map(
    (links?.continues ?? []).map((step) => [step.sessionId, step.fromSessionId])
  )
  const lineOf = hqPlusLineOf(links)
  const hopsOf = (sessionId: string): number => {
    let hops = 0
    for (let at = previous.get(sessionId); at && hops < MAX_HOPS; at = previous.get(at)) {
      hops += 1
    }
    return hops
  }
  const { parentOfLine, launchedLines } = hqPlusParentOfLine(links, lineOf)

  const nodeOfLine = new Map<string, Node>()
  const loose: Node[] = []
  for (const item of [...items].sort(compareHqChatPlacement)) {
    const sessionId = sessionOf(item)
    if (!sessionId) {
      loose.push({ head: item, earlier: [], children: [] })
      continue
    }
    const line = lineOf(sessionId)
    const known = nodeOfLine.get(line)
    if (known) {
      // Why (Codex 02.12): the line's newest chat in the chain heads it, wherever the placement puts an
      // older one the owner reopened; the Work view's workerless cards pick the same way.
      const knownId = sessionOf(known.head)
      if (knownId && hopsOf(sessionId) > hopsOf(knownId)) {
        known.earlier.unshift(known.head)
        known.head = item
      } else {
        known.earlier.push(item)
      }
      continue
    }
    const node: Node = { head: item, earlier: [], children: [] }
    nodeOfLine.set(line, node)
  }

  // Why: a closed parent passes its children up to the nearest open chat above it.
  const parentNodeOf = (line: string): Node | null => {
    let current = line
    const seen = new Set([line])
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      const parent = parentOfLine.get(current)
      if (!parent) {
        return null
      }
      const up = lineOf(parent)
      if (seen.has(up)) {
        return null
      }
      seen.add(up)
      const open = nodeOfLine.get(up)
      if (open) {
        return open
      }
      current = up
    }
    return null
  }
  const parentOf = new Map<Node, Node>()
  const orphans = new Set<Node>()
  for (const [line, node] of nodeOfLine) {
    if (launchedLines.has(line)) {
      orphans.add(node)
    }
    // A relay to an existing lead doesn't turn it into the sender's worker.
    const independent =
      isProjectLead?.(node.head) || (!launchedLines.has(line) && isLead(node.head))
    const parent = independent ? null : parentNodeOf(line)
    if (parent && parent !== node) {
      parentOf.set(node, parent)
    }
  }
  // Why: links are facts but may still loop through closed chats; a loop's node stands alone.
  for (const node of nodeOfLine.values()) {
    const seen = new Set<Node>([node])
    let current = parentOf.get(node)
    while (current) {
      if (seen.has(current)) {
        parentOf.delete(node)
        break
      }
      seen.add(current)
      current = parentOf.get(current)
    }
  }

  const roots: Node[] = [...loose]
  for (const node of nodeOfLine.values()) {
    const parent = parentOf.get(node)
    if (parent) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }
  // Why: the work's first chat, up the recorded links through closed chats — the lead a block is named by.
  const lineOfNode = new Map([...nodeOfLine].map(([line, node]) => [node, line]))
  const leadOf = (node: Node): string | null => {
    let current = lineOfNode.get(node)
    let lead: string | null = null
    const seen = new Set<string>()
    for (let hop = 0; current && hop < MAX_HOPS; hop += 1) {
      const parent = parentOfLine.get(current)
      if (!parent) {
        break
      }
      const up = lineOf(parent)
      // Why: a top row's links reach an open chat only through a loop the tree broke; that row heads
      // the loop itself, so it names no closed lead (codex review 08.11).
      if (nodeOfLine.has(up)) {
        return null
      }
      if (seen.has(up)) {
        break
      }
      seen.add(up)
      lead = up
      current = up
    }
    return lead
  }
  const rows: HqPlusTreeRow[] = []
  const walk = (node: Node, depth: number): void => {
    rows.push({
      item: node.head,
      depth,
      children: node.children.length,
      earlier: false,
      startedBy: depth === 0 && !isLead(node.head) ? leadOf(node) : null
    })
    for (const item of node.earlier) {
      rows.push({ item, depth, children: 0, earlier: true, startedBy: null })
    }
    for (const child of node.children) {
      walk(child, depth + 1)
    }
  }
  // Custom build (hq-plus-chat-tree, owner 05.11): only work that branched — a chat with chats under it;
  // a chat on its own stays under its project below, or the list reads as one heap. A chat another chat
  // started stays here when that chat is closed, on its own: it moving down to its project read as
  // closed with its parent (owner 05.11). One a closed chat only wrote to goes back to its project.
  for (const root of sortNodes(roots)) {
    if (root.children.length > 0 || orphans.has(root) || isLead(root.head)) {
      walk(root, 0)
    }
  }
  return rows
}
