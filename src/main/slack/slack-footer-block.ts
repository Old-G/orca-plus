// Custom build (slack-owner-post, owner 30.11): Orca+ posts an approved message's footer in a context
// block under the text (`↳ via Claude · … · ref abc123 · w 1a2b3c4d`), so the message's `text` no longer
// holds it. The Slack readers add it back to the text they hand on, and the router's breadcrumb and the
// ledger read it as they read a footer in the text, older messages included.
import { HQ_CRUMB_MARK } from '../../shared/hq-router-crumb'
import { plainSlackText } from '../hq-today/hq-slack-waiting-replies'
import { asSlackRecord } from './slack-request'

/** The footer lines a message carries in its context blocks; empty when it has none. */
export function slackFooterBlockText(entry: Record<string, unknown>): string {
  const blocks = Array.isArray(entry.blocks) ? entry.blocks : []
  return blocks
    .flatMap((value) => {
      const block = asSlackRecord(value)
      return block.type === 'context' && Array.isArray(block.elements) ? block.elements : []
    })
    .map((value) => asSlackRecord(value))
    .filter((element) => element.type === 'mrkdwn' || element.type === 'plain_text')
    .map((element) => (typeof element.text === 'string' ? plainSlackText(element.text) : ''))
    .filter((text) => text.includes(HQ_CRUMB_MARK))
    .join('\n')
}

/** The message text with its footer block's line after it, once. */
export function withSlackFooterBlock(text: string, entry: Record<string, unknown>): string {
  const footer = slackFooterBlockText(entry)
  return footer && !text.includes(footer) ? `${text}\n\n${footer}`.trim() : text
}
