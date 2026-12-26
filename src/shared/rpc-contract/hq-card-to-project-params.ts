// Custom build (hq-send-to-project): the owner's press on a project, from the phone.
import { z } from 'zod'
import { HQ_CARD_PARTS_MAX, HQ_PROJECT_LEAD_STATES_MAX } from '../hq-send-to-project'

const slug = z.string().trim().min(1).max(200)
/** The card as the phone drew it: its feed row's `id` and `refId`, untouched. */
const card = {
  id: z.string().min(1).max(200),
  refId: z.string().min(1).max(400_000)
}

export const HqSendCardToProjectParams = z.object({
  slug,
  ...card,
  note: z.string().max(10_000).optional(),
  /** The words the owner edited; they go instead of the message and its thread. */
  text: z.string().max(100_000).optional(),
  /** Ask only what the earlier press came to: nothing is sent. */
  check: z.literal(true).optional()
})

export const HqProjectLeadStatesParams = z.object({
  slugs: z.array(slug).min(1).max(HQ_PROJECT_LEAD_STATES_MAX),
  ...card
})

/** One project alone is a repeat: a card already sent to several goes only to those named here. */
export const HqSendCardToProjectsParams = z.object({
  slugs: z.array(slug).min(1).max(HQ_CARD_PARTS_MAX),
  ...card,
  note: z.string().max(10_000).optional(),
  text: z.string().max(100_000).optional(),
  /** The chat picked among a project's several open leads. */
  lead: z.string().min(1).max(200).optional()
})

export const HqCardPartsParams = z.object(card)

export const HqLeaveCardPartParams = z.object({ slug, ...card })
