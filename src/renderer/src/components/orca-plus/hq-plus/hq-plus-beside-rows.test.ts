// Custom build (P8): no goal may be lost or drawn twice when Progress is split into the tree's rows.
import { describe, expect, it } from 'vitest'
import { hqPlusBesideRows } from './hq-plus-beside-rows'
import { hqPlusBoardProjects, type BoardProject } from './hq-plus-board-projects'

const card = (repoId: string, partIds?: string[]): BoardProject => ({
  repoId,
  slug: repoId,
  name: repoId,
  runs: [],
  partIds
})
const goals = ['beta', 'part', 'gone', 'quiet', 'acme'].map((repoId) => ({
  repoId,
  name: repoId.toUpperCase()
}))
const acme = card('acme', ['part'])
const beta = card('beta')
const empty = card('empty')
const quiet = card('quiet')
const all = [acme, empty, beta, quiet]

describe('goals beside the tree', () => {
  it('gives every project with goals one row: its card, its parent’s card, or its own', () => {
    const { ofCard, alone } = hqPlusBesideRows(goals, [acme, empty, beta], all, '')
    expect([...ofCard]).toEqual([
      ['acme', ['acme', 'part']],
      ['empty', []],
      ['beta', ['beta']]
    ])
    expect(alone).toEqual(['quiet', 'gone'])
  })

  it('keeps every goal when no chat is open at all', () => {
    expect(hqPlusBesideRows(goals, [], [], '').alone.toSorted()).toEqual(
      goals.map(({ repoId }) => repoId).toSorted()
    )
  })

  it('a search leaves only the goals it names', () => {
    const { ofCard, alone } = hqPlusBesideRows(goals, [beta], all, 'qui')
    expect([...ofCard.keys()]).toEqual(['beta'])
    expect(alone).toEqual(['quiet'])
  })

  it('a part repo folded into its parent’s card is known by its id', () => {
    const projects = hqPlusBoardProjects({
      repos: [
        { id: 'r1', displayName: 'Acme' },
        { id: 'r2', displayName: 'Acme api' }
      ],
      slugs: new Map([
        ['r1', 'acme'],
        ['r2', 'acme-api']
      ]),
      parts: { 'acme-api': 'acme' },
      plans: new Map(),
      sessions: new Map(),
      runs: [],
      room: null,
      roomOfRepo: new Map()
    })
    expect(projects.map(({ repoId, partIds }) => [repoId, partIds])).toEqual([['r1', ['r2']]])
  })
})
