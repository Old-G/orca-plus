// Custom build (hq-autonomy): how far an agent may go in a project without the owner — HQ's
// autonomy.yaml, which the owner edits by hand. Production is never touched without a «да».
import { parse as parseYaml } from 'yaml'

export const HQ_AUTONOMY_LEVELS = [0, 1, 2, 3] as const

export type HqAutonomyLevel = (typeof HQ_AUTONOMY_LEVELS)[number]

export const HQ_AUTONOMY_FILE = 'autonomy.yaml'

/** Used when the file or its `default` is missing. */
export const HQ_AUTONOMY_FALLBACK: HqAutonomyLevel = 1

export type HqAutonomyConfig = {
  defaultLevel: HqAutonomyLevel
  /** By HQ project slug. */
  projects: Record<string, HqAutonomyLevel>
  /**
   * Custom build (hq-codex-fix-ship-all, owner 05.12): what a Codex fixing chat may do, read by a strict YAML
   * reader — `codex_fix: N` for projects not listed. Null when the file is not valid YAML of this shape; a
   * fixing chat then gets no more than level 1 (Codex 05.12: a line read one way by the line reader and
   * another way by YAML must never grant a fixing chat merge and deploy).
   */
  codexFix: {
    level: HqAutonomyLevel | null
    defaultLevel: HqAutonomyLevel | null
    projects: Record<string, HqAutonomyLevel>
  } | null
}

function readLevel(value: string): HqAutonomyLevel | null {
  return HQ_AUTONOMY_LEVELS.find((level) => String(level) === value.trim()) ?? null
}

/**
 * The subset of YAML the file uses: `default: N` and a `projects:` map of `slug: N`. Read by line so a
 * typo spoils only its own line; an unknown level keeps the default rather than granting more.
 */
export function parseHqAutonomy(text: string | null): HqAutonomyConfig {
  const config: HqAutonomyConfig = {
    defaultLevel: HQ_AUTONOMY_FALLBACK,
    projects: {},
    codexFix: readStrictCodexFix(text)
  }
  let inProjects = false
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '')
    if (!line.trim()) {
      continue
    }
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (top) {
      inProjects = top[1] === 'projects' && top[2] === ''
      const level = top[1] === 'default' ? readLevel(top[2]) : null
      if (level !== null) {
        config.defaultLevel = level
      }
      continue
    }
    const entry = inProjects ? /^\s+["']?([^"':\s]+)["']?:\s*(\S+)\s*$/.exec(line) : null
    const level = entry ? readLevel(entry[2]) : null
    if (entry && level !== null) {
      config.projects[entry[1]] = level
    }
  }
  return config
}

function strictLevel(value: unknown): HqAutonomyLevel | null | undefined {
  return value === undefined
    ? undefined
    : (HQ_AUTONOMY_LEVELS.find((level) => level === value) ?? null)
}

/** The whole file through a real YAML reader; null for anything but a map with levels where levels go. */
function readStrictCodexFix(text: string | null): HqAutonomyConfig['codexFix'] {
  let doc: unknown
  try {
    doc = text === null ? null : parseYaml(text)
  } catch {
    return null
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return null
  }
  const { codex_fix: fix, default: fallback, projects } = doc as Record<string, unknown>
  const level = strictLevel(fix)
  const defaultLevel = strictLevel(fallback)
  if (level === null || defaultLevel === null) {
    return null
  }
  if (projects != null && (typeof projects !== 'object' || Array.isArray(projects))) {
    return null
  }
  const own: Record<string, HqAutonomyLevel> = {}
  for (const [slug, value] of Object.entries((projects ?? {}) as Record<string, unknown>)) {
    const projectLevel = strictLevel(value)
    if (projectLevel == null) {
      return null
    }
    own[slug] = projectLevel
  }
  return { level: level ?? null, defaultLevel: defaultLevel ?? null, projects: own }
}

export function hqAutonomyFor(config: HqAutonomyConfig, slug: string): HqAutonomyLevel {
  return config.projects[slug] ?? config.defaultLevel
}

/**
 * Custom build (hq-codex-fix-ship-all, owner 05.12: «если Codex всё починил — сразу выкатывать»): a Codex
 * fixing chat's level. The project's own line wins, so a zone another person merges stays below 3 by
 * being listed; an unlisted project takes `codex_fix`, else the default. A file the strict reader refuses
 * gives a fixing chat no more than level 1.
 */
export function hqCodexFixLevelFor(config: HqAutonomyConfig, slug: string): HqAutonomyLevel {
  const strict = config.codexFix
  if (!strict) {
    return Math.min(hqAutonomyFor(config, slug), HQ_AUTONOMY_FALLBACK) as HqAutonomyLevel
  }
  return strict.projects[slug] ?? strict.level ?? strict.defaultLevel ?? HQ_AUTONOMY_FALLBACK
}

/** Custom build (remote-own-work, plan 15.17): the agent's own deploys and cleanups on a server that
 *  need no Approve card — HQ autonomy.yaml's `remote_no_approve` block. Empty lists pass nothing. */
export type HqRemoteNoApprove = {
  /** ssh hosts; a command that reaches any other host keeps its card. */
  hosts: string[]
  /** Containers `docker rm -f` may remove; `*` stands for any part of a name. */
  containers: string[]
  /** Paths `rm -r`/`rm -f` may remove, on the server or inside a container; a trailing `*` is a prefix. */
  rmPaths: string[]
  /** `container:/path` files `rm -f` may remove inside that container; `*` stands for part of the
   *  file's name (owner 06.11: the agent's probe scripts it copies in and removes after the run). */
  containerRmPaths: string[]
  /** `rm` of a variable the same command set from `mktemp` passes. */
  mktemp: boolean
}

const REMOTE_LIST_KEYS = {
  hosts: 'hosts',
  containers: 'containers',
  rm_paths: 'rmPaths',
  container_rm_paths: 'containerRmPaths'
} as const

/** `key: a, b` or `key: [a, b]` → its items, quotes stripped. */
function readList(value: string): string[] {
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((item) => item.trim().replace(/^(["'])(.*)\1$/, '$2'))
    .filter(Boolean)
}

/**
 * The `remote_no_approve:` block: `hosts`, `containers`, `rm_paths` and `container_rm_paths` as
 * comma-separated lists (plain YAML strings, so `*-check` stays valid YAML) and `mktemp: yes`. Unknown
 * keys are ignored.
 */
export function parseHqRemoteNoApprove(text: string | null): HqRemoteNoApprove {
  const config: HqRemoteNoApprove = {
    hosts: [],
    containers: [],
    rmPaths: [],
    containerRmPaths: [],
    mktemp: false
  }
  let inBlock = false
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '')
    if (!line.trim()) {
      continue
    }
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (top) {
      inBlock = top[1] === 'remote_no_approve' && top[2] === ''
      continue
    }
    const entry = inBlock ? /^\s+([a-z_]+):\s*(.*?)\s*$/.exec(line) : null
    if (!entry) {
      continue
    }
    if (entry[1] === 'mktemp') {
      config.mktemp = /^(?:yes|true|on)$/i.test(entry[2])
    } else if (entry[1] in REMOTE_LIST_KEYS) {
      config[REMOTE_LIST_KEYS[entry[1] as keyof typeof REMOTE_LIST_KEYS]] = readList(entry[2])
    }
  }
  return config
}
