import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Why: upstream removed its shared web harness (#64608); this test needs only a window and storage.
function installBrowserGlobals(userAgent: string): { window: Window & typeof globalThis } {
  const values = new Map<string, string>()
  const storage = {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    removeItem: (key: string) => void values.delete(key),
    setItem: (key: string, value: string) => void values.set(key, value)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub of the browser window.
  const windowStub = {
    localStorage: storage,
    location: { protocol: 'http:', reload: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    atob: (value: string) => Buffer.from(value, 'base64').toString('binary'),
    btoa: (value: string) => Buffer.from(value, 'binary').toString('base64')
  } as unknown as Window & typeof globalThis
  vi.stubGlobal('window', windowStub)
  vi.stubGlobal('navigator', { userAgent, hardwareConcurrency: 8 })
  return { window: windowStub }
}

describe('web preload API composition', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('gives the paired web client the Orca+ ClickUp and HQ projects APIs', async () => {
    const globals = installBrowserGlobals('Linux')
    const { installWebPreloadApi } = await import('./web-preload-api')
    installWebPreloadApi()

    // Custom build (hq-web): the paired web client gets our ClickUp and HQ projects APIs.
    expect(Object.keys(globals.window.api)).toEqual(
      expect.arrayContaining(['clickup', 'hqProjects'])
    )
  })
})
