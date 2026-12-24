// Custom build (hq-plus-draft-status, owner 01.12): the Work view's «draft» chip over a chat's state.
import { translate } from '@/i18n/i18n'
import type { HqPlusRowChip } from '../../../../../shared/hq-plus-views/HqPlusBoardRow'
import type { HqPlusChatChip } from './use-hq-plus-chat-chip'

/**
 * Words the owner typed into a chat and left unsent say «draft» over any other state — the owner's
 * note «I left text here for later». Blank input is no draft; once the words are sent or erased the
 * chat's real state shows again. The real state rides along as `was`.
 */
export function hqPlusDraftChip(
  real: HqPlusChatChip | null,
  draft: string | null | undefined
): HqPlusChatChip | null {
  if (!draft?.trim()) {
    return real
  }
  return {
    label: translate('auto.hqPlus.side.draft', 'draft'),
    tone: 'draft',
    was: real?.label ?? translate('auto.hqPlus.side.nothing', 'Idle')
  }
}

/** The same over a closed chat, by its session's unsent words. */
export function hqPlusClosedDraftChip(draft: string | null | undefined): HqPlusChatChip | null {
  return draft?.trim()
    ? hqPlusDraftChip(
        { label: translate('auto.hqPlus.work.closedChat', 'closed'), tone: '' },
        draft
      )
    : null
}

/** «draft · was working», with the start of the unsent words under it; none for another state. */
export function hqPlusDraftTitle(
  chip: HqPlusChatChip,
  draft: string | null | undefined
): string | undefined {
  if (chip.tone !== 'draft') {
    return undefined
  }
  const words = draft?.trim().replace(/\s+/g, ' ').slice(0, 200)
  return [`${chip.label} · was ${chip.was ?? ''}`.trim(), words].filter(Boolean).join('\n')
}

/** The chip as a row draws it. */
export function hqPlusRowChip(
  chip: HqPlusChatChip | null,
  draft: string | null | undefined
): HqPlusRowChip | null {
  return chip && { label: chip.label, tone: chip.tone, title: hqPlusDraftTitle(chip, draft) }
}
