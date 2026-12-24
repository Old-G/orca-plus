// Custom build (work-on-phone, owner 24.12): the Mac's Work on the phone; a closed chat comes back from
// the Mac's History, as a press on it does there.
import { useLayoutEffect, useRef, type ComponentProps } from 'react'
import type { HqWorkClosedChat } from '../../../src/shared/hq-board-wire'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBoard } from './MobileBoard'
import { hqPlusPhoneChatOf } from './hq-plus-phone-feed'
import { reopenHqChat } from './reopen-hq-chat'

export function MobileWork({
  client,
  hostId,
  onNavigate,
  onNotice,
  ...board
}: Omit<ComponentProps<typeof MobileBoard>, 'onOpenClosed' | 'header' | 'onNotice'> & {
  client: RpcClient | null
  hostId: string | null | undefined
  onNavigate: (href: string) => void
  onNotice: (text: string) => void
}) {
  const t = useMobileTranslation()
  const turn = useRef(0)
  const opening = useRef(false)
  // Why: leaving Work or the host while the Mac opens a chat must not throw the owner into it.
  useLayoutEffect(() => {
    opening.current = false
    return () => {
      turn.current++
    }
  }, [client, hostId])
  const openClosed = async ({ sessionId, worktreeId, name }: HqWorkClosedChat): Promise<void> => {
    const label = name ?? t('board.unnamedChat', 'chat')
    const live = hqPlusPhoneChatOf(board.chats, sessionId)
    if (live) {
      board.onOpen(live)
      return
    }
    if (!worktreeId) {
      onNotice(t('board.gone', '«{{name}}» opens only on the Mac.', { name: label }))
      return
    }
    if (opening.current) {
      return
    }
    const failed = t(
      'board.reopenFailed',
      'Could not open «{{name}}». Check the connection to the Mac.',
      { name: label }
    )
    if (!client || !hostId) {
      onNotice(failed)
      return
    }
    opening.current = true
    const ticket = ++turn.current
    const current = (): boolean => turn.current === ticket
    onNotice(t('board.opening', 'Opening «{{name}}»…', { name: label }))
    const href = await reopenHqChat({ client, current, hostId, sessionId, worktreeId }).catch(
      () => null
    )
    if (!current()) {
      return
    }
    opening.current = false
    if (href) {
      onNavigate(href)
    } else {
      onNotice(failed)
    }
  }
  return (
    <MobileBoard {...board} onNotice={onNotice} onOpenClosed={(chat) => void openClosed(chat)} />
  )
}
