import { describe, expect, it } from 'vitest'
import { withBundledModels } from './agent-cli-model-requirements'

describe('withBundledModels', () => {
  it('keeps the models only this build ships when the published list lacks them', () => {
    const published = {
      models: [{ agent: 'claude', id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }]
    }
    const ids = withBundledModels(published).models.map((model) => model.id)
    expect(ids).toContain('claude-opus-5-6')
    expect(ids).toContain('claude-sonnet-5-6')
    expect(ids.filter((id) => id === 'claude-opus-5-5')).toHaveLength(1)
  })

  it('falls back to the bundled list', () => {
    expect(withBundledModels(null).models.length).toBeGreaterThan(0)
  })
})
