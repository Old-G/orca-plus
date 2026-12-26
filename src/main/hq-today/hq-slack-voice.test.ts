import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as SlackRequestModule from '../slack/slack-request'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'

const mac = vi.hoisted(() => ({
  request: vi.fn(),
  free: 8 * 1024 ** 3,
  reader: { teamId: 'T1', user: { id: 'UOWNER' } },
  decoded: 0,
  /** Set: the converter runs until it is stopped. */
  decoding: null as (() => void) | null,
  stopped: 0
}))

vi.mock('../slack/slack-request', async (importOriginal) => ({
  ...(await importOriginal<typeof SlackRequestModule>()),
  slackRequest: mac.request
}))
vi.mock('../slack/slack-reader-token-store', () => ({
  getSlackReaderMetadata: () => mac.reader,
  loadSlackReaderToken: () => 'test-token'
}))
vi.mock('../memory/host-memory', () => ({
  collectHostMemory: async () => ({ availableMemory: mac.free })
}))
// afconvert is macOS's own; everything around it is real.
vi.mock('@orca/process-host', () => ({
  runProcess: async ({ args, signal }: { args: string[]; signal?: AbortSignal }) => {
    mac.decoded += 1
    if (mac.decoding) {
      const stopped = new Promise((resolve) => signal?.addEventListener('abort', resolve))
      mac.decoding()
      await stopped
      mac.stopped += 1
      return { code: null }
    }
    const wav = Buffer.alloc(12 + 8 + 3200)
    wav.write('RIFF', 0, 'latin1')
    wav.write('data', 12, 'latin1')
    wav.writeUInt32LE(3200, 16)
    writeFileSync(args.at(-1) ?? '', wav)
    return { code: 0 }
  }
}))

import { setMainHttpClient } from '../network/http-client'
import { dropSlackToken, restoreSlackToken, SlackApiError } from '../slack/slack-request'
import { setSlackVoiceBook } from '../slack/slack-voice-book'
import { createSlackIntakeApi } from '../slack/slack-reader-api'
import {
  setSpeechServiceFactories,
  type SpeechServiceFactories
} from '../speech/speech-runtime-service'
import type { SttEventSink } from '../speech/stt-service'
import { pollHqSlackIntake } from './hq-slack-intake'
import { startHqSlackVoice } from './hq-slack-voice'

const NOW = 1792603600000
const TS = '1792600000.000100'
const AUDIO = 'https://files.slack.com/files-pri/T1-F1/audio_message.m4a'
const HOUR = 60 * 60_000
const platform = Object.getOwnPropertyDescriptor(process, 'platform')
const arch = Object.getOwnPropertyDescriptor(process, 'arch')

let userData: string
let hears: () => string | Promise<string>
let discarded: number
let heardWith: string[]
let downloads: string[]
let modelReady: boolean
let fetched: { url: string; redirect?: string; token: string | null }[]
let answer: () => Response
let fileInfo: () => Record<string, unknown>
let matches: unknown[]
let settings: Parameters<typeof startHqSlackVoice>[0]
let log: string[]

const audioFile = (id = 'F1') => ({
  id,
  name: 'audio_message.m4a',
  mimetype: 'audio/mp4',
  subtype: 'slack_audio'
})

const said = (files: unknown[], ts = TS) => ({
  channel: { id: 'D1' },
  ts,
  user: 'UANN',
  text: '',
  files
})

