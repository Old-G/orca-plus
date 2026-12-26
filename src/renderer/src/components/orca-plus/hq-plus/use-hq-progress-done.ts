// Custom build (P6): the owner's Done on the Progress screen and its undoing. A task leaves the screen only
// with the next read of what the host wrote down, never on the press alone.
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { HqProgressTask } from '../../../../../shared/hq-progress'
import { hqResultField } from '../../../../../shared/hq-plus-rpc-readers'
import { hqPlusCall } from './use-hq-plus-data'

const NONE: ReadonlySet<string> = new Set()

export function useHqProgressDone(refresh: () => Promise<void>): {
  busy: ReadonlySet<string>
  /** What the owner has to hear about the last press; null when it went through. */
  said: { text: string; failed: boolean } | null
  hush: () => void
  done: (tasks: readonly HqProgressTask[]) => Promise<void>
  giveBack: (tasks: readonly HqProgressTask[]) => Promise<void>
} {
  const translate = useTranslate()
  const [busy, setBusy] = useState(NONE)
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null)

  const press = async (
    tasks: readonly HqProgressTask[],
    method: string,
    params: Record<string, unknown>
  ): Promise<void> => {
    const keys = tasks.map(({ key }) => key)
    setSaid(null)
    setBusy((now) => new Set([...now, ...keys]))
    const reply = await hqPlusCall(method, params)
    if (!reply.ok) {
      const text = translate(
        'auto.hqProgress.doneFailed',
        'Not written, the cards stay where they were: {{reason}}',
        { reason: reply.message }
      )
      setSaid({ text, failed: true })
    } else {
      const changed = Number(hqResultField(reply.result, 'changed') ?? 0)
      if (changed > 0) {
        const text = translate(
          'auto.hqProgress.changedSince',
          'Still on the screen, something new came in them: {{count}}',
          { count: changed }
        )
        setSaid({ text, failed: false })
      }
    }
    await refresh()
    setBusy((now) => new Set([...now].filter((key) => !keys.includes(key))))
  }

  return {
    busy,
    said,
    hush: () => setSaid(null),
    done: (tasks) => press(tasks, 'hq.workDone', { tasks: tasks.map((task) => task.press) }),
    giveBack: (tasks) =>
      press(tasks, 'hq.workReturn', { acceptedIds: tasks.flatMap(({ press }) => press.seen ?? []) })
  }
}
