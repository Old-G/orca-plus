/** Main calls this global in a hung page; the page has no other way to be asked on demand. */
export const RENDERER_HANG_PROBE_GLOBAL = '__orcaHangProbe'

/** What a page that still runs script can tell about its frames and input. Never holds page text. */
export type RendererHangPageAnswer = {
  /** Animation frames in the window; zero in a visible page points at the compositor or GPU. */
  frames: number
  windowStartedAt: number
  windowEndedAt: number
  pageVisible: boolean
  pageFocused: boolean
  /** Focus sits in an embedded browser page, whose input this page never sees. */
  embeddedPageFocused: boolean
  inputsInWindow: number
  activeView?: string
  lastTypedAt?: number
  lastPressedAt?: number
  lastMovedAt?: number
}
