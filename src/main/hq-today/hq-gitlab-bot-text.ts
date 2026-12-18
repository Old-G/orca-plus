// Custom build (owner 18.12): the AI Code Review bot and AI Fixer write in GitLab under a colleague's own
// account, so the author says «a person». Their comments carry the bot's own marks; those are what tell
// them apart. Marks are the ones the review bot writes (its summary, line remarks, thread replies and
// spec check).

/** The bot ends every comment with one mark as a code span: `ai-review-sha:<sha>` (review summary),
 *  `ai-key:<hex>` (a line remark), `ai-reply:<note id>` (a thread reply). */
const LAST_MARK = /`ai-(?:review-sha:[0-9a-f]{7,40}|key:[0-9a-f]{16}|reply:[\w-]+)`$/i
/** The first lines the bot writes: «🤖 AI Code Review · …», «## 🤖 AI Code Review», «🤖 AI Code Review
 *  completed.», and the spec check's «[shadow] Проверка «код ↔ Delta» …». */
const HEAD =
  /^(?:🤖 AI Code Review (?:· |completed\.)|## 🤖 AI Code Review$|\[shadow\] Проверка «код ↔ Delta»)/u
/** How the bot opens a comment that ends with a mark: a line remark's «🟡 **Ошибка** …» (severity, bold
 *  label) or a thread reply's «🤖 Ответ · …». */
const OPEN = /^(?:[🔴🟡🔵🟣] \*\*|🤖 )/u

/**
 * Whether a GitLab comment is the review bot's by its text. Why only the bot's exact head, or its opening
 * together with a mark as the very end and not in a quote: a person who quotes the bot, names its mark in a sentence or starts
 * with «🤖 AI Code Review missed …» is still a person.
 */
export function hqGitLabBotText(body: string | null | undefined): boolean {
  const text = body?.trim() ?? ''
  if (!text) {
    return false
  }
  const lines = text.split('\n')
  const last = lines.at(-1)?.trim() ?? ''
  const first = lines[0].trim()
  return HEAD.test(first) || (OPEN.test(first) && LAST_MARK.test(last) && !last.startsWith('>'))
}
