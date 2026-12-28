import { expect, it, vi } from 'vitest'
import { probeClaudeNetworkLink } from './claude-network-link-probe'

const component = (name: string, status: string) => ({ name, status })
const components = (api: string, code = 'operational') =>
  Response.json({
    components: [
      component('claude.ai', 'major_outage'),
      component('Claude API (api.anthropic.com)', api),
      component('Claude Code', code)
    ]
  })

const probe = (edge: () => Response, status: () => Response): Promise<boolean> =>
  probeClaudeNetworkLink(
    vi.fn(async (url: string | URL | Request) =>
      new URL(String(url)).hostname === 'api.anthropic.com' ? edge() : status()
    )
  )
const edge = () => new Response(null, { status: 404 })

it('the API edge answers, but Claude itself is reported down: the chat keeps waiting', async () => {
  expect(await probe(edge, () => components('operational'))).toBe(true)
  for (const status of ['degraded_performance', 'partial_outage', 'major_outage']) {
    expect(await probe(edge, () => components(status))).toBe(false)
    expect(await probe(edge, () => components('operational', status))).toBe(false)
  }
})

it('no proof is no link: the edge fails, or the status cannot be read', async () => {
  const up = () => components('operational')
  expect(await probe(() => new Response(null, { status: 529 }), up)).toBe(false)
  expect(await probe(() => Promise.reject(new Error('offline')) as never, up)).toBe(false)
  expect(await probe(edge, () => new Response('', { status: 503 }))).toBe(false)
  expect(await probe(edge, () => new Response('<html>'))).toBe(false)
  expect(await probe(edge, () => Response.json({ components: [] }))).toBe(false)
})