function fakeSpeech(): SpeechServiceFactories {
  const models = {
    getModelsDir: () => userData,
    getModelState: async () => ({ status: modelReady ? 'ready' : 'not-downloaded' }),
    downloadModel: async (id: string) => {
      downloads.push(id)
      if (!modelReady) {
        throw new Error('offline')
      }
    }
  }
  let sink: SttEventSink = () => undefined
  const service = {
    setIdleUnloadDelay: () => undefined,
    unloadIdleModel: async () => undefined,
    startDictation: async (model: string, next: SttEventSink) => {
      heardWith.push(model)
      sink = next
    },
    feedAudio: () => false,
    stopDictation: async (_owner: string, opts?: { discard?: boolean }) => {
      if (opts?.discard) {
        discarded += 1
        return
      }
      const heard = sink
      heard({ type: 'final', text: await hears() })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the methods a recording needs.
  return {
    createModelManager: () => models,
    createSttService: () => service
  } as unknown as SpeechServiceFactories
}

async function poll(raised = new Map<string, string | null>()): Promise<HqIntake[]> {
  const synced: PulseBellInput[][] = []
  const api = createSlackIntakeApi(
    'test-token',
    'UOWNER',
    async () => 'Ann',
    async () => false,
    null,
    () => true
  )
  await pollHqSlackIntake(
    {
      read: async (run) => run(api),
      raised: () => raised,
      localRequests: () => true,
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: Date.now
    },
    { background: true }
  )
  return (synced[0] ?? []).map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
}

const realTimeout = setTimeout

/** Lets real file reads and the fake clock both move until `done`. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 4000 && !done(); i += 1) {
    await vi.advanceTimersByTimeAsync(1)
    // Why a real millisecond: bare turns of the loop can all pass before the disk answers.
    await new Promise((resolve) => realTimeout(resolve, 1))
  }
  expect(done()).toBe(true)
}

const logged = (words: string) => () => log.some((line) => line.includes(words))
/** Tries the book has written down: the audio is gone a moment before its next try has a time. */
const triesOf = (id: string): number => {
  const saved = readFileSync(join(userData, 'hq-voice-transcripts-T1-UOWNER.json'), 'utf8')
  return JSON.parse(saved).files[id].tries
}
const leftovers = () => readdirSync(userData).filter((name) => name === 'hq-voice-tmp')

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  Object.defineProperty(process, 'arch', { value: 'arm64', configurable: true })
  userData = mkdtempSync(join(tmpdir(), 'hq-voice-'))
  hears = () => 'Please check the payment form'
  heardWith = []
  discarded = 0
  downloads = []
  modelReady = true
  fetched = []
  answer = () => new Response(new Uint8Array(64), { headers: { 'content-type': 'audio/mp4' } })
  fileInfo = () => ({ size: 64, duration_ms: 4000, url_private_download: AUDIO })
  matches = [said([audioFile()])]
  settings = { getSettings: () => ({}) }
  log = []
  mac.free = 8 * 1024 ** 3
  mac.reader = { teamId: 'T1', user: { id: 'UOWNER' } }
  mac.decoded = 0
  mac.decoding = null
  mac.stopped = 0
  mac.request.mockReset()
  mac.request.mockImplementation(async (_token: string, method: string) => {
    if (method === 'files.info') {
      return { file: fileInfo() }
    }
    return method === 'search.messages' ? { messages: { matches } } : { items: [] }
  })
  setMainHttpClient({
    fetch: async (url, init) => {
      fetched.push({
        url,
        redirect: init?.redirect,
        token: new Headers(init?.headers).get('authorization')
      })
      return answer()
    },
    proxySession: () => null
  })
  setSpeechServiceFactories(fakeSpeech())
  startHqSlackVoice({ getSettings: () => settings.getSettings() }, userData, (_key, outcome) =>
    log.push(outcome)
  )
})

afterEach(() => {
  setSlackVoiceBook(null)
  setSpeechServiceFactories(null)
  setMainHttpClient(null)
  restoreSlackToken('test-token')
  vi.useRealTimers()
  if (platform && arch) {
    Object.defineProperty(process, 'platform', platform)
    Object.defineProperty(process, 'arch', arch)
  }
  rmSync(userData, { recursive: true, force: true })
})

it('a voice message Slack did not transcribe is transcribed on the Mac and routed by its text', async () => {
  expect(await poll()).toEqual([])
  await until(logged('Mac transcription ready'))
  const [card] = await poll()
  expect(card).toMatchObject({
    ts: TS,
    text: 'Please check the payment form\n:voice_message:',
    files: []
  })
  expect(card.ownerSpoke).toBeUndefined()
  // A restart and more polls read the saved words instead of the recording.
  startHqSlackVoice(settings, userData, undefined)
  expect((await poll())[0].text).toBe(card.text)
  expect(heardWith).toHaveLength(1)
  expect(leftovers()).toEqual([])
})

it('words that come after the message left the search still raise its card, for the owner alone', async () => {
  await poll()
  matches = []
  await until(logged('Mac transcription ready'))
  vi.setSystemTime(NOW + 5 * HOUR)
  expect(await poll()).toMatchObject([
    { ts: TS, text: 'Please check the payment form\n:voice_message:', ownerSpoke: true }
  ])
  await poll()
  // Not a third time: he may have answered it since, and the search would not show that.
  expect(await poll()).toEqual([])
})

it('a voice message the Mac could not transcribe gets no router card and is tried again', async () => {
  hears = () => {
    throw new Error('engine')
  }
  await poll()
  await until(logged('will be tried again: the speech engine failed'))
  expect(await poll()).toEqual([])
  expect(leftovers()).toEqual([])
  hears = () => 'Please check the payment form'
  await vi.advanceTimersByTimeAsync(60_000)
  await until(logged('Mac transcription ready'))
  expect(await poll()).toHaveLength(1)

  // A file that keeps failing is given up after three tries.
  hears = () => {
    throw new Error('engine')
  }
  heardWith = []
  matches = [said([audioFile('F2')], '1792600300.000100')]
  await poll()
  await until(() => heardWith.length === 1)
  for (const tries of [2, 3]) {
    await until(() => triesOf('F2') === tries - 1)
    expect(leftovers()).toEqual([])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await until(() => heardWith.length === tries)
  }
  await until(logged('Mac transcription failed'))
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(heardWith).toHaveLength(3)
  expect(log.join()).not.toContain('payment')
})

