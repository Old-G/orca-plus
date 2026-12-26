// Custom build (hq-plus-views): what the shared Approve card is made of on the phone — the Mac's button, field
// and checkbox as plain elements, the box they stand in, and «Tell agent».
import type { ComponentProps, JSX, ReactNode, Ref } from 'react'
import type { HqPlusApproveControls } from './hq-plus-approve-controls'
import { hqPlusClasses, hqPlusRootClass } from './hq-plus-look'

// What the Mac's Button, Textarea and Checkbox come out as; the parity test holds them together.
const buttonLooks = {
  secondary:
    "inline-flex shrink-0 items-center justify-center cursor-pointer font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 bg-secondary text-secondary-foreground hover:bg-secondary/80 h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
  ghost:
    "inline-flex shrink-0 items-center justify-center cursor-pointer font-medium whitespace-nowrap transition-[color,background-color,opacity] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3"
}

export function HqPlusApprovePhoneButton({
  variant,
  size,
  ...rest
}: ComponentProps<HqPlusApproveControls['Button']>): JSX.Element {
  return (
    <button
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={buttonLooks[variant]}
      {...rest}
    />
  )
}

function PhoneTextarea({
  variant,
  ...rest
}: ComponentProps<HqPlusApproveControls['Textarea']>): JSX.Element {
  return (
    <textarea
      data-slot="textarea"
      dir={variant === 'code' ? 'ltr' : 'auto'}
      className="scrollbar-sleek min-h-16 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 font-mono"
      {...rest}
    />
  )
}

function PhoneCheckbox({
  checked,
  className,
  onCheckedChange,
  ...rest
}: ComponentProps<HqPlusApproveControls['Checkbox']>): JSX.Element {
  const state = checked ? 'checked' : 'unchecked'
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      data-state={state}
      data-slot="checkbox"
      data-size="default"
      className={hqPlusClasses(
        'size-4 shrink-0 rounded-[4px] data-[size=sm]:size-3 data-[size=sm]:rounded-[3px] border border-input bg-background shadow-xs outline-none transition-shadow focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground dark:data-[state=unchecked]:border-muted-foreground/60',
        className
      )}
      onClick={() => onCheckedChange(!checked)}
      {...rest}
    >
      {checked ? (
        <span
          data-slot="checkbox-indicator"
          className="flex items-center justify-center text-current"
        >
          <Drawn className="size-3.5" d="M20 6 9 17l-5-5" />
        </span>
      ) : null}
    </button>
  )
}

function Drawn({ d, className }: { d: string; className?: string }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={d} />
    </svg>
  )
}

const icon = (d: string) =>
  function PhoneIcon({ className }: { className?: string }): JSX.Element {
    return <Drawn d={d} className={className} />
  }

/** The Mac's icons (lucide), drawn here because the phone's own set is React Native's. */
export const hqPlusApprovePhoneControls: HqPlusApproveControls = {
  icons: {
    warning: icon(
      'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4M12 17h.01'
    ),
    open: icon('M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'),
    work: icon(
      'm10.586 5.414-5.172 5.172M18.586 13.414l-5.172 5.172M6 12h12M10 20a2 2 0 1 0 4 0 2 2 0 1 0-4 0M10 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M18 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M2 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0'
    ),
    threads: icon(
      'M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2zM20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1'
    ),
    move: icon('m16 3 4 4-4 4M20 7H4M8 21l-4-4 4-4M4 17h16')
  },
  Button: HqPlusApprovePhoneButton,
  Textarea: PhoneTextarea,
  Checkbox: PhoneCheckbox
}

/** The card's own root: it also stands where no HQ+ page is around it, as on the Map. */
export function HqPlusApprovePhoneCard({
  dark,
  box,
  children,
  under
}: {
  dark: boolean
  box: Ref<HTMLDivElement>
  children: ReactNode
  under: ReactNode
}): JSX.Element {
  return (
    <div ref={box} className={hqPlusRootClass(dark, 'hqp-phone-rows hqp-phone-approve')}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1.5">{children}</div>
        {under}
      </div>
    </div>
  )
}

/** Under the row it asks about, never on it: a second tap on the same spot must not answer. */
export function HqPlusApprovePhoneConfirm({
  yes,
  back,
  disabled,
  onYes,
  onBack
}: {
  yes: string
  back: string
  disabled: boolean
  onYes: () => void
  onBack: () => void
}): JSX.Element {
  return (
    <div className="flex flex-wrap justify-end gap-1" data-approval-confirm="true">
      <HqPlusApprovePhoneButton
        type="button"
        size="xs"
        variant="secondary"
        disabled={disabled}
        onClick={onYes}
      >
        {yes}
      </HqPlusApprovePhoneButton>
      <HqPlusApprovePhoneButton
        type="button"
        size="xs"
        variant="ghost"
        disabled={false}
        onClick={onBack}
      >
        {back}
      </HqPlusApprovePhoneButton>
    </div>
  )
}

/** The phone's reply box: «Tell agent» here, an answer on a feed card. */
export function HqPlusApprovePhoneTell({
  value,
  label,
  sendLabel = label,
  placeholder,
  to,
  max,
  disabled,
  locked,
  onChange,
  onSend
}: {
  value: string
  label: string
  sendLabel?: string
  placeholder: string
  to: string | null
  max?: number
  disabled: boolean
  /** The words are on their way: the field shows them and takes no more. */
  locked?: boolean
  onChange: (value: string) => void
  onSend: () => void
}): JSX.Element {
  return (
    <div className="hqp-composer-box">
      <div className="hqp-reply">
        <textarea
          rows={1}
          value={value}
          maxLength={max}
          readOnly={locked}
          aria-label={label}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="hqp-go"
          disabled={disabled || !value.trim()}
          aria-label={sendLabel}
          onClick={onSend}
        >
          <Drawn className="size-3" d="M5 12h14M13 6l6 6-6 6" />
        </button>
      </div>
      {to ? <div className="hqp-composer-to">→ {to}</div> : null}
    </div>
  )
}
