// Custom build (hq-dm-default-project, owner 24.11): routing.yaml names people as HQ does; the ledger
// knows a DM by the Slack id of the person in it.
import type { HqDmProjectRule } from '../../shared/hq-routing'
import type { PulsePerson } from '../../shared/pulse-types'

export type HqResolvedDmRule = { slackUserId: string; project: string }

type DmRulePerson = Pick<PulsePerson, 'name' | 'slackUserId' | 'aliases'>

// Why: same as slack-client's MEMBER_ID_PATTERN, so a short upper-case name or alias is not an id.
const SLACK_USER_ID = /^[UW][A-Z0-9]{6,}$/

/**
 * The Slack id a rule's name stands for: a known Slack id, then an exact name, then an alias only one
 * person has, then the name itself when it is shaped like a Slack id. Why: another person's alias
 * must not take a rule meant for someone named exactly or by a known id.
 */
function slackIdFor(named: string, people: readonly DmRulePerson[]): string | null {
  if (people.some((candidate) => candidate.slackUserId === named)) {
    return named
  }
  const wanted = named.toLocaleLowerCase()
  const byName = people.find((candidate) => candidate.name.toLocaleLowerCase() === wanted)
  const byAlias = byName
    ? []
    : people.filter((candidate) =>
        (candidate.aliases ?? []).some((alias) => alias.trim().toLocaleLowerCase() === wanted)
      )
  const person = byName ?? (byAlias.length === 1 ? byAlias[0] : undefined)
  // Why: a Slack id names the DM by itself, known to people or not.
  return person?.slackUserId ?? (SLACK_USER_ID.test(named) ? named : null)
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
