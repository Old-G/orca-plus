import { describe, expect, it } from 'vitest'
import { hqGlabMissCounter, hqGlabRetry, hqGlabTransient } from './hq-glab-transient'
import { withHqRouterReaderError } from './hq-router-reader-log'

// glab's own boxed error, as the router log caught it (T18).
const BOXED = `ERROR  \n          \n  Get "https://gitlab.com/api/v4/groups/acme-                                                                           \n  group/merge_requests?state=opened&scope=all&author_username=al                                         \n  ice&per_page=100&page=1": dial tcp: lookup gitlab.com: i/o timeout.`

const execError = (stderr: string): Error => Object.assign(new Error(stderr), { stderr })

describe('glab transient failures (T18)', () => {
  it('tells network blips and rate limits from a refused request', () => {
    for (const text of [
      BOXED,
      'Post "https://gitlab.com/oauth/token": dial tcp: lookup gitlab.com: no such host.',
      'Get "https://gitlab.com/api/v4/user": write tcp 10.0.0.1:1->10.0.0.2:443: write: broken pipe.',
      'Get "https://gitlab.com/api/v4/user": net/http: TLS handshake timeout.',
      'read tcp 10.0.0.1:1->10.0.0.2:443: read: connection reset by peer.',
      'glab: rate limited by burst_traffic_per_user_free_plan, retry after 46s'
    ]) {
      expect(hqGlabTransient(execError(text))).toBe(true)
    }
    expect(hqGlabTransient(execError('glab: 403 Forbidden (HTTP 403)'))).toBe(false)
    expect(hqGlabTransient(execError('glab: 404 Group Not Found (HTTP 404)'))).toBe(false)
  })

  it('retries a blip, honours retry-after, and never retries a refusal', async () => {
    const waits: number[] = []
    const sleep = async (ms: number): Promise<void> => void waits.push(ms)
    let calls = 0
    const value = await hqGlabRetry(
      async () => {
        calls++
        if (calls === 1) {
          throw execError(BOXED)
        }
        if (calls === 2) {
          throw execError('glab: rate limited by burst_traffic_per_user_free_plan, retry after 46s')
        }
        return 'ok'
      },
      [2_000, 8_000],
      sleep
    )
    expect(value).toBe('ok')
    expect(waits).toEqual([2_000, 46_000])

    let refused = 0
    await expect(
      hqGlabRetry(
        async () => {
          refused++
          throw execError('glab: 403 Forbidden (HTTP 403)')
        },
        [2_000, 8_000],
        sleep
      )
    ).rejects.toThrow('403')
    expect(refused).toBe(1)
  })

  it('reports a blip only on the third failed pass in a row, a refusal at once', () => {
    const misses = hqGlabMissCounter()
    const blip = execError(BOXED)
    expect([misses.failed(blip), misses.failed(blip), misses.failed(blip)]).toEqual([
      false,
      false,
      true
    ])
    misses.passed()
    expect(misses.failed(blip)).toBe(false)
    expect(misses.failed(execError('glab: 403 Forbidden (HTTP 403)'))).toBe(true)
  })

  it('logs one line that keeps the reason and drops the query', () => {
    const lines: string[] = []
    withHqRouterReaderError(
      'gitlab',
      'GitLab MR comments not read',
      () => {},
      (line) => void lines.push(line),
      () => 0
    )(execError(BOXED))
    expect(lines).toHaveLength(1)
    expect(lines[0].trimEnd()).not.toContain('\n')
    expect(lines[0]).toContain('i/o timeout')
    expect(lines[0]).not.toMatch(/author_username|ice&|per_page/)
  })
})
