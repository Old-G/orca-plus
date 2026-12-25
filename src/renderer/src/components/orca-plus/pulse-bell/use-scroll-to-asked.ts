import { useLayoutEffect, useRef, type RefObject } from 'react'
import { hqCaseAskedAt } from '../../../../../shared/hq-one-case-news'
import { readHqIntake } from '../../../../../shared/hq-slack-intake'

/** A request that joined a card stands last: its scroll box opens there, and goes there when one comes. */
export function useScrollToAsked(refId: string | null): RefObject<HTMLParagraphElement | null> {
  const box = useRef<HTMLParagraphElement>(null)
  const intake = readHqIntake(refId)
  const askedAt = intake && hqCaseAskedAt(intake)
  useLayoutEffect(() => {
    if (askedAt && box.current) {
      box.current.scrollTop = box.current.scrollHeight
    }
  }, [askedAt])
  return box
}
