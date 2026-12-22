import {
  RENDERER_HANG_PROBE_GLOBAL,
  type RendererHangPageAnswer
} from '../../../../shared/crash-reporting/renderer-hang-probe-page'

const FRAME_WINDOW_MS = 1_000
const LISTEN = { capture: true, passive: true } as const

let inputs = 0
const lastInput: Pick<RendererHangPageAnswer, 'lastTypedAt' | 'lastPressedAt' | 'lastMovedAt'> = {}

const onTyped = (): void => {
  inputs++
  lastInput.lastTypedAt = Date.now()
}
const onPressed = (): void => {
  inputs++
  lastInput.lastPressedAt = Date.now()
}
const onMoved = (): void => {
  inputs++
  lastInput.lastMovedAt = Date.now()
}
const listeners = [
  ['keydown', onTyped],
  ['pointerdown', onPressed],
  ['pointermove', onMoved],
  ['wheel', onMoved]
] as const

async function readActiveView(): Promise<string | undefined> {
  try {
    const { useAppStore } = await import('@/store/index')
    return useAppStore.getState().activeView
  } catch {
    return undefined
  }
}

async function answerHangProbe(): Promise<RendererHangPageAnswer> {
  const windowStartedAt = Date.now()
  const inputsBefore = inputs
  let frames = 0
  let counting = true
  const onFrame = (): void => {
    if (counting) {
      frames++
      requestAnimationFrame(onFrame)
    }
  }
  requestAnimationFrame(onFrame)
  const [activeView] = await Promise.all([
    readActiveView(),
    new Promise((resolve) => setTimeout(resolve, FRAME_WINDOW_MS))
  ])
  counting = false
  return {
    frames,
    windowStartedAt,
    windowEndedAt: Date.now(),
    pageVisible: document.visibilityState === 'visible',
    pageFocused: document.hasFocus(),
    embeddedPageFocused: /^(?:WEBVIEW|IFRAME)$/.test(document.activeElement?.tagName ?? ''),
    inputsInWindow: inputs - inputsBefore,
    ...(activeView ? { activeView } : {}),
    ...lastInput
  }
}

export function installRendererHangPageProbe(): void {
  for (const [type, listener] of listeners) {
    window.addEventListener(type, listener, LISTEN)
  }
  Reflect.set(window, RENDERER_HANG_PROBE_GLOBAL, answerHangProbe)
}

export function removeRendererHangPageProbe(): void {
  for (const [type, listener] of listeners) {
    window.removeEventListener(type, listener, LISTEN)
  }
  Reflect.deleteProperty(window, RENDERER_HANG_PROBE_GLOBAL)
}
