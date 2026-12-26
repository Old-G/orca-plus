// What stands under a card sent to several projects, on the Mac and on the phone.
import type { HqPlusTranslate } from './hq-plus-card-words'
import { HQ_CARD_PARTS_MAX, type HqCardPart } from './hq-send-to-project'

/** The marks after a press on one project; a press over the most a card may go to changes nothing. */
export function hqMarkedProjects<T extends { slug: string }>(marked: readonly T[], one: T): T[] {
  const rest = marked.filter(({ slug }) => slug !== one.slug)
  return rest.length < marked.length || marked.length >= HQ_CARD_PARTS_MAX ? rest : [...rest, one]
}

export function hqCardPartLine(part: HqCardPart, t: HqPlusTranslate): string {
  const { name } = part
  switch (part.state) {
    case 'sent':
      return t('auto.hqPlus.parts.has', '{{name}}: sent', { name })
    case 'waiting':
      return t('auto.hqPlus.parts.waits', '{{name}}: waiting for its lead to take it', { name })
    case 'stopped':
      return t('auto.hqPlus.parts.not', '{{name}}: not sent. {{why}}', { name, why: part.error })
  }
}

export const hqCardPartsFirstWords = (t: HqPlusTranslate): string =>
  t('auto.hqPlus.parts.firstWords', 'A repeat brings the words of the first press.')

/** The leads took the message as it was; the card stays open with what it says now. */
export function hqCardPartsEdited(
  names: readonly string[] | undefined,
  t: HqPlusTranslate
): string {
  return names?.length
    ? t(
        'auto.hqPlus.parts.edited',
        'Sent to: {{names}}, as it was before the edit. The card has the new words.',
        { names: names.join(', ') }
      )
    : t(
        'auto.hqPlus.parts.editedAll',
        'The project leads have it as it was before the edit. The card has the new words.'
      )
}
