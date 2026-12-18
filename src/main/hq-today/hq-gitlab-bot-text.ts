// Custom build (owner 18.12): the AI Code Review bot and AI Fixer write in GitLab under a colleague's own
// account, so the author says «a person». Their comments carry the bot's own marks; those are what tell
// them apart. Marks are the ones the review bot writes (its summary, line remarks, thread replies and
// spec check).

/** `ai-review-sha:<sha>` (review summary), `ai-key:<hex>` (a line remark), `ai-reply:<note id>` (a thread
 *  reply) — only as a code span, the way the bot writes them. */
const MARK = /`ai-(?:review-sha:[0-9a-f]{7,40}|key:[0-9a-f]{6,64}|reply:[\w-]+)`/i
/** The review summary's head (also as a `##` heading) and the spec check's first line. */
const HEAD = /^(?:#{1,6}\s*)?🤖\s*AI Code Review\b|^\[shadow\]\s+Проверка «код ↔ Delta»/u

/** The comment's own lines: without `> …` quotes, `>>>` quote blocks and fenced code blocks. */
function ownLines(text: string): string[] {
  const own: string[] = []
  let block: string | null = null
  for (const line of text.split('\n')) {
    const fence = /^\s*(>>>|```|~~~)/.exec(line)?.[1] ?? null
    if (block) {
      if (fence === block) {
        block = null
      }
    } else if (fence) {
      block = fence
    } else if (!/^\s*>/.test(line)) {
      own.push(line)
    }
  }
  return own
}

/**
 * Whether a GitLab comment is the review bot's by its text. Why marks only as code spans and never in a
 * quote or code block: a person who quotes the bot or writes «ai-review-sha» in plain words is still a
 * person.
 */
export function hqGitLabBotText(body: string | null | undefined): boolean {
  const text = body?.trim() ?? ''
  if (!text) {
    return false
  }
  return HEAD.test(text) || ownLines(text).some((line) => MARK.test(line))
}
