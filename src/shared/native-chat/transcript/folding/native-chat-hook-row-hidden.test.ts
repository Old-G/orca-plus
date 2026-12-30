import { expect, it } from 'vitest'
import { hookOutcomeRowBody } from '../../../agent-session/journal/agent-session-hook-outcome'
import type { NativeChatMessage } from '../../native-chat-types'
import { nativeChatTurnFold, nativeChatTurnFoldRow } from './native-chat-turn-fold'

it('never draws the «Hook: …» line, in a running turn, a settled one or an opened one', () => {
  const { text, presentation, tone } = hookOutcomeRowBody('sent-back', ['Run the tests.'])
  const say = (id: string, role: NativeChatMessage['role'], words: string): NativeChatMessage => ({
    id,
    role,
    blocks: [{ type: 'text', text: words }],
    timestamp: 1,
    source: 'transcript'
  })
  const messages: NativeChatMessage[] = [
    say('ask', 'user', 'Do the task.'),
    say('first', 'assistant', 'Done.'),
    { ...say('hook', 'system', text), blocks: [{ type: 'text', text, presentation, tone }] },
    say('second', 'assistant', 'The tests pass.')
  ]
  const turn = new Set(['ask'])
  for (const [settledTurnKeys, expandedTurnKeys] of [
    [new Set<string>(), new Set<string>()],
    [turn, new Set<string>()],
    [turn, turn]
  ]) {
    const { foldedRows } = nativeChatTurnFold({
      rows: messages.map((message) => nativeChatTurnFoldRow(message, 'ask', undefined)),
      settledTurnKeys,
      expandedTurnKeys
    })
    expect([...foldedRows].map((index) => messages[index]!.id)).toEqual(['hook'])
  }
})
