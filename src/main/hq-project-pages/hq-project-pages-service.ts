// Custom build (hq): what HQ's tabs read from the Mac — the configured HQ folder's project pages,
// its markdown pages, the all-projects diagram, one project's own diagram, the reviews waiting on
// the user, and the git state of workspaces whose agents went quiet. Desktop IPC and the paired
// web client's runtime RPC call this one service.
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import type {
  HqProjectDiagramResult,
  HqProjectMapResult,
  HqProjectPagesResult,
  HqReviewsResult,
  HqWorktreeGitStates,
  HqWikiPageResult,
  HqWikiTreeResult
} from '../../shared/hq-project-pages'
import {
  HQ_CLIENT_WRITABLE_SETTING_KEYS,
  type HqClientSettings,
  type HqClientSettingsUpdate
} from '../../shared/hq-client-settings'
import { runProcess } from '@orca/process-host'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../git/command-runner/hosted-cli/glab-exec-file'
import { getGlabKnownHosts } from '../gitlab/projects/gitlab-known-host-probe'
import { listHqReviews } from '../hq-today/hq-reviews'
import { createHqWorktreeGitStateReader } from '../hq-today/hq-worktree-git-state'
import { ensureHqProjectMap } from '../hq-project-map/hq-project-map'
import { readHqProjectDiagram } from './hq-project-diagram'
import { listHqProjectPages } from './hq-project-pages'
import { listHqWikiEntries, readHqWikiPage } from './hq-wiki-files'
import { listHqReports } from '../hq-today/hq-reports'
import type { HqReportsResult } from '../../shared/hq-reports'
import { draftHqTaskQuestions } from '../hq-today/hq-task-questions'
import type { HqTaskQuestionsResult } from '../../shared/hq-triage'
import type {
  HqVoiceIdeaResult,
  HqVoiceRewriteMode,
  HqVoiceRewriteResult,
  HqVoiceTaskResult
} from '../../shared/hq-voice-prompts'
import {
  createHqVoiceTask,
  rewriteHqVoiceText,
  saveHqIdea
} from '../hq-today/hq-voice-prompts-service'
import type { HqSlackScoutCreateResult } from '../../shared/hq-slack-scout'
import { createHqSlackScoutTask } from '../hq-today/hq-slack-scout'
import {
  createHqSlackRecordService,
  type HqSlackRecordService
} from '../hq-today/hq-slack-record-service'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import {
  createHqClickUpReplyService,
  type HqClickUpReplyService
} from '../hq-today/hq-clickup-reply-service'

const MAP_TIMEOUT_MS = 120_000
// Why: Today re-mounts often; reviews move slowly and gh/glab calls cost rate limit.
const REVIEWS_TTL_MS = 120_000

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Where `npx skills add tt-a1i/archify -g` puts the CLI; ARCHIFY_BIN overrides, as in Strata. */
function findArchify(): string | null {
  const candidates = [
    process.env.ARCHIFY_BIN,
    join(homedir(), '.claude', 'skills', 'archify', 'bin', 'archify.mjs'),
    join(homedir(), '.agents', 'skills', 'archify', 'bin', 'archify.mjs')
  ]
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null
}

export type HqProjectPagesService = {
  list(): Promise<HqProjectPagesResult>
  wikiTree(): Promise<HqWikiTreeResult>
  wikiPage(path: unknown): Promise<HqWikiPageResult>
  /** Custom build (hq-reports). */
  reports(): Promise<HqReportsResult>
  projectDiagram(repoId: unknown): Promise<HqProjectDiagramResult>
  reviews(refresh: unknown): Promise<HqReviewsResult>
  gitState(paths: unknown): Promise<HqWorktreeGitStates>
  map(): Promise<HqProjectMapResult>
  settings(): HqClientSettings
  updateSettings(update: HqClientSettingsUpdate): HqClientSettings
  /** Custom build (hq-task-questions): a draft of questions to a task's author; nothing is sent. */
  draftTaskQuestions(task: {
    identifier: string
    title: string
    description: string
  }): Promise<HqTaskQuestionsResult>
  createSlackDraftTask(draft: {
    id: string
    title: string
    description: string
  }): Promise<HqSlackScoutCreateResult>
  /** Custom build (hq-voice-prompts): a dictation rewritten, an idea filed, a dictated task created. */
  voiceRewrite(request: { mode: HqVoiceRewriteMode; text: string }): Promise<HqVoiceRewriteResult>
  saveIdea(text: string): Promise<HqVoiceIdeaResult>
  createVoiceTask(text: string): Promise<HqVoiceTaskResult>
} & HqClickUpReplyService &
  HqSlackRecordService

export type HqProjectPagesStore = Pick<
  Store,
  'getSettings' | 'updateSettings' | 'getRepo' | 'getProjectGroups'
>

