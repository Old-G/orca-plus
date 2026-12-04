// Router v3 T11 (owner 04.12): the HQ project a Slack channel belongs to — HQ's slack-channels.yaml, which
// the owner edits by hand. A 👾 from a listed channel gets that project on its card, so «New chat in X»
// names it even when the text names nothing (an alert channel, say). No runtime imports: main and tests.
export const HQ_SLACK_CHANNELS_FILE = 'slack-channels.yaml'

/**
 * The subset of YAML the file uses: a `channels:` map of `<Slack channel id>: <HQ project slug>`, comments
 * after `#`. Read by line so a typo spoils only its own line.
 */
export function parseHqSlackChannels(text: string | null): Record<string, string> {
  const channels: Record<string, string> = {}
  let inChannels = false
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '')
    if (!line.trim()) {
      continue
    }
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (top) {
      inChannels = top[1] === 'channels' && top[2] === ''
      continue
    }
    const entry = inChannels
      ? /^\s+["']?([A-Z0-9]+)["']?:\s*["']?([\w.-]+)["']?\s*$/.exec(line)
      : null
    if (entry) {
      channels[entry[1]] = entry[2]
    }
  }
  return channels
}
