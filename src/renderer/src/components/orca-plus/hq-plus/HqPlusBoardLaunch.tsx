import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { HqPlusNewChatMenu } from './HqPlusNewChatMenu'
import { translate } from '@/i18n/i18n'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { hqNewChatAsk } from '../hq/hq-chat-ask'
import { openChatInShownHq } from '../hq/hq-chat-open'
import { openExactBoardChat } from '../hq/hq-open-chat-or-lead-live'

export function HqPlusBoardLaunch({
  repoId,
  worktreeId,
  local,
  parentSessionId
}: {
  repoId: string
  worktreeId?: string
  local: boolean
  parentSessionId?: string
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  if (!worktreeId) {
    return (
      <span className="hqw-faint">
        {translate('auto.hqPlus.board.noWorkspace', 'No open workspace')}
      </span>
    )
  }
  if (!local || isWebClientLocation() || !window.api?.hqProjects?.startProjectLead) {
    return (
      <HqPlusNewChatMenu worktreeId={worktreeId} align="end">
        <button type="button" className="hqp-pill hqw-run-new">
          {translate('auto.hqPlus.board.runNewChat', '+ chat')}
        </button>
      </HqPlusNewChatMenu>
    )
  }
  const launch = async (agent?: 'claude' | 'codex'): Promise<void> => {
    const current = hqNewChatAsk()
    setBusy(true)
    try {
      const result = await window.api.hqProjects.startProjectLead?.({
        repoId,
        parentSessionId,
        agent
      })
      if (!result?.ok) {
        toast.error(
          result?.error ||
            translate('auto.hqPlus.board.unavailable', 'Project chat is unavailable.')
        )
      } else if (current() && !openChatInShownHq(result.worktreeId, result.tabId)) {
        await openExactBoardChat(result)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const label = parentSessionId
    ? translate('auto.hqPlus.board.runNewChat', '+ chat')
    : translate('auto.hqPlus.board.startLead', 'Start lead')
  return (
    <span className="hqw-launch">
      <button type="button" className="hqp-pill" disabled={busy} onClick={() => void launch()}>
        {busy ? translate('auto.hqPlus.board.opening', 'Opening…') : label}
      </button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="hqp-pill"
            disabled={busy}
            aria-label={translate('auto.hqPlus.board.chooseAgent', 'Choose agent')}
          >
            <ChevronDown className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void launch('claude')}>Claude</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void launch('codex')}>Codex</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}
