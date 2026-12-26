// Custom build (hq-router voice): Slack voice messages Slack did not transcribe, transcribed on this Mac.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { collectHostMemory } from '../memory/host-memory'
import {
  decodeVoice,
  downloadSlackVoice,
  slackVoiceProblem,
  slackVoiceUrl,
  VOICE_SAMPLE_RATE,
  VoiceProblem,
  withVoiceFolder
} from '../slack/slack-voice-audio'
import {
  createSlackVoiceBook,
  setSlackVoiceBook,
  type SlackVoiceBook
} from '../slack/slack-voice-book'
import { getSlackReaderMetadata, loadSlackReaderToken } from '../slack/slack-reader-token-store'
import { keepOnSlackConnection, SlackApiError } from '../slack/slack-request'
import { createSpeechFileTranscriber } from '../speech/speech-file-transcriber'
import { supportsLocalSpeechRecognition } from '../speech/speech-platform-support'
import type { CustomBuildSettings } from '../../shared/custom-build-settings'
import { hqRouterOff, type HqRouterModeSettings } from '../../shared/hq-router-mode'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { hqRouterNoteOnce } from './hq-router-quiet-note'

const MEMORY_MIN_BYTES = 2 * 1024 ** 3
const MODEL_PAUSE_FIRST_MS = 30 * 60_000
const MODEL_PAUSE_MAX_MS = 12 * 60 * 60_000

type VoiceStore = {
  getSettings(): HqRouterModeSettings &
    Pick<CustomBuildSettings, 'hqRouterVoice'> & { voice?: VoiceSettings }
}

function accountNow(): string | null {
  const reader = getSlackReaderMetadata()
  return reader ? `${reader.teamId}-${reader.user.id}` : null
}

function tokenOf(account: string): string {
  let token: string | null = null
  try {
    token = accountNow() === account ? loadSlackReaderToken() : null
  } catch {
    throw new VoiceProblem('later', 'the Slack token cannot be read')
  }
  if (!token) {
    throw new VoiceProblem('later', 'another Slack account is connected')
  }
  return token
}

/** Gives every reader of Slack voice messages the words this Mac heard, one transcript file per account. */
export function startHqSlackVoice(
  store: VoiceStore,
  userData: string,
  note: ((key: string, outcome: string) => void) | undefined
): void {
  const folder = join(userData, 'hq-voice-tmp')
  const speech = createSpeechFileTranscriber(store)
  const books = new Map<string, SlackVoiceBook>()
  const enabled = (): boolean => {
    const settings = store.getSettings()
    return (
      process.platform === 'darwin' &&
      supportsLocalSpeechRecognition() &&
      settings.hqRouterVoice !== false &&
      !hqRouterOff(settings)
    )
  }

  // Why a pause of its own: a failed download starts over, and each message waiting would start it again.
  let modelPause = 0
  let modelNext = 0
  const prepareModel = async (): Promise<void> => {
    if (Date.now() < modelNext) {
      throw new VoiceProblem('later', 'the speech model is not here yet')
    }
    try {
      await speech.prepare()
      modelPause = 0
    } catch {
      modelPause = Math.min(modelPause * 2 || MODEL_PAUSE_FIRST_MS, MODEL_PAUSE_MAX_MS)
      modelNext = Date.now() + modelPause
      throw new VoiceProblem('later', 'the speech model could not be installed')
    }
  }

  const wordsOf = async (token: string, fileId: string, dropped: AbortSignal): Promise<string> => {
    // Why first: without the right to read files nothing else is worth a 740 MB download.
    await slackVoiceUrl(token, fileId)
    dropped.throwIfAborted()
    await prepareModel()
    if ((await collectHostMemory()).availableMemory < MEMORY_MIN_BYTES) {
      throw new VoiceProblem('later', 'low memory')
    }
    const samples = await withVoiceFolder(folder, async (audio, wav) => {
      // Why asked again: the model may have taken long enough for the address to change.
      await downloadSlackVoice(token, await slackVoiceUrl(token, fileId), audio, dropped)
      return decodeVoice(audio, wav, dropped)
    })
    return speech.transcribe(samples, VOICE_SAMPLE_RATE, dropped)
  }

  /** From the address to the saved words on one connection: a reader removed on the way leaves none of it. */
  const transcribe = async (
    account: string,
    fileId: string,
    heard: (words: string) => void
  ): Promise<void> => {
    const token = tokenOf(account)
    try {
      await keepOnSlackConnection(token, (dropped) => wordsOf(token, fileId, dropped), heard)
    } catch (error) {
      throw error instanceof SlackApiError ? slackVoiceProblem(error) : error
    }
  }

  // One at a time over all accounts: they share the folder and the engine. A crash may have left audio.
  let last: Promise<unknown> = rm(folder, { recursive: true, force: true }).catch(() => undefined)
  const inTurn = (run: () => Promise<void>): Promise<void> => {
    const next = last.then(run)
    last = next.catch(() => undefined)
    return next
  }

  const open = (account: string): SlackVoiceBook => {
    let timer: NodeJS.Timeout | undefined
    const said = {}
    return createSlackVoiceBook({
      path: join(userData, `hq-voice-transcripts-${account}.json`),
      enabled: () => enabled() && accountNow() === account,
      transcribe: (fileId, heard) => inTurn(() => transcribe(account, fileId, heard)),
      note: (key, outcome) => hqRouterNoteOnce(said, key, outcome, note),
      now: Date.now,
      wake: (ms, run) => {
        clearTimeout(timer)
        timer = setTimeout(run, ms)
        timer.unref()
      }
    })
  }

  setSlackVoiceBook(() => {
    const account = accountNow()
    if (!account) {
      return null
    }
    const book = books.get(account) ?? open(account)
    books.set(account, book)
    return book
  })
}
