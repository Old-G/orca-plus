// Custom build (hq-router mode): a reviewer's comment on the owner's MR goes to the chat of its branch by
// itself in Auto; else it is a card that suggests that chat and waits for the owner's press.
import { isHqGitLabHubStep } from './hq-gitlab-hub-step'
import { hqIntakeBellItem, hqIntakeKey } from '../../shared/hq-slack-intake'
import { holdIntake } from './hq-incoming-hold'
import {
  hqExternalIntake,
  type HqExternalCardDeps,
  type HqExternalSource
} from './hq-external-card'
import { hqMechanicalRoute } from './hq-mechanical-route'
import { forwardHqMrNote, type HqMrNoteForward, type HqMrNoteForwardDeps } from './hq-reply-forward'
import { hqRouterHandFields, hqRouterMayForward } from './hq-router-mode'

export type HqMrNoteByHandDeps = {
  cards: () => HqExternalCardDeps | null
  /** The username whose MRs these are, for the hub's own journal steps. */
  owner: () => string | null
  /** What became of a comment that was not sent. */
  log: (outcome: string) => void
}

/** `sent`: the chat took it. `card`: it waits on a card, or needs none. `failed`: tried again later. */
export async function forwardOrKeepHqMrNote(
  forward: HqMrNoteForwardDeps,
  deps: HqMrNoteByHandDeps,
  chat: string,
  note: HqMrNoteForward,
  source: HqExternalSource
): Promise<'sent' | 'card' | 'failed'> {
  const may = (): boolean => hqRouterMayForward(source.at)
  if (may()) {
    try {
      if (await forwardHqMrNote(forward, chat, note, may)) {
        return 'sent'
      }
    } catch (error) {
      if (may()) {
        throw error
      }
    }
    if (may()) {
      return 'failed'
    }
  }
  if (holdIntake({ channel: 'gitlab', ts: `note:${note.noteId}` })) {
    return 'failed'
  }
  const owner = deps.owner()
  // Why: such a card would be closed on the next read; a step asks the owner nothing.
  if (owner && isHqGitLabHubStep(source.text, owner)) {
    deps.log('skip: a hub journal step, nothing asked of the owner')
    return 'card'
  }
  const cards = deps.cards()
  const intake = hqExternalIntake(source)
  if (!cards || !intake) {
    deps.log('not sent: the router mode holds it and no card could be made')
    return 'failed'
  }
  const key = hqIntakeKey(intake)
  // Why no «is it work» check: in Auto the chat gets every comment, so the owner sees every one here.
  if (!cards.cards(true).some((item) => item.dedupeKey === key)) {
    const title = cards.chatTitle(chat)
    cards.add(
      hqIntakeBellItem({
        ...intake,
        route: hqMechanicalRoute(
          { chat, title, project: note.project },
          'it works on this merge request’s branch'
        ),
        ...hqRouterHandFields(source.at, cards.now())
      })
    )
    deps.log('card: the router mode holds it for the owner')
  }
  return 'card'
}
