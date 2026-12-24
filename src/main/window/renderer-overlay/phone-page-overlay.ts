// Custom build (renderer-overlay): a phone page shipped into the profile is served instead of the packaged one.
// Its own pointer, so a phone change never reloads the desktop windows. No Electron here: the host passes the folder in.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  holdMobileWebBundleFor,
  loadPackagedMobileWebBundle,
  parseBundledMobileWebBundle,
  setMobileWebBundleOverlay,
  type BundledMobileWebBundle
} from '../../runtime/rpc/methods/mobile-delivery/bundled-mobile-web-bundle'
import {
  hashBrotliAsset,
  hashBundleFile
} from '../../runtime/rpc/methods/mobile-delivery/mobile-web-bundle-asset-reader'
import {
  mobileWebBundleBrotliPath,
  type MobileWebBundleAsset,
  type MobileWebBundleManifest
} from '../../../shared/mobile-web-bundle/manifest-contract'

type MobileWebBundleRoute = MobileWebBundleManifest['routes'][number]

export const PHONE_PAGE_POINTER = 'phone.json'
export const PHONE_PAGE_STATUS = 'phone-status.json'

const COMMIT = /^[0-9a-f]{40}$/

type PhonePagePointer = { dir: string; pageCommit: string }
type PhonePageStatus =
  | { state: 'built-in'; reason: 'none' | 'other-main' }
  | ({
      state: 'rejected'
      reason: 'invalid' | 'damaged' | 'no-packaged-page' | 'protocol' | 'grants'
    } & Partial<PhonePagePointer>)
  | ({ state: 'active'; buildId: string } & PhonePagePointer)
type PhonePageChoice = {
  status: PhonePageStatus
  page?: { bundle: BundledMobileWebBundle; rawManifest: Buffer }
}

function readPointer(root: string, mainCommit: string): PhonePagePointer | PhonePageStatus {
  let pointer: { dir?: unknown; pageCommit?: unknown; mainCommit?: unknown } | null
  try {
    pointer = JSON.parse(readFileSync(join(root, PHONE_PAGE_POINTER), 'utf8'))
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return missing
      ? { state: 'built-in', reason: 'none' }
      : { state: 'rejected', reason: 'invalid' }
  }
  const { dir, pageCommit, mainCommit: builtFor } = pointer ?? {}
  if (
    typeof dir !== 'string' ||
    !/^[\w-]+$/.test(dir) ||
    typeof pageCommit !== 'string' ||
    !COMMIT.test(pageCommit)
  ) {
    return { state: 'rejected', reason: 'invalid' }
  }
  if (!COMMIT.test(mainCommit) || builtFor !== mainCommit) {
    return { state: 'built-in', reason: 'other-main' }
  }
  return { dir, pageCommit }
}

/** A regular file of exactly this size, reached without a symlink anywhere below the page folder. */
async function isPlainFile(dir: string, path: string, byteLength?: number): Promise<boolean> {
  const file = join(dir, path)
  const stat = await lstat(file)
  return (
    stat.isFile() &&
    (byteLength === undefined || stat.size === byteLength) &&
    (await realpath(file)) === file
  )
}

async function assetIsIntact(dir: string, asset: MobileWebBundleAsset): Promise<boolean> {
  const { path, sha256, byteLength, brotliByteLength } = asset
  if (brotliByteLength !== undefined) {
    // Phones get the copy's bytes as they are, so the copy is checked too.
    const copyIsIntact =
      (await isPlainFile(dir, mobileWebBundleBrotliPath(path), brotliByteLength)) &&
      (await hashBrotliAsset(dir, asset)) === sha256
    const raw = await lstat(join(dir, path)).catch(() => null)
    if (!copyIsIntact || !raw) {
      return copyIsIntact
    }
  }
  return (
    (await isPlainFile(dir, path, byteLength)) && (await hashBundleFile(join(dir, path))) === sha256
  )
}

async function filesAreIntact(dir: string, manifest: MobileWebBundleManifest): Promise<boolean> {
  for (const asset of manifest.assets) {
    if (!(await assetIsIntact(dir, asset))) {
      return false
    }
  }
  for (const { path, byteLength, sha256 } of manifest.catalogs ?? []) {
    if (
      !(await isPlainFile(dir, path, byteLength)) ||
      (await hashBundleFile(join(dir, path))) !== sha256
    ) {
      return false
    }
  }
  return true
}

