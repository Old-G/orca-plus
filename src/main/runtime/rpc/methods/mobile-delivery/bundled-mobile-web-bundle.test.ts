import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD,
  MOBILE_WEB_BUNDLE_CHUNK_BYTES,
  MOBILE_WEB_BUNDLE_CHUNK_METHOD
} from '../../../../../shared/mobile-web-bundle/bundle-rpc-contract'
import {
  createPhonePageOverlay,
  PHONE_PAGE_POINTER,
  PHONE_PAGE_STATUS
} from '../../../../window/renderer-overlay/phone-page-overlay'
import {
  ensureBundledMobileWebBundleCheckedAsync,
  hasValidBundledMobileWebBundle,
  loadBundledMobileWebBundle
} from './bundled-mobile-web-bundle'
import { resetMobileWebBundleAssetVerdictsForTests } from './mobile-web-bundle-asset-reader'
import {
  installMobileWebBundleAppPath,
  mobileWebBundleDispatcher,
  mobileWebBundleFiller,
  sha256Hex,
  writeSyntheticMobileWebBundle,
  type SyntheticAsset,
  type SyntheticMobileWebBundle
} from './mobile-web-bundle.test-fixture'

let scratch: string

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'orca-bundled-mobile-web-bundle-'))
  installMobileWebBundleAppPath(scratch)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('hasValidBundledMobileWebBundle', () => {
  it('returns false when out/mobile-web/manifest.json does not exist', () => {
    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('returns false when manifest.json is truncated or invalid JSON', () => {
    const bundleRoot = join(scratch, 'out', 'mobile-web')
    mkdirSync(bundleRoot, { recursive: true })
    writeFileSync(join(bundleRoot, 'manifest.json'), '{"schemaVersion":1,', 'utf8')

    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('returns false when manifest.json does not match the manifest contract', () => {
    const bundleRoot = join(scratch, 'out', 'mobile-web')
    mkdirSync(bundleRoot, { recursive: true })
    writeFileSync(join(bundleRoot, 'manifest.json'), JSON.stringify({ schemaVersion: 999 }), 'utf8')

    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('caches a validated manifest to avoid repeated sync reads and clears cache when async load sees it gone', async () => {
    const bundleRoot = join(scratch, 'out', 'mobile-web')
    mkdirSync(bundleRoot, { recursive: true })
    writeFileSync(join(bundleRoot, 'manifest.json'), 'not-json', 'utf8')
    expect(hasValidBundledMobileWebBundle()).toBe(false)

    writeSyntheticMobileWebBundle(bundleRoot, 1)
    expect(hasValidBundledMobileWebBundle()).toBe(true)

    // Removing the file does not trigger a repeated sync read while the validated root is cached.
    rmSync(join(bundleRoot, 'manifest.json'))
    expect(hasValidBundledMobileWebBundle()).toBe(true)

    // An async load observes the missing file and invalidates the cached verdict.
    expect(await loadBundledMobileWebBundle()).toBeNull()
    expect(hasValidBundledMobileWebBundle()).toBe(false)
  })

  it('caches absent bundle probes for the reprobe window and picks up a newly built bundle after expiry or async load', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      expect(hasValidBundledMobileWebBundle()).toBe(false)

      // Bundle written during the negative-cache window is not re-probed synchronously.
      const bundleRoot = join(scratch, 'out', 'mobile-web')
      mkdirSync(bundleRoot, { recursive: true })
      writeSyntheticMobileWebBundle(bundleRoot, 1)
      expect(hasValidBundledMobileWebBundle()).toBe(false)

      // Advancing past the reprobe TTL picks up the new bundle.
      vi.advanceTimersByTime(5_000)
      expect(hasValidBundledMobileWebBundle()).toBe(true)

      // Removing and resetting via async load re-arms the negative cache, which a subsequent async load clears.
      rmSync(join(bundleRoot, 'manifest.json'))
      expect(await loadBundledMobileWebBundle()).toBeNull()
      writeSyntheticMobileWebBundle(bundleRoot, 2)
      expect(hasValidBundledMobileWebBundle()).toBe(false)
      expect(await loadBundledMobileWebBundle()).not.toBeNull()
      expect(hasValidBundledMobileWebBundle()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('async status precheck validates cold and post-TTL bundles before sync status reads them', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      await ensureBundledMobileWebBundleCheckedAsync()
      expect(hasValidBundledMobileWebBundle()).toBe(false)

      const bundleRoot = join(scratch, 'out', 'mobile-web')
      mkdirSync(bundleRoot, { recursive: true })
      writeSyntheticMobileWebBundle(bundleRoot, 3)
      // Inside TTL: skips reprobing.
      await ensureBundledMobileWebBundleCheckedAsync()
      expect(hasValidBundledMobileWebBundle()).toBe(false)

      // Past TTL: awaits async validation so getStatus() immediately advertises the valid bundle.
      vi.advanceTimersByTime(5_000)
      await ensureBundledMobileWebBundleCheckedAsync()
      expect(hasValidBundledMobileWebBundle()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a phone page shipped into the profile', () => {
  const MAIN = 'a'.repeat(40)
  const PAGE = 'b'.repeat(40)
  const ROUTE = { pathname: '/h/[hostId]', grants: ['navigate'], optionalGrants: ['haptics'] }
  let profile: string
  let packaged: SyntheticMobileWebBundle
  let overlay: ReturnType<typeof createPhonePageOverlay>

  beforeEach(() => {
    resetMobileWebBundleAssetVerdictsForTests()
    profile = join(scratch, 'renderer-overlay')
    mkdirSync(profile)
    packaged = writeSyntheticMobileWebBundle(
      join(scratch, 'out', 'mobile-web'),
      1,
      [],
      {},
      {
        routes: [ROUTE]
      }
    )
    overlay = createPhonePageOverlay(profile, MAIN)
  })

  // The overlay is process state: leave it off for the next test.
  afterEach(async () => {
    rmSync(join(profile, PHONE_PAGE_POINTER), { force: true })
    await overlay.check()
  })

  function writePage(
    dir: string,
    seed: number,
    manifestFields: object = {},
    extra: readonly SyntheticAsset[] = []
  ): SyntheticMobileWebBundle {
    return writeSyntheticMobileWebBundle(
      join(profile, dir),
      seed,
      extra,
      { es: { hello: 'hola' } },
      { routes: [ROUTE], ...manifestFields }
    )
  }

  async function point(dir: string, mainCommit = MAIN): Promise<void> {
    const pointer = { dir, pageCommit: PAGE, mainCommit }
    writeFileSync(join(profile, PHONE_PAGE_POINTER), JSON.stringify(pointer))
    await overlay.check()
  }

  function status(): Record<string, unknown> {
    return JSON.parse(readFileSync(join(profile, PHONE_PAGE_STATUS), 'utf8'))
  }

  async function servedBuild(): Promise<string | undefined> {
    return (await loadBundledMobileWebBundle())?.manifest.buildId
  }

  async function readChunk(
    buildId: string,
    path: string,
    offset = 0,
    method = MOBILE_WEB_BUNDLE_CHUNK_METHOD as string
  ): Promise<string> {
    const params = { buildId, path, offset }
    const request = { id: 'r', authToken: 't', method, params }
    const reply = await mobileWebBundleDispatcher().dispatch(request)
    return reply.ok ? 'served' : reply.error.message
  }

  it('serves the phone page shipped into the profile for this main and falls back to the packaged one when it is damaged', async () => {
    const page = writePage('phone-1', 2)
    await point('phone-1')
    expect(await servedBuild()).toBe(page.buildId)
    expect(status()).toMatchObject({
      state: 'active',
      dir: 'phone-1',
      pageCommit: PAGE,
      mainCommit: MAIN,
      buildId: page.buildId
    })

    writeFileSync(join(page.root, 'manifest.json'), '{"schemaVersion":1,')
    expect(await servedBuild()).toBe(packaged.buildId)
    await overlay.check()
    expect(await servedBuild()).toBe(packaged.buildId)
    expect(status()).toMatchObject({ state: 'rejected', reason: 'damaged', dir: 'phone-1' })
  })

  it('does not serve a page whose files differ from its manifest, brotli copies and catalogs included', async () => {
    const bytes = mobileWebBundleFiller(4096, 9)
    const extra = { path: `assets/${sha256Hex(bytes)}.js`, bytes, contentType: 'text/javascript' }
    const damage = (dir: string, path: string): void =>
      writeFileSync(join(profile, dir, path), 'damaged')

    const page = writePage('raw', 2, {}, [{ ...extra, brotli: true }])
    damage('raw', page.assets.at(-1)?.path ?? '')
    writePage('brotli', 2, {}, [{ ...extra, brotli: true }])
    damage('brotli', `${extra.path}.br`)
    damage('catalog', writePage('catalog', 2).catalogs[0]?.path ?? '')
    rmSync(join(writePage('missing', 2).root, 'index.html'))
    for (const dir of ['raw', 'brotli', 'catalog', 'missing']) {
      await point(dir)
      expect(status()).toMatchObject({ state: 'rejected', reason: 'damaged', dir })
      expect(await servedBuild()).toBe(packaged.buildId)
    }

    // The shipped build keeps only the brotli copy of what compresses.
    rmSync(join(writePage('copy-only', 2, {}, [{ ...extra, brotli: true }]).root, extra.path))
    await point('copy-only')
    expect(status()).toMatchObject({ state: 'active', dir: 'copy-only' })
  })

  it('returns to the packaged page when a file of the page goes away later', async () => {
    const page = writePage('phone-1', 2)
    await point('phone-1')
    rmSync(join(page.root, 'index.html'))
    expect(await readChunk(page.buildId, 'index.html')).toBe('mobile_web_bundle_asset_changed')
    await vi.waitFor(async () => expect(await servedBuild()).toBe(packaged.buildId))
  })

  it.each([
    ['a file', false, MOBILE_WEB_BUNDLE_CHUNK_METHOD],
    ['a brotli copy next to its file', false, MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD],
    ['a brotli copy shipped alone', true, MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD]
  ])(
    'returns to the packaged page when %s already read changes at the same length',
    async (_name, copyOnly, method) => {
      const bytes = mobileWebBundleFiller(4096, 9)
      const path = `assets/${sha256Hex(bytes)}.js`
      const page = writePage('phone-1', 2, {}, [
        { path, bytes, contentType: 'text/javascript', brotli: true }
      ])
      if (copyOnly) {
        rmSync(join(page.root, path))
      }
      await point('phone-1')
      expect(await readChunk(page.buildId, path, 0, method)).toBe('served')
      const served =
        method === MOBILE_WEB_BUNDLE_CHUNK_METHOD
          ? join(page.root, path)
          : join(page.root, `${path}.br`)
      writeFileSync(served, Buffer.alloc(readFileSync(served).byteLength, 7))
      expect(await readChunk(page.buildId, path, 0, method)).toBe('mobile_web_bundle_asset_changed')
      await vi.waitFor(async () => expect(await servedBuild()).toBe(packaged.buildId))
    }
  )

  it('answers and returns to the packaged page when a brotli copy cannot be read', async () => {
    const bytes = mobileWebBundleFiller(4096, 9)
    const path = `assets/${sha256Hex(bytes)}.js`
    const page = writePage('phone-1', 2, {}, [
      { path, bytes, contentType: 'text/javascript', brotli: true }
    ])
    await point('phone-1')
    // A folder opens like a file and fails on the first read, as a failing disk does.
    rmSync(join(page.root, `${path}.br`))
    mkdirSync(join(page.root, `${path}.br`))
    expect(await readChunk(page.buildId, path, 0, MOBILE_WEB_BUNDLE_BROTLI_RANGE_METHOD)).toBe(
      'mobile_web_bundle_asset_changed'
    )
    await vi.waitFor(async () => expect(await servedBuild()).toBe(packaged.buildId))
  })

  it('does not trust a page file because the packaged one with the same build id was good', async () => {
    expect(await readChunk(packaged.buildId, 'index.html')).toBe('served')
    const page = writePage('phone-1', 1)
    await point('phone-1')
    expect(page.buildId).toBe(packaged.buildId)
    writeFileSync(join(page.root, 'index.html'), mobileWebBundleFiller(640, 77))
    expect(await readChunk(page.buildId, 'index.html')).toBe('mobile_web_bundle_asset_changed')
  })

  it('leaves a page shipped for another main alone', async () => {
    writePage('phone-1', 2)
    await point('phone-1', 'c'.repeat(40))
    expect(await servedBuild()).toBe(packaged.buildId)
    expect(status()).toMatchObject({ state: 'built-in', reason: 'other-main', mainCommit: MAIN })
  })

  it('returns to the packaged page without a restart when the pointer goes away', async () => {
    const page = writePage('phone-1', 2)
    await point('phone-1')
    expect(await servedBuild()).toBe(page.buildId)
    rmSync(join(profile, PHONE_PAGE_POINTER))
    await overlay.check()
    expect(await servedBuild()).toBe(packaged.buildId)
    expect(status()).toMatchObject({ state: 'built-in', reason: 'none' })
  })

  it('keeps advertising the page capability through every change of the page', async () => {
    const page = writePage('phone-1', 2)
    const seen: boolean[] = []
    const look = (): void => void seen.push(hasValidBundledMobileWebBundle())
    look()
    const shipping = point('phone-1')
    look()
    await shipping
    look()
    writeFileSync(join(page.root, 'manifest.json'), 'x')
    await loadBundledMobileWebBundle()
    look()
    await overlay.check()
    look()
    rmSync(join(profile, PHONE_PAGE_POINTER))
    await overlay.check()
    look()
    expect(seen).toEqual(Array(6).fill(true))
  })

  it('refuses a pointer or a page file that leads outside the folder', async () => {
    const outside = join(scratch, 'outside')
    writeSyntheticMobileWebBundle(outside, 2, [], {}, { routes: [ROUTE] })
    symlinkSync(outside, join(profile, 'link'), 'junction')
    for (const dir of ['../outside', outside, 'link', '..', '']) {
      await point(dir)
      expect(status()).toMatchObject({ state: 'rejected', reason: 'invalid' })
      expect(await servedBuild()).toBe(packaged.buildId)
    }
    const page = writePage('phone-1', 2)
    renameSync(join(page.root, 'assets'), join(scratch, 'moved'))
    symlinkSync(join(scratch, 'moved'), join(page.root, 'assets'), 'junction')
    await point('phone-1')
    expect(status()).toMatchObject({ state: 'rejected', reason: 'damaged' })
  })

  it('refuses a page that speaks another protocol or asks for more than the packaged one', async () => {
    const other = { ...ROUTE, pathname: '/h/[hostId]/other' }
    const refused: [string, object][] = [
      ['protocol', { runtimeProtocolVersion: 3 }],
      ['protocol', { minCompatibleRuntimeProtocolVersion: 1 }],
      ['protocol', { pageVersion: 8 }],
      ['grants', { routes: [{ ...ROUTE, grants: ['navigate', 'storage'] }] }],
      ['grants', { routes: [{ ...ROUTE, grants: ['navigate', 'haptics'], optionalGrants: [] }] }],
      ['grants', { routes: [{ ...ROUTE, optionalGrants: ['haptics', 'storage'] }] }],
      ['grants', { routes: [{ ...ROUTE, canOwnHostArea: true }] }],
      ['grants', { routes: [ROUTE, other] }]
    ]
    for (const [index, [reason, fields]] of refused.entries()) {
      writePage(`phone-${index}`, 2, fields)
      await point(`phone-${index}`)
      expect(status()).toMatchObject({ state: 'rejected', reason })
      expect(await servedBuild()).toBe(packaged.buildId)
    }
    writePage('fewer', 2, { routes: [{ ...ROUTE, optionalGrants: [] }] })
    await point('fewer')
    expect(status()).toMatchObject({ state: 'active' })

    rmSync(join(packaged.root, 'manifest.json'))
    await point('fewer')
    expect(status()).toMatchObject({ state: 'rejected', reason: 'no-packaged-page' })
  })

  it('sends a phone back to the manifest when the page changes in the middle of a download', async () => {
    const first = writePage('phone-1', 2)
    const second = writePage('phone-2', 3)
    await point('phone-1')
    const script = first.assets.find((asset) => asset.path.endsWith('.js'))?.path ?? ''
    expect(await readChunk(first.buildId, script)).toBe('served')
    await point('phone-2')
    expect(await readChunk(first.buildId, script, MOBILE_WEB_BUNDLE_CHUNK_BYTES)).toBe(
      'mobile_web_bundle_build_changed'
    )
    expect(await servedBuild()).toBe(second.buildId)
  })

  it('follows the last pointer when it changes during a check', async () => {
    writePage('phone-1', 2)
    const second = writePage('phone-2', 3)
    await Promise.all([point('phone-1'), point('phone-2')])
    expect(status()).toMatchObject({ state: 'active', dir: 'phone-2' })
    expect(await servedBuild()).toBe(second.buildId)
  })

  it('holds the first answer until the page of the last run is checked', async () => {
    const page = writePage('phone-1', 2)
    const pointer = { dir: 'phone-1', pageCommit: PAGE, mainCommit: MAIN }
    writeFileSync(join(profile, PHONE_PAGE_POINTER), JSON.stringify(pointer))
    void overlay.start()
    expect(await servedBuild()).toBe(page.buildId)
  })
})
