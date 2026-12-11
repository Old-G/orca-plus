import { describe, expect, it } from 'vitest'
import { resolveHqDmProjectRules } from './hq-dm-project-rules'

describe('resolveHqDmProjectRules', () => {
  it('finds people by name or Slack id, first rule first, and names the ones it cannot place', () => {
    const people = [
      { name: 'Ann Lee', slackUserId: 'U_ANN' },
      { name: 'Bob', slackUserId: 'U_BOB' },
      { name: 'Cid', slackUserId: null }
    ]
    expect(
      resolveHqDmProjectRules(
        [
          { people: ['ann lee', 'U_BOB', 'Cid', 'Dee', 'U0NEWONE'], project: 'HQ' },
          { people: ['Bob'], project: 'hub' }
        ],
        people
      )
    ).toEqual({
      rules: [
        { slackUserId: 'U_ANN', project: 'HQ' },
        { slackUserId: 'U_BOB', project: 'HQ' },
        { slackUserId: 'U0NEWONE', project: 'HQ' }
      ],
      unknown: ['Cid', 'Dee']
    })
  })

  it('finds a person by an HQ alias too', () => {
    const people = [{ name: 'Ann Lee', slackUserId: 'U_ANN', aliases: ['Annie L'] }]
    expect(resolveHqDmProjectRules([{ people: ['annie l'], project: 'HQ' }], people)).toEqual({
      rules: [{ slackUserId: 'U_ANN', project: 'HQ' }],
      unknown: []
    })
  })

  it("puts a Slack id and an exact name before an earlier person's alias", () => {
    const people = [
      { name: 'Zed', slackUserId: 'U_ZED', aliases: ['Ann Lee', 'u_bob'] },
      { name: 'Ann Lee', slackUserId: 'U_ANN' },
      { name: 'Bob', slackUserId: 'U_BOB' }
    ]
    expect(
      resolveHqDmProjectRules([{ people: ['ann lee', 'U_BOB', 'U0NEWONE'], project: 'HQ' }], people)
    ).toEqual({
      rules: [
        { slackUserId: 'U_ANN', project: 'HQ' },
        { slackUserId: 'U_BOB', project: 'HQ' },
        { slackUserId: 'U0NEWONE', project: 'HQ' }
      ],
      unknown: []
    })
  })

  it('places nobody by an alias two people share', () => {
    const people = [
      { name: 'Ann Lee', slackUserId: 'U_ANN', aliases: ['A.'] },
      { name: 'Al Roe', slackUserId: 'U_AL', aliases: ['a.'] }
    ]
    expect(resolveHqDmProjectRules([{ people: ['A.'], project: 'HQ' }], people)).toEqual({
      rules: [],
      unknown: ['A.']
    })
  })

  it('reads an upper-case name or alias as the person, and keeps a raw Slack id', () => {
    const people = [
      { name: 'Will', slackUserId: 'U_WILL', aliases: ['WJ', 'William'] },
      { name: 'U0RAWID1', slackUserId: null }
    ]
    expect(
      resolveHqDmProjectRules(
        [{ people: ['WILL', 'WJ', 'WILLIAM', 'U0RAWID1'], project: 'HQ' }],
        people
      )
    ).toEqual({
      rules: [
        { slackUserId: 'U_WILL', project: 'HQ' },
        { slackUserId: 'U0RAWID1', project: 'HQ' }
      ],
      unknown: []
    })
  })
})
