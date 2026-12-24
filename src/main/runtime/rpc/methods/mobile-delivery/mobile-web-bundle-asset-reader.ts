import { createHash } from 'node:crypto'
import { open, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream'
import { promisify } from 'node:util'
import { brotliDecompress, createBrotliDecompress } from 'node:zlib'
import { readFileHandleBytes } from '../../../../filesystem/local-file-io/local-regular-file-read'
import {
  mobileWebBundleBrotliPath,
  type MobileWebBundleAsset
} from '../../../../../shared/mobile-web-bundle/manifest-contract'

const brotliDecompressAsync = promisify(brotliDecompress)

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

// Include content-hash buildId so live dev rebuilds cannot reuse verdicts for previous bytes, and the root: two installs of one build are two sets of files.
const verdicts = new Map<string, { fileState: string; matches: Promise<boolean> }>()

/** Tests own the process, so they own the cache; nothing in the app may call this. */
export function resetMobileWebBundleAssetVerdictsForTests(): void {
  verdicts.clear()
}

/** Changes with any rewrite of the file, so a verdict never outlives the bytes it was given for. */
async function readFileState(path: string): Promise<string> {
  try {
    const { size, mtimeMs, ctimeMs, ino } = await stat(path)
    return `${size} ${mtimeMs} ${ctimeMs} ${ino}`
  } catch (error) {
    if (isEnoent(error)) {
      return 'missing'
    }
    throw error
  }
}

/** Cache one passing hash verdict per served file, the asset or its brotli copy; store the pending promise before await so concurrent readers share the hash. */
export async function verifyMobileWebBundleAsset(
  root: string,
  buildId: string,
  asset: MobileWebBundleAsset,
  servedPath: string = asset.path
): Promise<boolean> {
  const copyPath = mobileWebBundleBrotliPath(asset.path)
  let fileState = await readFileState(join(root, servedPath))
  if (fileState === 'missing' && asset.brotliByteLength !== undefined) {
    fileState = `copy ${await readFileState(join(root, copyPath))}`
  }
  const key = `${root} ${buildId} ${servedPath}`
  const cached = verdicts.get(key)
  if (cached?.fileState === fileState) {
    return cached.matches
  }
  const matches =
    servedPath === copyPath
      ? hashBrotliAsset(root, asset).then((hash) => hash === asset.sha256)
      : hashAsset(root, asset)
  const verdict = { fileState, matches }
  const forget = (): void => {
    if (verdicts.get(key) === verdict) {
      verdicts.delete(key)
    }
  }
  // Keep only a match: a package install may still be writing this build's files, and a failed read proves nothing.
  void matches.then((isMatch) => {
    if (!isMatch) {
      forget()
    }
  }, forget)
  verdicts.set(key, verdict)
  return matches
}

async function hashAsset(root: string, asset: MobileWebBundleAsset): Promise<boolean> {
  try {
    return (await hashBundleFile(join(root, asset.path))) === asset.sha256
  } catch (error) {
    if (isEnoent(error) && asset.brotliByteLength !== undefined) {
      return (await hashBrotliAsset(root, asset)) === asset.sha256
    }
    throw error
  }
}

export async function hashBundleFile(path: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const hash = createHash('sha256')
    // Stream assets (up to 10 MiB) to bound main-process memory.
    for await (const block of handle.createReadStream({ autoClose: false })) {
      hash.update(block)
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

/** Hash of the raw bytes the asset's brotli copy unpacks to. */
export async function hashBrotliAsset(
  root: string,
  asset: Pick<MobileWebBundleAsset, 'path'>
): Promise<string> {
  const handle = await open(join(root, mobileWebBundleBrotliPath(asset.path)), 'r')
  try {
    const hash = createHash('sha256')
    const inflated = createBrotliDecompress()
    // Unlike pipe(), pipeline hands a failed read to the loop below; the callback only marks the error handled.
    pipeline(handle.createReadStream({ autoClose: false }), inflated, () => {})
    for await (const block of inflated) {
      hash.update(block)
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

/** Fill a manifest-bounded window; early EOF means asset-changed, never a short page. Packaged bundles are unpacked, so positional reads need no file cache (#27976). */
export async function readMobileWebBundleAssetWindow(
  root: string,
  asset: Pick<MobileWebBundleAsset, 'path' | 'byteLength' | 'brotliByteLength'>,
  offset: number,
  length: number
): Promise<Buffer> {
  const wanted = Math.min(length, Math.max(0, asset.byteLength - offset))
  if (wanted === 0) {
    return Buffer.alloc(0)
  }
  // Use only the exact manifest member; its schema rejects absolute paths, backslashes and traversal.
  let handle
  try {
    handle = await open(join(root, asset.path), 'r')
  } catch (error) {
    if (isEnoent(error) && asset.brotliByteLength !== undefined) {
      const compressed = await readFile(join(root, mobileWebBundleBrotliPath(asset.path)))
      const inflated = await brotliDecompressAsync(compressed)
      if (inflated.byteLength < offset + wanted) {
        throw new Error(
          `short inflated read of ${asset.path}: ${String(inflated.byteLength)} of ${String(offset + wanted)} bytes`
        )
      }
      return inflated.subarray(offset, offset + wanted)
    }
    throw error
  }
  try {
    const bytes = await readFileHandleBytes(handle, offset, wanted)
    if (bytes.length !== wanted) {
      throw new Error(
        `short read of ${asset.path}: ${String(bytes.length)} of ${String(wanted)} bytes at ${String(offset)}`
      )
    }
    return bytes
  } finally {
    await handle.close()
  }
}
