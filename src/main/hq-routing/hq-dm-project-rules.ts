// Custom build (hq-dm-default-project, owner 24.11): routing.yaml names people as HQ does; the ledger
// knows a DM by the Slack id of the person in it.
import type { HqDmProjectRule } from '../../shared/hq-routing'
import type { PulsePerson } from '../../shared/pulse-types'

export type HqResolvedDmRule = { slackUserId: string; project: string }

type DmRulePerson = Pick<PulsePerson, 'name' | 'slackUserId' | 'aliases'>

// Why: same as slack-client's MEMBER_ID_PATTERN, so a short upper-case name or alias is not an id.
const SLACK_USER_ID = /^[UW][A-Z0-9]{6,}$/

/**
 * The Slack id a rule's name stands for. Why: an alias is only a fallback — a Slack id or an exact
 * name wins over another person's alias, and an alias two people share names nobody.
 */
function slackIdFor(named: string, people: readonly DmRulePerson[]): string | null {
  const byId = people.find((candidate) => candidate.slackUserId === named)
  if (byId) {
    return named
  }
  const wanted = named.toLocaleLowerCase()
  const byName = people.find((candidate) => candidate.name.toLocaleLowerCase() === wanted)
  if (byName) {
    return byName.slackUserId ?? null
  }
  // Why: a Slack id names the DM by itself, known to people or not.
  if (SLACK_USER_ID.test(named)) {
    return named
  }
  const byAlias = people.filter((candidate) =>
    (candidate.aliases ?? []).some((alias) => alias.trim().toLocaleLowerCase() === wanted)
  )
  return byAlias.length === 1 ? (byAlias[0].slackUserId ?? null) : null
}

/** Each named person's Slack id with the rule's project; the first rule naming a person wins. */
export function resolveHqDmProjectRules(
  rules: readonly HqDmProjectRule[],
  people: readonly DmRulePerson[]
): { rules: HqResolvedDmRule[]; unknown: string[] } {
  const resolved = new Map<string, string>()
  const unknown: string[] = []
  for (const rule of rules) {
    for (const named of rule.people) {
      const slackUserId = slackIdFor(named, people)
      if (!slackUserId) {
        unknown.push(named)
      } else if (!resolved.has(slackUserId)) {
        resolved.set(slackUserId, rule.project)
      }
    }
  }
  return {
    rules: [...resolved].map(([slackUserId, project]) => ({ slackUserId, project })),
    unknown
  }
}
