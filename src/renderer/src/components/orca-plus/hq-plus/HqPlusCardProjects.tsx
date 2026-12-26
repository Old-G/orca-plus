// The projects of a card: the row to send it to one or several, or, once sent to several, who has it.
import { hqIntakeContent } from '../../../../../shared/hq-intake-content'
import type { HqProjectSelection } from '../../../../../shared/hq-send-to-project'
import { readHqIntake } from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { HqPlusCardParts } from './HqPlusCardParts'
import { HqPlusProjectSend } from './HqPlusProjectSend'
import type { HqPlusResult } from './hq-plus-actions'
import { sendHqPlusCardToProjects } from './hq-plus-card-parts'
import { sendHqPlusCardToProject, type HqPlusProjectPick } from './hq-plus-project-send'
import type { HqPlusCardPartsState } from './use-hq-plus-card-parts'
import type { HqPlusProjectOffers } from './use-hq-plus-project-offers'

export function HqPlusCardProjects({
  item,
  offers,
  parts,
  words,
  busy,
  popup,
  settle
}: {
  item: PulseInboxItem
  offers: HqPlusProjectOffers
  parts: HqPlusCardPartsState
  words?: Pick<HqProjectSelection, 'note'>
  busy?: boolean
  popup?: { portal: HTMLElement | null }
  /** Runs the send as the card's one action; a refusal brings the card back with its reason. */
  settle: (send: () => Promise<HqPlusResult>) => void
}): React.JSX.Element {
  const chosen = (lead?: string): HqProjectSelection => ({
    id: item.id,
    refId: item.refId,
    ...words,
    lead
  })
  const toSeveral = (projects: readonly HqPlusProjectPick[], lead?: string): void =>
    settle(() => sendHqPlusCardToProjects(projects, chosen(lead)))
  const intake = readHqIntake(item.refId)
  return parts.parts ? (
    <HqPlusCardParts
      state={parts}
      busy={busy}
      popup={!!popup}
      onSend={(project, lead) => toSeveral([project], lead)}
    />
  ) : (
    <HqPlusProjectSend
      // Why: marks made on other words must not go with these.
      key={`${item.id}\n${intake ? hqIntakeContent(intake) : ''}`}
      item={item}
      offers={offers}
      busy={busy}
      popup={popup}
      onProject={(project, lead) => settle(() => sendHqPlusCardToProject(project, chosen(lead)))}
      onProjects={toSeveral}
    />
  )
}
