// Custom build (hq-chat-starting-ends, T30): the right side while a picked chat is not on the list yet.
// Past the wait it says so and offers to open the chat again, or the one its work went on in.
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

const STARTING_MS = 10_000

export function HqPlusChatStarting({
  onOpenAgain
}: {
  onOpenAgain: (() => void) | null
}): React.JSX.Element {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (late) {
      return
    }
    const timer = setTimeout(() => setLate(true), STARTING_MS)
    return () => clearTimeout(timer)
  }, [late])
  if (!late) {
    return (
      <p className="hqp-empty">{translate('auto.hqPlus.chat.starting', 'The chat is starting…')}</p>
    )
  }
  return (
    <div className="hqp-empty flex flex-col items-center gap-2" role="status">
      <p>{translate('auto.hqPlus.chat.notOpen', 'The chat did not open.')}</p>
      {onOpenAgain ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setLate(false)
            onOpenAgain()
          }}
        >
          {translate('auto.hqPlus.chat.openAgain', 'Open again')}
        </Button>
      ) : null}
    </div>
  )
}
