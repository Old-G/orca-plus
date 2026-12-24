// Custom build (hq-plus-views): what each side brings to the shared Approve card — its words, icons and controls.
import type { ChangeEventHandler, ComponentType, ReactNode } from 'react'

/** Made anew on each draw: the ages come from `ago`, and a kept object keeps them on the screen as they were. */
export type HqPlusApproveWords = {
  ago: (at: number) => string
  approve: string
  edit: string
  reject: string
  sendEdited: string
  cancelEdit: string
  editLabel: string
  movedUnderPointer: string
  wrongChannel: (names: { space: string; channel: string }) => string
  source: string
  sourceOpen: string
  always: string
  alwaysTo: (name: string) => string
  work: string
  workChoices: string
  workSuggested: string
  threads: string
  intoThread: string
  moveToTask: (id: string) => string
  moveToSlack: string
}

type Icon = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>
export type HqPlusApproveIcons = Record<'warning' | 'open' | 'work' | 'threads' | 'move', Icon>

export type HqPlusApproveButton = ComponentType<{
  type: 'button'
  size: 'xs'
  variant: 'secondary' | 'ghost'
  disabled: boolean
  title?: string
  'aria-pressed'?: boolean
  onClick: () => void
  children: ReactNode
}>

export type HqPlusApproveTextarea = ComponentType<{
  variant: 'code'
  rows: number
  value: string
  autoFocus: boolean
  'aria-label': string
  onChange: ChangeEventHandler<HTMLTextAreaElement>
}>

export type HqPlusApproveCheckbox = ComponentType<{
  checked: boolean
  disabled: boolean
  onCheckedChange: (next: boolean | 'indeterminate') => void
  className: string
  'aria-label': string
}>

/** Keep it in a constant: a control made while drawing is a new one each time, and the text being edited is lost. */
export type HqPlusApproveControls = {
  icons: HqPlusApproveIcons
  Button: HqPlusApproveButton
  Textarea: HqPlusApproveTextarea
  Checkbox: HqPlusApproveCheckbox
}
