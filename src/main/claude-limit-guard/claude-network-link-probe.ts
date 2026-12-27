// Custom build (claude-network-continue): whether the Claude API answers over the network now.
import { mainSessionFetch } from '../network/main-session-fetch'

const PROBE_TIMEOUT_MS = 10_000

/** Any answer under 500 will do: no sign-in is sent, only the way there and the API's edge matter. */
export async function probeClaudeNetworkLink(
  url = 'https://api.anthropic.com/',
  fetch: typeof mainSessionFetch = mainSessionFetch
): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    await response.body?.cancel().catch(() => {})
    return response.status < 500
  } catch {
    return false
  }
}