export function createHqProjectPagesService(
  store: HqProjectPagesStore,
  getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined = () => undefined
): HqProjectPagesService {
  const hqPath = (): string | null => store.getSettings().hqPath ?? null
  let mapInFlight: Promise<HqProjectMapResult> | null = null
  let reviews: { at: number; result: Promise<HqReviewsResult> } | null = null
  const readGitStates = createHqWorktreeGitStateReader({
    status: async (path) =>
      (await gitExecFileAsync(['status', '--porcelain', '-b'], { cwd: path })).stdout,
    now: Date.now
  })

  const slackRecords = createHqSlackRecordService(hqPath)

  const clickUpReplies = createHqClickUpReplyService({
    hqPath,
    settings: () => store.getSettings(),
    getAgentEnvResolvers
  })

  const settings = (): HqClientSettings => {
    const current = store.getSettings()
    return {
      hqPath: current.hqPath ?? null,
      hqProjectClickUpLists: current.hqProjectClickUpLists ?? {},
      hqDeferredAfterMinutes: current.hqDeferredAfterMinutes,
      hqDeferredDismissed: current.hqDeferredDismissed ?? {},
      hqTriageDecisions: current.hqTriageDecisions ?? {},
      hqChatsView: current.hqChatsView,
      hqKeptProjectIds: current.hqKeptProjectIds ?? [],
      hqMarkedChatKeys: current.hqMarkedChatKeys ?? [],
      hqVoicePromptsEnabled: current.hqVoicePromptsEnabled === true,
      hqPinnedSeenAt: current.hqPinnedSeenAt ?? {},
      hqPlusPalette: current.hqPlusPalette,
      hqPlusDecor: current.hqPlusDecor
    }
  }

  return {
    settings,

    draftTaskQuestions(task) {
      return draftHqTaskQuestions(task, {
        settings: store.getSettings(),
        cwd: hqPath() ?? homedir(),
        getAgentEnvResolvers
      })
    },

    voiceRewrite(request) {
      return rewriteHqVoiceText(request, hqPath(), {
        settings: store.getSettings(),
        cwd: hqPath() ?? homedir(),
        getAgentEnvResolvers
      })
    },
    saveIdea: (text) => saveHqIdea(text, hqPath()),
    createVoiceTask: (text) => createHqVoiceTask(text, hqPath()),

    ...slackRecords,
    ...clickUpReplies,

    async createSlackDraftTask(draft) {
      const hq = hqPath()
      if (!hq) {
        return { ok: false, error: 'No HQ folder is set.' }
      }
      try {
        return await createHqSlackScoutTask(hq, draft)
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    updateSettings(update) {
      const allowed = Object.fromEntries(
        HQ_CLIENT_WRITABLE_SETTING_KEYS.filter((key) => update[key] !== undefined).map((key) => [
          key,
          update[key]
        ])
      )
      if (Object.keys(allowed).length > 0) {
        // Why notify: the desktop's HQ shows what the phone closed or linked without a reload.
        store.updateSettings(allowed, { notifyListeners: true })
      }
      return settings()
    },

    async list() {
      const hq = hqPath()
      if (!hq) {
        return { ok: true, pages: [] }
      }
      try {
        return { ok: true, pages: await listHqProjectPages(hq) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    async wikiTree() {
      const hq = hqPath()
      if (!hq) {
        return { ok: true, entries: [] }
      }
      try {
        return { ok: true, entries: await listHqWikiEntries(hq) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    async reports() {
      const hq = hqPath()
      if (!hq) {
        return { ok: true, reports: [] }
      }
      try {
        return { ok: true, reports: await listHqReports(hq) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    async wikiPage(path) {
      const hq = hqPath()
      if (!hq || typeof path !== 'string') {
        return { ok: false, error: 'No HQ folder is set.' }
      }
      try {
        return { ok: true, markdown: await readHqWikiPage(hq, path) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    projectDiagram(repoId) {
      return readHqProjectDiagram(typeof repoId === 'string' ? store.getRepo(repoId) : undefined)
    },

    reviews(refresh) {
      if (!reviews || refresh === true || Date.now() - reviews.at > REVIEWS_TTL_MS) {
        const result = listHqReviews({
          gh: async (args) => (await ghExecFileAsync(args)).stdout,
          glab: async (args) => (await glabExecFileAsync(args)).stdout,
          gitlabHosts: () => getGlabKnownHosts()
        })
        reviews = { at: Date.now(), result }
        // Why: a failed read must not be served from cache for two minutes.
        void result.catch(() => {
          reviews = null
        })
      }
      return reviews.result
    },

    gitState(paths) {
      // Why: read-only status of local checkouts; remote workspaces are never passed here.
      return readGitStates(
        Array.isArray(paths)
          ? paths.filter((path): path is string => typeof path === 'string' && isAbsolute(path))
          : []
      )
    },

    map() {
      // Why: tabs re-mount; one render serves every request that arrives while it runs.
      mapInFlight ??= ensureHqProjectMap({
        hqPath,
        groupOrder: () =>
          [...store.getProjectGroups()]
            .sort((a, b) => a.tabOrder - b.tabOrder || a.name.localeCompare(b.name))
            .map((group) => group.name),
        archifyPath: findArchify,
        run: async (program, args, cwd) => {
          const result = await runProcess(
            program === 'node'
              ? {
                  // Why: Electron runs as plain Node here, so archify needs no Node install of its own.
                  program: process.execPath,
                  args,
                  cwd,
                  env: {
                    ...process.env,
                    ELECTRON_RUN_AS_NODE: '1',
                    ARCHIFY_UPDATE_CHECK_DISABLED: '1'
                  },
                  timeoutMs: MAP_TIMEOUT_MS
                }
              : { program: 'git', args, cwd, timeoutMs: MAP_TIMEOUT_MS }
          )
          return { code: result.code, stdout: result.stdout, stderr: result.stderr }
        },
        readText: async (path) => readFile(path, 'utf8').catch(() => null),
        writeText: async (path, text) => {
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, text)
        },
        makeScratchDir: async () => {
          const dir = await mkdtemp(join(tmpdir(), 'orca-hq-map-'))
          return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) }
        },
        log: (message) => console.log('[hq-map]', message)
      })
        .catch((error: unknown) => ({
          ok: false as const,
          reason: 'failed' as const,
          error: errorText(error)
        }))
        .finally(() => {
          mapInFlight = null
        })
      return mapInFlight
    }
  }
}

let provided: HqProjectPagesService | null = null

/** The running app's service, for callers outside the IPC registration (the runtime RPC). */
export function provideHqProjectPagesService(service: HqProjectPagesService | null): void {
  provided = service
}

export function getHqProjectPagesService(): HqProjectPagesService | null {
  return provided
}
