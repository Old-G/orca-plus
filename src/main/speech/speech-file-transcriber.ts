import { statfs } from 'node:fs/promises'
import { appendDictationText } from '../../shared/speech/dictation/dictation-transcript-spacing'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { getCatalogModel, isLocalSpeechModel } from './model-catalog'
import type { GgufSpeechModelId } from './speech-model-gguf-downloads'
import {
  createSeparateSttService,
  ensureSpeechServiceFactories,
  getSpeechModelManager
} from './speech-runtime-service'
import type { SttService } from './stt-service'

// Why fixed: the owner's dictation may be set to a cloud model, and a recording must stay on this computer.
export const FILE_SPEECH_MODEL: GgufSpeechModelId = 'parakeet-tdt-0.6b-v3-int8'

const OWNER = 'recording'
const IDLE_UNLOAD_MS = 60_000
/** Beside the recording's own length three times over: a busy computer hears slower than real time. */
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000
const FEED_SECONDS = 30

type SpeechSettingsStore = { getSettings(): { voice?: VoiceSettings } }

export type SpeechFileTranscriber = {
  /** Downloads the model when this computer has none; rejects when it could not. */
  prepare(): Promise<void>
  /** Rejects as soon as `signal` aborts, and the engine drops the recording. */
  transcribe(samples: Float32Array, sampleRate: number, signal: AbortSignal): Promise<string>
}

/** Turns whole recordings into text with an on-device model in its own process, apart from dictation. */
export function createSpeechFileTranscriber(store: SpeechSettingsStore): SpeechFileTranscriber {
  let service: SttService | null = null
  return {
    prepare: async () => {
      const manifest = getCatalogModel(FILE_SPEECH_MODEL)
      if (!manifest || !isLocalSpeechModel(manifest)) {
        throw new Error('speech_model_not_local')
      }
      await ensureSpeechServiceFactories()
      const models = getSpeechModelManager(store)
      if ((await models.getModelState(FILE_SPEECH_MODEL)).status !== 'ready') {
        const disk = await statfs(models.getModelsDir())
        if (disk.bavail * disk.bsize < (manifest.sizeBytes ?? 0) * 2) {
          throw new Error('speech_model_no_space')
        }
        await models.downloadModel(FILE_SPEECH_MODEL)
      }
      if ((await models.getModelState(FILE_SPEECH_MODEL)).status !== 'ready') {
        throw new Error('speech_model_not_ready')
      }
    },
    transcribe: async (samples, sampleRate, signal) => {
      signal.throwIfAborted()
      if (!service) {
        service = createSeparateSttService(store)
        service.setIdleUnloadDelay(IDLE_UNLOAD_MS)
      }
      return transcribeWith(service, samples, sampleRate, signal)
    }
  }
}

async function transcribeWith(
  service: SttService,
  samples: Float32Array,
  sampleRate: number,
  signal: AbortSignal
): Promise<string> {
  const failed = Promise.withResolvers<never>()
  failed.promise.catch(() => undefined)
  const timer = setTimeout(
    () => failed.reject(new Error('speech_timed_out')),
    TRANSCRIBE_TIMEOUT_MS + (samples.length / sampleRate) * 3000
  )
  const stop = (): void => failed.reject(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  let text = ''
  const run = async (): Promise<string> => {
    await service.startDictation(
      FILE_SPEECH_MODEL,
      (event) => {
        if (event.type === 'final') {
          text = appendDictationText(text, event.text ?? '')
        } else if (event.type === 'error') {
          failed.reject(new Error('speech_engine_failed'))
        }
      },
      [],
      OWNER,
      { removeFillerWords: false }
    )
    const step = FEED_SECONDS * sampleRate
    for (let at = 0; at < samples.length; at += step) {
      service.feedAudio(samples.subarray(at, at + step), sampleRate, OWNER)
    }
    await service.stopDictation(OWNER)
    return text.trim()
  }
  try {
    return await Promise.race([run(), failed.promise])
  } catch (error) {
    await service.stopDictation(OWNER, { discard: true })
    await service.unloadIdleModel()
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
