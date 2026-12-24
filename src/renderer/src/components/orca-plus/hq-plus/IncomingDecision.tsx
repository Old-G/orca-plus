import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useSteadyClick } from '../../../../../shared/hq-plus-views/use-steady-click'

export function IncomingDecision({
  children,
  disabled,
  onDecide
}: {
  children: React.ReactNode
  disabled?: boolean
  onDecide: () => void
}) {
  const steady = useSteadyClick()
  const t = useTranslate()
  return (
    <div ref={steady.ref} onClickCapture={steady.onClickCapture} className="min-w-0">
      <Button
        type="button"
        size="sm"
        className="h-auto min-h-8 max-w-full whitespace-normal"
        disabled={disabled}
        onClick={(event) => {
          if (event.isTrusted && event.detail < 2) {
            onDecide()
          }
        }}
      >
        {children}
      </Button>
      {steady.held && (
        <p role="status" className="mt-1 text-xs text-muted-foreground">
          {t('auto.hqIncoming.moved', 'The button moved. Check the destination and point again.')}
        </p>
      )}
    </div>
  )
}
