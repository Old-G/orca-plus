// Custom build (hq-send-to-project): a card sent to several projects — who has it, who does not and why.
// Nothing of React Native here: it stands inside the shared card, which is drawn as a page.
import {
  hqCardPartLine,
  hqCardPartsEdited,
  hqCardPartsFirstWords
} from '../../../src/shared/hq-card-parts-view'
import type { HqPlusTranslate } from '../../../src/shared/hq-plus-card-words'
import { HqPlusCardButtons } from '../../../src/shared/hq-plus-views/HqPlusCardShell'
import type { HqPlusCardButton } from '../../../src/shared/hq-plus-views/HqPlusCardShell'
import { HQP_UNCONFIRMED } from './hqp-card-settling'
import type { HqpCardParts } from './use-hqp-card-parts'

export function MobileHqPlusCardParts({
  state: { parts, said, busy: sending, sendAgain, leaveOut },
  t,
  busy
}: {
  state: HqpCardParts
  t: HqPlusTranslate
  /** Another button of the card is on its way. */
  busy: boolean
}) {
  const disabled = busy || sending
  const buttonsOf = (part: NonNullable<typeof parts>[number]): HqPlusCardButton[] => {
    if (part.state !== 'stopped') {
      return []
    }
    const { slug, leads } = part
    const again: HqPlusCardButton[] = leads?.length
      ? leads.map(({ sessionId, name }) => ({
          id: `part-${slug}-${sessionId}`,
          label: `→ ${name}`,
          disabled,
          onClick: () => sendAgain(slug, sessionId)
        }))
      : [
          {
            id: `part-${slug}-again`,
            label: t('auto.hqPlus.parts.again', 'Send again'),
            main: true,
            disabled,
            onClick: () => sendAgain(slug)
          }
        ]
    return [
      ...again,
      {
        id: `part-${slug}-leave`,
        label: t('auto.hqPlus.parts.leave', 'Leave out'),
        ghost: true,
        disabled,
        onClick: () => leaveOut(slug)
      }
    ]
  }
  return (
    <>
      {parts?.map((part) => (
        <div key={part.slug}>
          <p className="hqp-note">{hqCardPartLine(part, t)}</p>
          <HqPlusCardButtons buttons={buttonsOf(part)} />
        </div>
      ))}
      {parts?.some(({ state }) => state === 'stopped') ? (
        <p className="hqp-note">{hqCardPartsFirstWords(t)}</p>
      ) : null}
      {said?.kind === 'edited' ? (
        <p className="hqp-note">{hqCardPartsEdited(said.names, t)}</p>
      ) : said ? (
        <p className="hqp-error">
          {said.kind === 'error'
            ? said.text
            : said.kind === 'unsent'
              ? t('auto.hqPlus.parts.unsent', 'It did not go to any project. Send it again.')
              : HQP_UNCONFIRMED}
        </p>
      ) : null}
    </>
  )
}
