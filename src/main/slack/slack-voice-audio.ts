import { chmod, mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { getMainHttpClient } from '../network/http-client'
import {
  asSlackRecord,
  isSlackAuthError,
  SLACK_TOKEN_DROPPED,
  SlackApiError,
  slackRequest
} from './slack-request'

export const VOICE_SAMPLE_RATE = 16_000
export const VOICE_MAX_SECONDS = 10 * 60
export const VOICE_MAX_BYTES = 25 * 1024 * 1024

const AUDIO_HOST = 'files.slack.com'
const DOWNLOAD_TIMEOUT_MS = 60_000
const DECODE_TIMEOUT_MS = 60_000
// 16-bit mono plus room for the header.
const WAV_MAX_BYTES = VOICE_MAX_SECONDS * VOICE_SAMPLE_RATE * 2 + 64 * 1024

/** `later`: nothing is wrong with the file, so it is asked again without counting a try.
 *  `never`: another try cannot help. The message goes to the router log: no words, no names. */
export class VoiceProblem extends Error {
  constructor(
    readonly kind: 'later' | 'retry' | 'never',
    reason: string
  ) {
    super(reason)
    this.name = 'VoiceProblem'
  }
}

const GONE = new Set(['file_not_found', 'file_deleted', 'not_visible'])

export function slackVoiceProblem(error: unknown): VoiceProblem {
  if (error instanceof VoiceProblem) {
    return error
  }
  if (!(error instanceof SlackApiError)) {
    return new VoiceProblem('later', 'Slack is out of reach')
  }
  if (error.code === SLACK_TOKEN_DROPPED) {
    return new VoiceProblem('later', 'Slack was disconnected')
  }
  if (error.code === 'missing_scope') {
    return new VoiceProblem('later', 'the Slack token has no files:read')
  }
  if (isSlackAuthError(error)) {
    return new VoiceProblem('later', 'Slack rejected the token')
  }
  return GONE.has(error.code)
    ? new VoiceProblem('never', 'Slack no longer has the file')
    : new VoiceProblem('later', `Slack answered ${error.code}`)
}

/** Where the audio is, asked from Slack itself: a search result may hold an old or cut file. */
export async function slackVoiceUrl(token: string, fileId: string): Promise<string> {
  let file: Record<string, unknown>
  try {
    file = asSlackRecord((await slackRequest(token, 'files.info', { file: fileId })).file)
  } catch (error) {
    throw slackVoiceProblem(error)
  }
  if (Number(file.size) > VOICE_MAX_BYTES || Number(file.duration_ms) > VOICE_MAX_SECONDS * 1000) {
    throw new VoiceProblem('never', 'the recording is too long')
  }
  const url = file.url_private_download ?? file.url_private
  if (typeof url !== 'string' || !isSlackAudioUrl(url)) {
    throw new VoiceProblem('never', 'the file is not kept by Slack')
  }
  return url
}

function isSlackAudioUrl(value: string): boolean {
  if (!URL.canParse(value)) {
    return false
  }
  const url = new URL(value)
  return url.protocol === 'https:' && url.host === AUDIO_HOST && !url.username && !url.password
}

/** `dropped`: the end of the connection its address was asked on; from then on nothing is read. */
export async function downloadSlackVoice(
  token: string,
  url: string,
  path: string,
  dropped: AbortSignal
): Promise<void> {
  if (!isSlackAudioUrl(url)) {
    throw new VoiceProblem('never', 'the file is not kept by Slack')
  }
  dropped.throwIfAborted()
  const signal = AbortSignal.any([dropped, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)])
  let response: Response
  try {
    response = await getMainHttpClient().fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      // Why: a followed redirect would carry the token to wherever it points.
      redirect: 'manual',
      signal
    })
  } catch {
    throw new VoiceProblem('later', 'the audio could not be downloaded')
  }
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok || !response.body || type.startsWith('text/html')) {
    await response.body?.cancel().catch(() => undefined)
    // Why: Slack answers a token without the right with a redirect to its sign-in page, or the page itself.
    const busy = response.status === 429 || response.status >= 500
    throw new VoiceProblem(
      busy ? 'later' : 'retry',
      `Slack did not give the audio (http ${response.status})`
    )
  }
  const file = await open(path, 'wx', 0o600)
  const reader = response.body.getReader()
  // Why by hand: whether an abort still ends a body whose headers came depends on the HTTP client.
  const stop = (): void => void reader.cancel().catch(() => undefined)
  signal.addEventListener('abort', stop, { once: true })
  try {
    let bytes = 0
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) {
        break
      }
      bytes += value.byteLength
      if (bytes > VOICE_MAX_BYTES) {
        throw new VoiceProblem('never', 'the recording is too long')
      }
      await file.writeFile(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error instanceof VoiceProblem
      ? error
      : new VoiceProblem('later', 'the audio could not be downloaded')
  } finally {
    signal.removeEventListener('abort', stop)
    await file.close()
  }
}

/** 16 kHz mono samples of a 16-bit WAV file. */
export function readWavSamples(wav: Buffer): Float32Array {
  let at = 12
  while (at + 8 <= wav.length) {
    const size = wav.readUInt32LE(at + 4)
    if (wav.toString('latin1', at, at + 4) === 'data') {
      const count = Math.floor(Math.min(size, wav.length - at - 8) / 2)
      const samples = new Float32Array(count)
      for (let i = 0; i < count; i += 1) {
        samples[i] = wav.readInt16LE(at + 8 + i * 2) / 32768
      }
      return samples
    }
    at += 8 + size + (size % 2)
  }
  throw new VoiceProblem('never', 'the audio could not be read')
}

/** macOS's own converter reads what Slack's apps record. */
export async function decodeVoice(
  path: string,
  wavPath: string,
  dropped: AbortSignal
): Promise<Float32Array> {
  const result = await runProcess({
    program: '/usr/bin/afconvert',
    args: ['-f', 'WAVE', '-d', `LEI16@${VOICE_SAMPLE_RATE}`, '-c', '1', path, wavPath],
    timeoutMs: DECODE_TIMEOUT_MS,
    signal: dropped
  }).catch(() => null)
  if (result?.code !== 0) {
    throw new VoiceProblem('retry', 'the audio could not be read')
  }
  if ((await stat(wavPath)).size > WAV_MAX_BYTES) {
    throw new VoiceProblem('never', 'the recording is too long')
  }
  return readWavSamples(await readFile(wavPath))
}

/** Runs with an empty private folder that is gone afterwards; also clears what a crash left in it. */
export async function withVoiceFolder<T>(
  folder: string,
  run: (audio: string, wav: string) => Promise<T>
): Promise<T> {
  const clear = () => rm(folder, { recursive: true, force: true })
  await clear()
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await chmod(folder, 0o700)
    return await run(join(folder, 'voice'), join(folder, 'voice.wav'))
  } finally {
    await clear()
  }
}
