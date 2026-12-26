// One button of a card's project row, in the look of the feed card or of the bell's popup.
import { Button } from '@/components/ui/button'

export function HqPlusProjectChoice({
  popup,
  primary = false,
  ...props
}: React.ComponentProps<'button'> & { popup: boolean; primary?: boolean }): React.JSX.Element {
  return popup ? (
    <Button type="button" size="xs" variant={primary ? 'default' : 'outline'} {...props} />
  ) : (
    <button type="button" className="hqp-opt" data-main={primary ? 'true' : undefined} {...props} />
  )
}
