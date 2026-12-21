// The CLI version each model on Orca's list needs, read from Orca's repo at most hourly.

import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../network/http-client'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import type {
  AgentCliModelRequirement,
  AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import bundled from './agent-cli-model-requirements.json'
import { createAgentCliCachedLookup } from './agent-cli-cached-lookup'

// Every released app reads this path, so the file must stay where it is.
const LIST_URL =
  'https://raw.githubusercontent.com/stablyai/orca/main/src/main/agent-cli-update/agent-cli-model-requirements.json'
const LIST_TIMEOUT_MS = 10_000
const ON_DEMAND_TTL_MS = 5 * 60_000

// Agents an older app doesn't know are kept here and skipped on lookup, so the file can grow.
const listSchema = lazyZodSchema(() =>
  z.object({
    models: z.array(
      z.object({
        agent: z.string(),
        id: z.string().min(1),
        name: z.string().min(1),
        minVersion: z.string().regex(/^\d+\.\d+\.\d+$/)
      })
    )
  })
)
export type AgentCliModelRequirementList = z.infer<typeof listSchema>

const BUNDLED_LIST = listSchema.parse(bundled)
let lastInvalidatedSignature = JSON.stringify(BUNDLED_LIST)

async function fetchList(): Promise<AgentCliModelRequirementList> {
  const response = await getMainHttpClient().fetch(LIST_URL, {
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`model list lookup failed (${response.status})`)
  }
  return listSchema.parse(await response.json())
}

const readPublishedList = createAgentCliCachedLookup('model list', fetchList)

/**
 * Custom build (models-5-6, owner 22.12): the published list plus the models only this build ships —
 * upstream lags a release (Opus 5.6 / Sonnet 5.6), and a model it lacks must still ask for its CLI.
 */
export function withBundledModels(
  published: AgentCliModelRequirementList | null | undefined
): AgentCliModelRequirementList {
  if (!published) {
    return BUNDLED_LIST
  }
  const known = new Set(published.models.map((model) => `${model.agent}:${model.id}`))
  const extra = BUNDLED_LIST.models.filter((model) => !known.has(`${model.agent}:${model.id}`))
  return extra.length ? { models: [...extra, ...published.models] } : published
}

/** The published list, else the one this build shipped with. */
async function currentList(): Promise<AgentCliModelRequirementList> {
  return withBundledModels(await readPublishedList())
}

export async function refreshModelRequirementsOnDemand(): Promise<{
  list: AgentCliModelRequirementList
  changed: boolean
}> {
  const list = withBundledModels(await readPublishedList({ onDemandTtlMs: ON_DEMAND_TTL_MS }))
  const signature = JSON.stringify(list)
  const changed = signature !== lastInvalidatedSignature
  lastInvalidatedSignature = signature
  return { list, changed }
}

export const splitModelsNeedingCliUpdate = (
  list: AgentCliModelRequirementList,
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): { reachable: AgentCliModelRequirement[]; channelLagged: AgentCliModelRequirement[] } => {
  const reachable: AgentCliModelRequirement[] = []
  const channelLagged: AgentCliModelRequirement[] = []
  for (const { agent: a, id, name, minVersion } of list.models) {
    if (a === agent && compareAppVersions(installed, minVersion) < 0) {
      ;(compareAppVersions(latest, minVersion) >= 0 ? reachable : channelLagged).push({
        id,
        name,
        minVersion
      })
    }
  }
  return { reachable, channelLagged }
}

export const modelsNeedingCliUpdate = (
  list: AgentCliModelRequirementList,
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): AgentCliModelRequirement[] =>
  splitModelsNeedingCliUpdate(list, agent, installed, latest).reachable

export const readModelsNeedingCliUpdate = async (
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
) => modelsNeedingCliUpdate(await currentList(), agent, installed, latest)

export const readSplitModelsNeedingCliUpdate = async (
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string,
  list?: AgentCliModelRequirementList
) => splitModelsNeedingCliUpdate(list ?? (await currentList()), agent, installed, latest)
