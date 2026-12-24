// Custom build (hq-plus-work-view): the words a chat's generated title or a reply is shown by.
import { hqStripRoleLabel } from './hq-chat-role'

/** The first line of a reply, without its markdown marks; null when it has no words. */
export function hqPlusFirstLine(text: string | null | undefined): string | null {
  for (const raw of (text ?? '').split('\n')) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '')
      .replace(/\*\*|__|`/g, '')
      .trim()
    if (line) {
      return line
    }
  }
  return null
}

/** Generated tab labels may flatten the launch brief into its first line. */
export function hqPlusWorkTopic(title: string): string {
  const first = hqStripRoleLabel(
    (hqPlusFirstLine(title) ?? '').replace(/^(?:\[Image #\d+\]\s*)+/i, '')
  )
    .trim()
    .replace(/^T\d+[a-z\d]*\s*[·:|]\s*/i, '')
  const topic = first.split(
    /(?:[.!?]\s+|\s+(?=(?:От лида|From the lead|Продолжи по|Continue from|\p{Lu}\p{Ll}+ прямо поручил)(?:\s|$)))/u,
    1
  )[0]
  return topic.trim() || first || title
}
