// Custom build (outgoing-venue): a message the owner moved to ClickUp or Slack was already approved
// there, so the one call that carries it — the text Orca+ wrote, to the person and task he chose, with
// nothing beside it — goes without a second card, once, from the same chat, for a few minutes.
import { parseMcpToolName } from '../../../shared/outgoing-approval/outgoing-mcp-rules'
import type { PulseDraft } from '../../../shared/pulse-types'

// Why: the agent sends the moved text in its next step; a stale pass must not approve a later call.
const MOVE_WINDOW_MS = 10 * 60_000

type MovedApproval = {
  agentSessionId: string
  to: 'clickup' | 'slack'
  /** The final text, mention or task link included. */
  text: string
  /** The ids the chosen place goes by: the task's own, or the person's Slack id. */
  places: readonly string[]
  until: number
}

// Why a closed list: a field not here (notify_all, assignee, a thread) reaches people he did not choose.
const CALLS = {
  clickup: { tool: 'clickup_create_comment', place: 'entity_id', text: 'comment_text' },
  slack: { tool: 'slack_send_message', place: 'channel_id', text: 'message' }
} as const

const sameText = (one: string): string => one.replace(/\r\n/g, '\n').trim()

function carriesOut(entry: MovedApproval, draft: PulseDraft): boolean {
  const { tool, place, text } = CALLS[entry.to]
  const name = draft.call && parseMcpToolName(draft.call.toolName)
  if (!draft.call || name?.tool !== tool || !name.server.toLowerCase().includes(entry.to)) {
    return false
  }
  const { [place]: where, [text]: said, ...rest } = draft.call.toolInput
  return (
    typeof where === 'string' &&
    entry.places.includes(where) &&
    typeof said === 'string' &&
    sameText(said) === sameText(entry.text) &&
    Object.entries(rest).every(
      ([key, value]) => entry.to === 'clickup' && key === 'entity_type' && value === 'task'
    )
  )
}

export class MovedApprovals {
  private readonly moved: MovedApproval[] = []

  constructor(private readonly now: () => number = Date.now) {}

  add(entry: Omit<MovedApproval, 'until'>): void {
    this.moved.push({ ...entry, until: this.now() + MOVE_WINDOW_MS })
  }

  /** True when this held call fulfils such an approval, used up; false for a new message. */
  take(draft: PulseDraft): boolean {
    const now = this.now()
    for (let index = this.moved.length - 1; index >= 0; index -= 1) {
      if (this.moved[index].until < now) {
        this.moved.splice(index, 1)
      }
    }
    const index = this.moved.findIndex(
      (entry) => entry.agentSessionId === draft.call?.agentSessionId && carriesOut(entry, draft)
    )
    if (index === -1) {
      return false
    }
    this.moved.splice(index, 1)
    return true
  }
}