it('text beside a voice message raises no half card while the words are on their way', async () => {
  const text = { ...said([]), ts: '1792599940.000100', text: 'Look at this', files: undefined }
  matches = [said([audioFile()]), text]
  const alone = { text: 'Look at this', files: [], ownerSpoke: true }
  mac.free = 0
  expect(await poll()).toMatchObject([alone])
  await until(logged('low memory'))
  const [card] = await poll()
  expect(card).toMatchObject(alone)
  expect(card.more).toBeUndefined()
  mac.free = 8 * 1024 ** 3
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await until(logged('Mac transcription ready'))
  expect(await poll()).toMatchObject([
    { text: 'Look at this\nPlease check the payment form\n:voice_message:', files: [] }
  ])
  // Out of the search by now: joined to an open card, the late words still leave it to the owner.
  matches = [text]
  expect(await poll()).toMatchObject([{ more: [TS], ownerSpoke: true }])
})

it('Slack gets a few minutes to finish its own transcript', async () => {
  const busy = { ...audioFile(), transcription: { status: 'processing' } }
  const ts = `${NOW / 1000 - 30}.000100`
  matches = [said([busy], ts)]
  expect(await poll()).toEqual([])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(mac.request.mock.calls.some(([, method]) => method === 'files.info')).toBe(false)
  matches = [
    said([{ ...busy, transcription: { status: 'complete', preview: { content: 'By Slack' } } }], ts)
  ]
  expect(await poll()).toMatchObject([{ text: 'By Slack\n:voice_message:' }])

  matches = [said([{ ...busy, id: 'F2' }], `${NOW / 1000}.000200`)]
  await poll()
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  await poll()
  await until(logged('Mac transcription ready'))
})

it('a voice message is never transcribed by a cloud service', async () => {
  settings = {
    getSettings: () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cloud choice is the point; the rest is unread.
      voice: { enabled: true, sttModel: 'gpt-4o-transcribe' } as never
    })
  }
  await poll()
  await until(logged('Mac transcription ready'))
  hears = () => {
    throw new Error('engine')
  }
  matches = [said([audioFile('F2')], '1792600300.000100')]
  await poll()
  await until(logged('the speech engine failed'))
  expect(new Set(heardWith)).toEqual(new Set(['parakeet-tdt-0.6b-v3-int8']))
  expect(new Set(fetched.map(({ url }) => new URL(url).host))).toEqual(new Set(['files.slack.com']))
})

it('the token goes to the Slack file host only, and never along a redirect', async () => {
  answer = () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })
  await poll()
  await until(logged('Slack did not give the audio (http 302)'))
  expect(fetched).toEqual([{ url: AUDIO, redirect: 'manual', token: 'Bearer test-token' }])
  expect(leftovers()).toEqual([])

  for (const [index, url] of [
    'https://evil.example/files.slack.com/a.m4a',
    'http://files.slack.com/a.m4a',
    'https://files.slack.com.evil.example/a.m4a',
    'https://files.slack.com@evil.example/a.m4a',
    'https://files.slack.com:8443/a.m4a'
  ].entries()) {
    log = []
    fileInfo = () => ({ url_private_download: url })
    matches = [said([audioFile(`X${index}`)], `179260030${index}.000100`)]
    await poll()
    await until(logged('the file is not kept by Slack'))
  }
  expect(fetched).toHaveLength(1)
})

it('a recording over the limit is neither kept nor read', async () => {
  answer = () => new Response(new Uint8Array(25 * 1024 * 1024 + 1))
  await poll()
  await until(logged('Mac transcription failed: the recording is too long'))
  expect(mac.decoded).toBe(0)
  expect(leftovers()).toEqual([])
})

