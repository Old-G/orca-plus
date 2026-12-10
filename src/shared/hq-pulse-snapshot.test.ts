import { describe, expect, it } from 'vitest'
import { findPersonByName, matchPersonByName, readHqPulse } from './hq-pulse-snapshot'

// Made-up people, not real data.
const zed = { id: 'p-zed', name: 'Zed Park', aliases: ['Zed Parker', 'Z. Park'] }
const ann = { id: 'p-ann', name: 'Ann Lee' }
const anna = { id: 'p-anna', name: 'Anna Ray', aliases: ['Ann Lee'] }

describe('matchPersonByName', () => {
  it('finds by id, name, alias, then a single partial name', () => {
    const people = [zed, ann]
    expect(matchPersonByName(people, 'p-zed')).toBe(zed)
    expect(matchPersonByName(people, 'ann lee')).toBe(ann)
    expect(matchPersonByName(people, 'Zed Parker')).toBe(zed)
    expect(matchPersonByName(people, 'zed')).toBe(zed)
    expect(matchPersonByName(people, 'Nobody')).toBeNull()
  })

  it('ignores case and surrounding spaces in an alias', () => {
    expect(matchPersonByName([zed], '  z. PARK  ')).toBe(zed)
  })

  it('says ambiguous when two people share an alias', () => {
    const other = { id: 'p-other', name: 'Other', aliases: ['zed parker'] }
    expect(matchPersonByName([zed, other], 'Zed Parker')).toBe('ambiguous')
  })

  it('lets a name beat another person’s alias', () => {
    expect(matchPersonByName([anna, ann], 'Ann Lee')).toBe(ann)
  })

  it('works as before without aliases', () => {
    expect(matchPersonByName([ann], 'Ann Lee')).toBe(ann)
    expect(matchPersonByName([ann, { id: 'p-b', name: 'Ann Bee' }], 'ann')).toBe('ambiguous')
  })
})

describe('findPersonByName', () => {
  it('knows a person by name or alias, never by part of a name', () => {
    expect(findPersonByName([zed], 'Z. Park')).toBe(zed)
    expect(findPersonByName([zed], 'Zed')).toBeNull()
  })
})

describe('readHqPulse', () => {
  it('keeps the aliases of a person in the snapshot', () => {
    const read = readHqPulse({
      people: [{ id: 'p', name: 'Zed Park', aliases: ['Zed Parker', 4] }],
      waitings: [],
      decisions: []
    })
    expect(read?.people).toEqual([{ id: 'p', name: 'Zed Park', aliases: ['Zed Parker'] }])
  })
})
