// Custom build (hq-autonomy): how far an agent may go in a project without the owner — HQ's
// autonomy.yaml, which the owner edits by hand. Production is never touched without a «да».
import { isMap, isScalar, isSeq, parseDocument, visit } from 'yaml'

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
   * reader — `codex_fix: N` for projects not listed. Null when the file is not YAML of this shape; a
   * fixing chat then gets level 0 (Codex 05.12, rounds 2–8: a file one reader takes one way and another
   * reader another way must never grant a fixing chat more than the owner wrote). No file at all reads as
   * an empty one.
   */
  codexFix: {
    level: HqAutonomyLevel | null
    defaultLevel: HqAutonomyLevel | null
    projects: Record<string, HqAutonomyLevel>
    /**
     * Custom build (codex-fix-skip, owner 18.12): HQ slugs another fixer (Fixer) already works on; Orca+ starts
     * no «Codex: починить» chat for them, so one MR is never fixed by two.
     */
    skip: string[]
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

/**
 * A level written as a bare digit 0–3: YAML would also take `03`, `0x3`, `3.0` or `!!int "3"`, the line
 * reader would not (Codex 05.12, round 11: plain and untagged only).
 */
function strictLevel(node: unknown): HqAutonomyLevel | null {
  return isScalar(node) && node.type === 'PLAIN' && !node.tag
    ? (HQ_AUTONOMY_LEVELS.find((level) => level === node.value && String(level) === node.source) ??
        null)
    : null
}

/**
 * A key as written. YAML reads `0123` as 123 and `true` as a boolean, the line reader reads both as
 * text (Codex 05.12, round 7: `0123: 0` became `123` and the project's pause was missed). `<<`, a merge
 * key under YAML 1.1, and keys that are not plain values are refused.
 */
function keyAsWritten(key: unknown): string | null {
  // Why no tag (Codex 05.12, round 15): `!!binary projects` and `projects` are two keys to YAML, one here.
  return isScalar(key) && !key.tag && typeof key.source === 'string' && key.source !== '<<'
    ? key.source
    : null
}

/** Codex 05.12, round 9: `"billing ": 0` matches no project, so a pause written that way is refused. */
const HQ_PROJECT_SLUG = /^[A-Za-z0-9][\w.-]*$/

/** Codex 05.12, round 10: `*-check` unquoted is an alias YAML leaves unresolved without an error. */
function hasAlias(doc: ReturnType<typeof parseDocument>): boolean {
  let found = false
  visit(doc, {
    Alias: () => {
      found = true
      return visit.BREAK
    }
  })
  return found
}

/** Codex 05.12, round 8: `project:` for `projects:` must not drop every project's own line unnoticed. */
const HQ_AUTONOMY_KEYS = new Set([
  'default',
  'codex_fix',
  'codex_fix_skip',
  'projects',
  'remote_no_approve'
])

/** Codex 05.12, round 11: `projects:` indented under remote_no_approve by mistake must not vanish. */
const HQ_REMOTE_KEYS = new Set(['hosts', 'containers', 'rm_paths', 'container_rm_paths', 'mktemp'])

function remoteBlockOk(node: unknown): boolean {
  if (isScalar(node) && node.value === null) {
    return true
  }
  return (
    isMap(node) &&
    node.items.every((pair) => {
      const key = keyAsWritten(pair.key)
      const value = pair.value
      return (
        key !== null &&
        HQ_REMOTE_KEYS.has(key) &&
        (isScalar(value) || (isSeq(value) && value.items.every((item) => isScalar(item))))
      )
    })
  )
}

/**
 * The whole file through a real YAML reader; null for anything but a map of the known keys with levels
 * where levels go. A missing or empty file is an empty map.
 */
function readStrictCodexFix(text: string | null): HqAutonomyConfig['codexFix'] {
  const doc = text === null ? null : parseDocument(text)
  // Why warnings too (Codex 05.12, round 12): `projects: !!str {}` is a warning YAML recovers from as a map.
  if (doc && (doc.errors.length > 0 || doc.warnings.length > 0 || hasAlias(doc))) {
    return null
  }
  if (!doc || doc.contents === null) {
    return { level: null, defaultLevel: null, projects: {}, skip: [] }
  }
  if (!isMap(doc.contents)) {
    return null
  }
  let level: HqAutonomyLevel | null | undefined
  let defaultLevel: HqAutonomyLevel | null | undefined
  let projects: unknown
  let skipNode: unknown
  for (const pair of doc.contents.items) {
    const key = keyAsWritten(pair.key)
    if (key === null || !HQ_AUTONOMY_KEYS.has(key)) {
      return null
    }
    if (key === 'codex_fix') {
      level = strictLevel(pair.value)
    } else if (key === 'default') {
      defaultLevel = strictLevel(pair.value)
    } else if (key === 'projects') {
      projects = pair.value
    } else if (key === 'codex_fix_skip') {
      skipNode = pair.value
    } else if (key === 'remote_no_approve' && !remoteBlockOk(pair.value)) {
      return null
    }
  }
  if (level === null || defaultLevel === null) {
    return null
  }
  const own: Record<string, HqAutonomyLevel> = Object.create(null)
  const empty = projects == null || (isScalar(projects) && projects.value === null)
  if (!empty) {
    if (!isMap(projects)) {
      return null
    }
    for (const pair of projects.items) {
      const written = keyAsWritten(pair.key)
      const slug = written !== null && HQ_PROJECT_SLUG.test(written) ? written : null
      const projectLevel = strictLevel(pair.value)
      // Why the own-key check: `"0123"` and `0123` are two keys to YAML and one slug to us.
      if (slug === null || projectLevel === null || Object.hasOwn(own, slug)) {
        return null
      }
      own[slug] = projectLevel
    }
  }
  const skip = readSkipList(skipNode)
  if (skip === null) {
    return null
  }
  return { level: level ?? null, defaultLevel: defaultLevel ?? null, projects: own, skip }
}

/** `codex_fix_skip:` empty or a list of plain slugs; anything else (a map, a quoted-wrong slug, a repeat) is refused. */
function readSkipList(node: unknown): string[] | null {
  if (node == null || (isScalar(node) && node.value === null)) {
    return []
  }
  if (!isSeq(node)) {
    return null
  }
  const slugs: string[] = []
  for (const item of node.items) {
    const slug = keyAsWritten(item)
    if (slug === null || !HQ_PROJECT_SLUG.test(slug) || slugs.includes(slug)) {
      return null
    }
    slugs.push(slug)
  }
  return slugs
}

function ownLevel(
  projects: Record<string, HqAutonomyLevel>,
  slug: string
): HqAutonomyLevel | undefined {
  // Why: a project named `constructor` must not read Object's.
  return Object.hasOwn(projects, slug) ? projects[slug] : undefined
}

export function hqAutonomyFor(config: HqAutonomyConfig, slug: string): HqAutonomyLevel {
  return ownLevel(config.projects, slug) ?? config.defaultLevel
}

/**
 * Custom build (hq-codex-fix-ship-all, owner 05.12: «если Codex всё починил — сразу выкатывать»): a Codex
 * fixing chat's level. The project's own line wins, so a zone another person merges stays below 3 by
 * being listed; an unlisted project takes `codex_fix`, else the default. A file the strict reader refuses
 * gives a fixing chat level 0: it asks before it opens.
 */
/** Codex 05.12, round 9: fixing chats at 0 because the file does not match its format, not because the owner said 0. */
export function hqCodexFixRefused(config: HqAutonomyConfig): boolean {
  return config.codexFix === null
}

/** A level-0 suggestion's note when autonomy.yaml does not match its format (hqCodexFixRefused). */
export const HQ_AUTONOMY_REFUSED_NOTE = 'autonomy.yaml refused'

/** The fixing level and, for a level-0 suggestion, why it is 0 (`refused`: the file was refused). */
export function hqCodexFixFor(
  config: HqAutonomyConfig,
  slug: string
): { level: HqAutonomyLevel; note: string; refused: boolean } {
  const refused = hqCodexFixRefused(config)
  const note = refused ? HQ_AUTONOMY_REFUSED_NOTE : 'autonomy 0'
  return { level: hqCodexFixLevelFor(config, slug), note, refused }
}

/** Custom build (codex-fix-skip): a project Fixer fixes — no Codex fixing chat, no card asking for one. */
export function hqCodexFixSkipped(config: HqAutonomyConfig, slug: string): boolean {
  return config.codexFix?.skip.includes(slug) ?? false
}

export function hqCodexFixLevelFor(config: HqAutonomyConfig, slug: string): HqAutonomyLevel {
  const strict = config.codexFix
  if (!strict) {
    return 0
  }
  return (
    ownLevel(strict.projects, slug) ?? strict.level ?? strict.defaultLevel ?? HQ_AUTONOMY_FALLBACK
  )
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
 * comma-separated lists and `mktemp: yes`. Unknown keys are ignored. The file must stay valid YAML for
 * fixing chats (hqCodexFixRefused): items starting with `*` go quoted in brackets, `["*-check", "*-shadow"]`.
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