it('nothing is downloaded without the right, the memory or the switch, and the wait uses up no try', async () => {
  const allowed = fileInfo
  fileInfo = () => {
    throw new SlackApiError('missing_scope', 'missing_scope')
  }
  modelReady = false
  await poll()
  await until(logged('the Slack token has no files:read'))
  expect(downloads).toEqual([])
  expect(await poll()).toEqual([])

  fileInfo = allowed
  // Why not an hour: a fast disk fits two model pauses into it, a slow one only the first.
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await until(logged('the speech model could not be installed'))
  // The pause belongs to the model, so waiting messages do not start 740 MB again and again.
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  await until(logged('the speech model is not here yet'))
  expect(downloads.length).toBe(1)

  modelReady = true
  mac.free = 1024 ** 3
  await vi.advanceTimersByTimeAsync(3 * HOUR)
  await until(logged('low memory'))
  expect(fetched).toEqual([])

  settings = { getSettings: () => ({ hqRouterVoice: false }) }
  mac.free = 8 * 1024 ** 3
  await vi.advanceTimersByTimeAsync(3 * HOUR)
  expect(fetched).toEqual([])

  settings = { getSettings: () => ({}) }
  await vi.advanceTimersByTimeAsync(3 * HOUR)
  await until(logged('Mac transcription ready'))
  expect(existsSync(join(userData, 'hq-voice-transcripts-T1-UOWNER.json'))).toBe(true)
})

it.each([
  ['stays off', false],
  ['comes back with the same token', true]
])(
  'a reader disconnected while Slack looks the recording up gets no download, when it %s',
  async (_name, back) => {
    const allowed = fileInfo
    let lookups = 0
    fileInfo = () => {
      lookups += 1
      // The second lookup is the one the download follows.
      if (lookups === 2) {
        dropSlackToken('test-token')
        if (back) {
          restoreSlackToken('test-token')
        }
      }
      return allowed()
    }
    await poll()
    await until(logged('Slack was disconnected'))
    expect(lookups).toBe(2)
    expect(fetched).toEqual([])
    expect(heardWith).toEqual([])
    expect(leftovers()).toEqual([])

    restoreSlackToken('test-token')
    await vi.advanceTimersByTimeAsync(3 * HOUR)
    await until(logged('Mac transcription ready'))
    expect(fetched).toHaveLength(1)
  }
)

const savedVoice = () => readFileSync(join(userData, 'hq-voice-transcripts-T1-UOWNER.json'), 'utf8')
const audioAnswer = (body: BodyInit) =>
  new Response(body, { headers: { 'content-type': 'audio/mp4' } })

/** Each step pulls the reader out from under itself; `cancelled` says the step was stopped, not waited out. */
const steps: [string, (pull: () => void) => { cancelled: () => boolean; heard: number }][] = [
  [
    'downloaded',
    (pull) => {
      let cancelled = false
      answer = () =>
        audioAnswer(
          new ReadableStream({
            start: (body) => body.enqueue(new Uint8Array(64)),
            // Asked for more: the first part is on disk, and the rest never comes.
            pull: () => {
              realTimeout(pull, 5)
              return new Promise(() => undefined)
            },
            cancel: () => {
              cancelled = true
            }
          })
        )
      return { cancelled: () => cancelled && mac.decoded === 0, heard: 0 }
    }
  ],
  [
    'decoded',
    (pull) => {
      mac.decoding = pull
      return { cancelled: () => mac.stopped === 1, heard: 0 }
    }
  ],
  [
    'transcribed',
    (pull) => {
      hears = () => {
        pull()
        return new Promise(() => undefined)
      }
      return { cancelled: () => discarded === 1, heard: 1 }
    }
  ],
  [
    'heard in full, its words not saved yet',
    (pull) => {
      hears = () => {
        pull()
        return 'Please check the payment form'
      }
      return { cancelled: () => true, heard: 1 }
    }
  ]
]

it.each(steps.flatMap(([step, set]) => [false, true].map((back) => ({ step, set, back }))))(
  'a reader removed while a recording is $step leaves nothing of it (same token back: $back)',
  async ({ set, back }) => {
    const { cancelled, heard } = set(() => {
      dropSlackToken('test-token')
      // The audio is private: it must be gone whether or not somebody signs in again at once.
      if (back) {
        restoreSlackToken('test-token')
      }
    })
    await poll()
    await until(logged('Slack was disconnected'))
    expect(cancelled()).toBe(true)
    expect(heardWith).toHaveLength(heard)
    expect(leftovers()).toEqual([])
    expect(savedVoice()).not.toContain('payment')
    expect(log.join()).not.toContain('Mac transcription ready')
    expect(await poll()).toEqual([])

    // The wait used up no try, and the next connection gets its own words.
    expect(triesOf('F1')).toBe(0)
    restoreSlackToken('test-token')
    mac.decoding = null
    answer = () => audioAnswer(new Uint8Array(64))
    hears = () => 'Please check the payment form'
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await until(logged('Mac transcription ready'))
    expect(await poll()).toHaveLength(1)
  }
)

it('the audio is off the disk before the speech engine starts', async () => {
  let left: string[] | null = null
  hears = () => {
    left = leftovers()
    return 'Please check the payment form'
  }
  await poll()
  await until(logged('Mac transcription ready'))
  expect(left).toEqual([])
})
