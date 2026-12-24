// Custom build (phone-hq): an open work on the phone page — the Mac's narrow page over the overview.
import { useEffect, useRef, type ComponentProps, type JSX, type ReactNode } from 'react'
import type { HeadquartersCard } from '../hq-headquarters'
import { headquartersTime } from './headquarters-copy'
import {
  HeadquartersCheckpoint,
  HeadquartersWorkBar,
  type HeadquartersWorkWords
} from './HeadquartersCheckpoint'
import { HeadquartersPhoneButton } from './HeadquartersPhone'

export type HeadquartersFactWords = {
  review: string
  attempt: (n: number) => string
  stale: string
  scope: string
  evidence: string
  noEvents: string
  /** The work left the room, or access to it was lost. */
  gone: string
}

export function HeadquartersPhoneWork({
  title,
  words,
  look,
  onClose,
  scroll,
  children
}: {
  /** Undefined when there is no work to show any more. */
  title: string | undefined
  words: HeadquartersWorkWords & HeadquartersFactWords
  look: string
  onClose: () => void
  /** The scrolled part, in the phone's own scroller. */
  scroll: (page: ReactNode) => ReactNode
  children: ReactNode
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!root.current) {
      return
    }
    const previous = document.activeElement
    root.current.querySelector('button')?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [])
  return (
    <div ref={root} className={look}>
      <div className="flex h-full min-w-0 flex-col">
        <HeadquartersWorkBar title={title || 'Headquarters'}>
          <HeadquartersPhoneButton variant="ghost" size="sm" onClick={onClose}>
            {words.close}
          </HeadquartersPhoneButton>
        </HeadquartersWorkBar>
        {scroll(
          title === undefined ? (
            <p className="m-auto max-w-sm p-6 text-sm text-muted-foreground">{words.gone}</p>
          ) : (
            children
          )
        )}
      </div>
    </div>
  )
}

/** The page turns selection off; an answer read here can still be copied, a button is not. */
export function HeadquartersPhoneCheckpoint(
  props: ComponentProps<typeof HeadquartersCheckpoint>
): JSX.Element {
  return (
    <div className="select-text [&_.hqp-phone-own]:select-none">
      <HeadquartersCheckpoint {...props} />
    </div>
  )
}

/** The review's record and the watched threads: read here, changed on the Mac. */
export function HeadquartersPhoneFacts({
  card: { result, sources },
  words
}: {
  card: HeadquartersCard
  words: HeadquartersWorkWords & HeadquartersFactWords
}): JSX.Element {
  return (
    <>
      {!!sources?.length && (
        <div className="space-y-2 border-t pt-3 text-xs">
          {sources.map((source) => (
            <p key={JSON.stringify([source.place, source.thread])}>
              {words.updates(source.provider, source.count)} ·{' '}
              {source.last ? headquartersTime(source.last, words.locale) : words.noEvents}
            </p>
          ))}
        </div>
      )}
      {result && (
        <div className="space-y-2 border-t pt-3 text-xs">
          <strong>
            {words.review} · {result.phase} · {words.attempt(result.attempt)}
          </strong>
          {result.stale && <p>{words.stale}</p>}
          {result.reason && <p>{result.reason}</p>}
          {result.scope && (
            <p>
              {words.scope} · {result.scope}
            </p>
          )}
          {result.evidence && (
            <p>
              {words.evidence} · {result.evidence}
            </p>
          )}
        </div>
      )}
    </>
  )
}
