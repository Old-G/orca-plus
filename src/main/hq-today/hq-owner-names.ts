import type { PulsePerson } from '../../shared/pulse-types'
import { hqOwnerNameForms } from '../../shared/hq-meeting-summary'
import { getSlackReaderMetadata } from '../slack/slack-reader-token-store'

/** «Names that mean you», the board's ORCA_HQ_OWNER_NAMES, and the owner's Slack and People names. */
export function hqOwnerNames(
  owner: string,
  set: readonly string[] | undefined,
  people: readonly Pick<PulsePerson, 'name' | 'slackUserId' | 'aliases'>[]
): string[] {
  const profile = getSlackReaderMetadata()?.user
  const person = people.find((one) => one.slackUserId === owner)
  return hqOwnerNameForms(
    [
      ...(set ?? []),
      ...(process.env.ORCA_HQ_OWNER_NAMES ?? '').split(','),
      ...(person?.aliases ?? [])
    ],
    [profile?.id === owner ? profile.name : null, person?.name]
  )
}
