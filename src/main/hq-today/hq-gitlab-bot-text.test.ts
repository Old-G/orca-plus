import { describe, expect, it } from 'vitest'
import { hqGitLabBotText } from './hq-gitlab-bot-text'

describe('review bot by its text (18.12)', () => {
  it('knows the bot’s heads and marks', () => {
    expect(hqGitLabBotText('## 🤖 AI Code Review\n\n⚠️ This MR is too large')).toBe(true)
    expect(hqGitLabBotText('🤖 AI Code Review completed. Report saved to ClickUp.')).toBe(true)
    expect(hqGitLabBotText('🤖 AI Code Review · 1 new\n`ai-review-sha:b6da2c4c5a90d73d`')).toBe(
      true
    )
    expect(hqGitLabBotText('🤖 AI Code Review · Код без существенных изменений.')).toBe(true)
    expect(hqGitLabBotText('[shadow] Проверка «код ↔ Delta» (наблюдение)')).toBe(true)
    expect(hqGitLabBotText('🟡 **Ошибка** x drops y.\n\nFix it. `ai-key:a3ce0f8b50c85c49`')).toBe(
      true
    )
    expect(hqGitLabBotText('🤖 Ответ · ok `ai-reply:4518432933`')).toBe(true)
  })

  it('leaves a person’s words, a quote of the bot and a mark named in a sentence', () => {
    expect(hqGitLabBotText('Move the timeout to config')).toBe(false)
    expect(hqGitLabBotText('> `ai-key:a3ce0f8b50c85c49`\n\nnot a bug')).toBe(false)
    expect(hqGitLabBotText('> fix it `ai-key:a3ce0f8b50c85c49`')).toBe(false)
    expect(hqGitLabBotText('see:\n```\nx `ai-key:a3ce0f8b50c85c49`\n```')).toBe(false)
    expect(hqGitLabBotText('the ai-review-sha:b6da2c4 summary is stale')).toBe(false)
    expect(
      hqGitLabBotText('Please drop the `ai-key:a3ce0f8b50c85c49` marker from the output')
    ).toBe(false)
    expect(hqGitLabBotText('Please remove the stale marker: `ai-key:0123456789abcdef`')).toBe(false)
    expect(hqGitLabBotText('🟡 **Follow-up** see\n> x `ai-key:a3ce0f8b50c85c49`')).toBe(false)
    expect(hqGitLabBotText('🤖 AI Code Review missed the timeout regression')).toBe(false)
    expect(hqGitLabBotText('[shadow] env is broken')).toBe(false)
    expect(hqGitLabBotText('**New version `10e643b2` (context/a.md): rule** — @ann')).toBe(false)
    expect(hqGitLabBotText('')).toBe(false)
    expect(hqGitLabBotText(undefined)).toBe(false)
  })
})