/** Installed phone shells were built against the packaged page: anything beyond its route contract needs a full ship. */
function routeAsksForMore(
  route: MobileWebBundleRoute,
  packaged: readonly MobileWebBundleRoute[]
): boolean {
  const known = packaged.find((candidate) => candidate.pathname === route.pathname)
  if (!known) {
    return true
  }
  const allowed = [...known.grants, ...(known.optionalGrants ?? [])]
  return (
    !route.grants.every((grant) => known.grants.includes(grant)) ||
    !(route.optionalGrants ?? []).every((grant) => allowed.includes(grant)) ||
    (route.canOwnHostArea === true && known.canOwnHostArea !== true) ||
    (route.canOwnHostAreaAcrossLayouts === true && known.canOwnHostAreaAcrossLayouts !== true)
  )
}

function speaksSameProtocol(
  page: MobileWebBundleManifest,
  packaged: MobileWebBundleManifest
): boolean {
  return (
    page.runtimeProtocolVersion === packaged.runtimeProtocolVersion &&
    page.minCompatibleRuntimeProtocolVersion === packaged.minCompatibleRuntimeProtocolVersion &&
    page.pageVersion === packaged.pageVersion
  )
}

async function choosePhonePage(root: string, mainCommit: string): Promise<PhonePageChoice> {
  const pointer = readPointer(root, mainCommit)
  if ('state' in pointer) {
    return { status: pointer }
  }
  try {
    const dir = join(await realpath(root), pointer.dir)
    const folder = await lstat(dir).catch(() => null)
    if (!folder?.isDirectory()) {
      return { status: { state: 'rejected', reason: 'invalid', ...pointer } }
    }
    const manifestPath = join(dir, 'manifest.json')
    const rawManifest = (await isPlainFile(dir, 'manifest.json'))
      ? await readFile(manifestPath)
      : null
    const bundle =
      rawManifest && parseBundledMobileWebBundle(dir, manifestPath, rawManifest.toString('utf8'))
    if (!rawManifest || !bundle) {
      return { status: { state: 'rejected', reason: 'damaged', ...pointer } }
    }
    const packaged = await loadPackagedMobileWebBundle()
    if (!packaged) {
      return { status: { state: 'rejected', reason: 'no-packaged-page', ...pointer } }
    }
    if (!speaksSameProtocol(bundle.manifest, packaged.manifest)) {
      return { status: { state: 'rejected', reason: 'protocol', ...pointer } }
    }
    if (bundle.manifest.routes.some((route) => routeAsksForMore(route, packaged.manifest.routes))) {
      return { status: { state: 'rejected', reason: 'grants', ...pointer } }
    }
    if (!(await filesAreIntact(dir, bundle.manifest))) {
      return { status: { state: 'rejected', reason: 'damaged', ...pointer } }
    }
    return {
      status: { state: 'active', ...pointer, buildId: bundle.manifest.buildId },
      page: { bundle, rawManifest }
    }
  } catch (error) {
    console.warn('[phone-page-overlay] page not readable:', error)
    return { status: { state: 'rejected', reason: 'damaged', ...pointer } }
  }
}

/** What the ship script waits for: which page phones get, and why not the shipped one. */
function writeStatus(root: string, mainCommit: string, status: PhonePageStatus): void {
  try {
    const path = join(root, PHONE_PAGE_STATUS)
    writeFileSync(
      `${path}.tmp`,
      JSON.stringify({ ...status, mainCommit, at: new Date().toISOString() })
    )
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    console.warn('[phone-page-overlay] status not written:', error)
  }
}

export type PhonePageOverlay = {
  /** First check of a run: phones wait for it, or a restart would hand them the packaged page for a moment. */
  start: () => Promise<void>
  /** Reads the pointer again and serves what it names, or the packaged page. */
  check: () => Promise<void>
}

export function createPhonePageOverlay(root: string, mainCommit: string): PhonePageOverlay {
  let running: Promise<void> | undefined
  let pointerMoved = false

  async function run(): Promise<void> {
    let choice: PhonePageChoice
    do {
      pointerMoved = false
      choice = await choosePhonePage(root, mainCommit)
    } while (pointerMoved)
    running = undefined
    setMobileWebBundleOverlay(
      choice.page
        ? {
            ...choice.page,
            // A check already under way settles it; the next failed read asks again.
            onReadFailure: () => void (running ?? check())
          }
        : null
    )
    writeStatus(root, mainCommit, choice.status)
  }

  function check(): Promise<void> {
    pointerMoved = true
    running ??= run()
    return running
  }

  return {
    check,
    start: () => {
      const first = check()
      holdMobileWebBundleFor(first)
      return first
    }
  }
}
