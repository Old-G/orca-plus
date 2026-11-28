// Custom build (secret-put, C6): `hq.secretPut` — finds the project's folder in HQ's registry, asks
// the owner for the value in the Orca+ window and writes it to the project's `.env`. Returns what the
// agent may see: the status, the name, the file — never the value.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import {
  SECRET_NAME_PATTERN,
  secretValueProblem,
  type SecretPutPrompt,
  type SecretPutResult
} from '../../shared/secret-put'
import { envHasName, readEnvText, resolveEnvTarget, writeEnvSecret } from './secret-env-file'

export type SecretPutCaller = {
  callerSessionId?: string
  callerWorktreeId?: string
  callerCwd?: string
}

/** The owner's answer as main sees it; `timeout` and `gone` come from main, not the window. */
export type SecretPutAsk =
  | { kind: 'value'; value: string }
  | { kind: 'cancelled' }
  | { kind: 'timeout' }

export type SecretPutDeps = {
  hqPath: () => string | null
  /** The HQ project the calling chat works in; null when Orca+ cannot tell. */
  projectOfCaller: (caller: SecretPutCaller) => Promise<string | null>
  /** The chat's address or session id, shown in the window. */
  askerOf: (caller: SecretPutCaller) => Promise<string | null>
  ask: (prompt: Omit<SecretPutPrompt, 'requestId'>) => Promise<SecretPutAsk>
}

export type SecretPutService = {
  put: (input: SecretPutCaller & { name: string; project?: string }) => Promise<SecretPutResult>
}

type RegistryProject = { slug: string; name: string; path: string; host: string | null }

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function registryProjects(yamlText: string): RegistryProject[] {
  const doc = parse(yamlText) as { projects?: unknown } | null
  const list = Array.isArray(doc?.projects) ? doc.projects : []
  return list.flatMap((entry): RegistryProject[] => {
    const record = (entry ?? {}) as Record<string, unknown>
    const slug = asText(record.slug)
    const path = asText(record.path)
    return slug && path
      ? [{ slug, name: asText(record.name) ?? slug, path, host: asText(record.host) }]
      : []
  })
}

export function findRegistryProject(
  projects: readonly RegistryProject[],
  wanted: string
): RegistryProject | null {
  const lower = wanted.toLowerCase()
  return (
    projects.find((project) => project.slug === wanted) ??
    projects.find((project) => project.slug.toLowerCase() === lower) ??
    projects.find((project) => project.name.toLowerCase() === lower) ??
    null
  )
}

export function createSecretPutService(deps: SecretPutDeps): SecretPutService {
  return {
    async put({ name, project: wanted, ...caller }) {
      if (!SECRET_NAME_PATTERN.test(name)) {
        throw new Error(
          `"${name}" is not an env name: letters, digits and _ only, not starting with a digit.`
        )
      }
      const hqPath = deps.hqPath()
      if (!hqPath) {
        throw new Error(
          'No HQ folder is set (Settings → Workspace → HQ): the project list is in it.'
        )
      }
      const slug = wanted ?? (await deps.projectOfCaller(caller))
      if (!slug) {
        throw new Error('This chat is in no HQ project: pass --project <slug>.')
      }
      const registryText = await readFile(join(hqPath, 'registry.yaml'), 'utf8')
      const project = findRegistryProject(registryProjects(registryText), slug)
      if (!project) {
        throw new Error(`HQ's registry has no project "${slug}".`)
      }
      if (project.host && project.host !== 'local') {
        throw new Error(`"${project.slug}" lives on ${project.host}, not on this Mac.`)
      }
      const envPath = await resolveEnvTarget(project.path)
      const replaces = envHasName(await readEnvText(envPath), name)
      const answer = await deps.ask({
        name,
        project: project.slug,
        envPath,
        replaces,
        askedBy: await deps.askerOf(caller).catch(() => null)
      })
      if (answer.kind !== 'value') {
        return { status: answer.kind, name, project: project.slug }
      }
      const problem = secretValueProblem(answer.value)
      if (problem) {
        // Why: the window checks this too; reaching here means a renderer bypassed it.
        throw new Error(problem)
      }
      const { replaced } = await writeEnvSecret(envPath, name, answer.value)
      return { status: 'written', name, project: project.slug, envPath, replaced }
    }
  }
}

let provided: SecretPutService | null = null

export function provideSecretPutService(service: SecretPutService | null): void {
  provided = service
}

export function getSecretPutService(): SecretPutService | null {
  return provided
}
