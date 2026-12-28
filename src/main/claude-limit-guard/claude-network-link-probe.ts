// Custom build (claude-network-continue): whether a chat the network cut may go on now.
import { mainSessionFetch } from '../network/main-session-fetch'

const PROBE_TIMEOUT_MS = 10_000
const API_URL = 'https://api.anthropic.com/'
const STATUS_URL = 'https://status.claude.com/api/v2/components.json'
const NEEDED = [/^Claude API\b/, /^Claude Code$/]

/** Both on Claude's status page work; a page that cannot be read proves nothing. */
function claudeOperational(page: unknown): boolean {
  const components: unknown = (page as { components?: unknown } | null)?.components
  return (
    Array.isArray(components) &&
    NEEDED.every((name) => {
      const found = components.filter((part) => name.test(String(part?.name)))
      return found.length > 0 && found.every((part) => part.status === 'operational')
    })
  )
}

/** The API answers and Claude reports no outage. No sign-in is sent. */
export async function probeClaudeNetworkLink(
  fetch: typeof mainSessionFetch = mainSessionFetch
): Promise<boolean> {
  try {
    const edge = await fetch(API_URL, {
      method: 'HEAD',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    await edge.body?.cancel().catch(() => {})
    if (edge.status >= 500) {
      return false
    }
    // Why the status page: the edge answers all through an outage of the models behind it.
    const status = await fetch(STATUS_URL, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return status.ok && claudeOperational(await status.json())
  } catch {
    return false
  }
}
