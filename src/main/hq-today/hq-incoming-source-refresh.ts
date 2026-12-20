import type { HqIntake } from '../../shared/hq-slack-intake'
import type { IncomingInput } from './hq-incoming-input'
import { verifyIncomingSource } from './hq-incoming-source'
import type { IncomingSource } from './hq-incoming-source-types'
import { refreshClickUpScout } from './hq-incoming-clickup-refresh'

export type IncomingRefresh = {
  scout?: HqIntake
  /** The ClickUp author id the authenticated read found; a scout file never supplies it. */
  scoutAuthorId?: string
  verified?: IncomingSource
  question?: { link?: string; text: string; changed: boolean }
  version?: string
  current?: () => boolean
  problem?: string
}

// Each action owns a fresh observation. Never write the full quote back to the inbox or waiting.
export async function refreshPinnedSource(input: IncomingInput): Promise<IncomingRefresh | null> {
  const { waiting, intake, source, raw, origin, original, author, answer } = input
  if (source === 'clickup' && !waiting && !intake) {
    return refreshClickUpScout(input)
  }
  if (
    !raw ||
    !origin.sourceAccount ||
    !(source === 'clickup' || (source === 'gitlab' && intake) || (source === 'slack' && waiting))
  ) {
    return null
  }
  const verified = await verifyIncomingSource(
    {
      ...origin,
      provider: source,
      waiting,
      intake,
      link: raw,
      original,
      author
    },
    'refresh'
  )
  if (!verified.ok || !verified.quote || !verified.current()) {
    return {
      problem:
        'Не удалось подтвердить полное сообщение и автора. Сверьте источник и обновите карточку.'
    }
  }
  const question = verified.quote.question
  const cached = answer?.asked
  if (waiting && !question && (cached || origin.sourceQuestionTs || waiting.sentMessageId)) {
    return { problem: 'Не удалось подтвердить полный исходный вопрос. Проверьте ссылку на него.' }
  }
  const changed =
    !!question &&
    (!!question.edited ||
      !!(
        cached &&
        cached !== question.text &&
        !(cached.length === 600 && question.text.startsWith(cached))
      ))
  return {
    verified,
    version: verified.version,
    current: verified.current,
    ...(question ? { question: { ...question, changed } } : {})
  }
}
