import type { BrowserWindow } from 'electron'

// Custom build (ship): hide only the first window. The owner can reopen it from the Dock.
const hiddenByShip = new WeakSet<BrowserWindow>()
export function consumeShipHideRequest(window: BrowserWindow): boolean {
  if (process.platform !== 'darwin' || process.env.ORCA_PLUS_SHIP_HIDE_ONCE !== '1') {
    return false
  }
  delete process.env.ORCA_PLUS_SHIP_HIDE_ONCE
  hiddenByShip.add(window)
  // An activation can arrive before the desktop is ready. Keep accepting Dock clicks until a reveal succeeds.
  window.once('show', () => hiddenByShip.delete(window))
  return true
}

export function createMacAppActivationHandler(options: {
  getWindow: () => BrowserWindow | null
  requestActivation: () => void
}): () => void {
  return () => {
    const window = options.getWindow()
    // Refocusing a macOS window can race its scene-backed Space transition.
    if (!window || window.isDestroyed() || (hiddenByShip.has(window) && !window.isVisible())) {
      options.requestActivation()
    }
  }
}
