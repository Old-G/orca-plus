import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { IncomingRequest } from './incoming-review'

export const INCOMING_MODE_CHANGED = 'hq-incoming-mode-changed'
export const INCOMING_DECIDED = 'hq-incoming-decided'

const localReview: IncomingRequest = async (input) => {
  const settings = useAppStore.getState().settings
  const review = window.api?.pulseBell?.incomingReview
  if (!settings || settings.activeRuntimeEnvironmentId || isWebClientLocation() || !review) {
    return { kind: 'denied', message: '' }
  }
  return review(input)
}

export function useIncomingReview(): IncomingRequest | null {
  const local = useAppStoreKey(
    'settings',
    (settings) => !!settings && !settings.activeRuntimeEnvironmentId
  )
  return local &&
    !isWebClientLocation() &&
    typeof window !== 'undefined' &&
    typeof window.api?.pulseBell?.incomingReview === 'function'
    ? localReview
    : null
}

export function useIncomingMessages() {
  const t = useTranslate()
  return {
    accepted: t('auto.hqIncoming.accepted', 'The chat accepted the message.'),
    skipped: t('auto.hqIncoming.notSent', 'Not passed to a chat.'),
    queued: t('auto.hqIncoming.queued', 'Queued. The chat has not yet confirmed receipt.'),
    unknown: t(
      'auto.hqIncoming.unknown',
      'The result is unknown. Check the status without sending again.'
    ),
    changed: t(
      'auto.hqIncoming.changed',
      'The message, task or chat changed. Refresh and check the new version.'
    ),
    denied: t('auto.hqIncoming.denied', 'Permission denied. Check access on this Mac.'),
    unavailable: t(
      'auto.hqIncoming.unavailable',
      'Could not verify this message. Refresh on this Mac.'
    ),
    rejected: t(
      'auto.hqIncoming.rejected',
      'This version was refused. Refresh and check the details.'
    ),
    expired: t('auto.hqIncoming.expired', 'The preview expired. Review the text again.')
  }
}
