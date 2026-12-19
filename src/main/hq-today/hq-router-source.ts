import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseClickUpWaitingRef } from '../../shared/hq-clickup-waiting-source'
import type { IntakeConnection } from '../../shared/hq-intake-event'
import { HQ_SLACK_CHANNELS_FILE, parseHqSlackChannels } from '../../shared/hq-slack-channels'
import {
  getStoredClickUpMetadata,
  hasStoredClickUpCredential
} from '../clickup/clickup-credential-store'
import { getSlackReaderMetadata, hasSlackReaderToken } from '../slack/slack-reader-token-store'
import { slackIdentity } from '../slack/slack-identity'
import { hqPlacementRevision, readHqSpacePlacing } from './hq-spaces'
import {
  hqResolveRouterScope,
  sharedRouterScope,
  sameClickUpAccount,
  type HqRouterScope,
  type RouterPlace,
  type ConfirmedDestination
} from './hq-router-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

function connectionFor(place: RouterPlace): IntakeConnection | null {
  if (place.channel === 'clickup') {
    const meta = getStoredClickUpMetadata()
    const tenant =
      meta?.selectedWorkspaceId ?? (meta?.workspaces.length === 1 ? meta.workspaces[0].id : null)
    const workspace = parseClickUpWaitingRef(place.permalink)?.workspaceId
    return meta &&
      tenant &&
      (!workspace || tenant === workspace) &&
      (!place.sourceAccount ||
        sameClickUpAccount(place, { id: meta.viewer.id, workspaceId: tenant })) &&
      hasStoredClickUpCredential()
      ? { provider: 'clickup', tenant, account: meta.viewer.id, self: [meta.viewer.id] }
      : null
  }
  if (!/^[CDG][A-Z0-9]+$/.test(place.channel) || !hasSlackReaderToken()) {
    return null
  }
  const reader = getSlackReaderMetadata()
  const bot = slackIdentity()
  if (!reader || (bot && (bot.tenant !== reader.teamId || bot.self[1] !== reader.user.id))) {
    return null
  }
  return (
    bot ?? {
      provider: 'slack',
      tenant: reader.teamId,
      account: reader.user.id,
      self: [reader.user.id]
    }
  )
}

export function routerScopeReader(
  runtime: OrcaRuntimeService,
  path: () => string | null | undefined
) {
  return async (place: RouterPlace) => {
    const hqPath = path()
    const scope = await readHqRouterScope(runtime, hqPath, place).catch(() => null)
    return hqPath && path() === hqPath ? scope : null
  }
}

/** The source is established without trusting message text, a guessed project or a saved route. */
export async function readHqRouterScope(
  runtime: OrcaRuntimeService,
  hqPath: string | null | undefined,
  place: RouterPlace,
  confirmed?: ConfirmedDestination,
  checkPlacement = false,
  ownerPick = false
): Promise<HqRouterScope | null> {
  if (!hqPath || !place.ts) {
    return null
  }
  const connection = connectionFor(place)
  if (!connection) {
    return null
  }
  const slack = connection.provider === 'slack'
  const revision = checkPlacement ? hqPlacementRevision(hqPath) : null
  const [placing, channels] = await Promise.all([
    readHqSpacePlacing(hqPath),
    slack
      ? readFile(join(hqPath, HQ_SLACK_CHANNELS_FILE), 'utf8').catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') {
              return null
            }
            throw error
          }
        )
      : null
  ])
  const resolve = (rules: string | null) => {
    const current = connectionFor(place)
    if (
      !current ||
      current.tenant !== connection.tenant ||
      current.account !== connection.account
    ) {
      return null
    }
    const channelProject = parseHqSlackChannels(rules)[place.channel]
    return sharedRouterScope(place, (root) => {
      const projects = slack
        ? runtime.pulseRouter().placeProjects(place.channel, root, place.authorSlackId)
        : []
      if (channelProject) {
        projects.push(channelProject)
      }
      const watch = runtime
        .pulseIntake()
        .routeWatch(current, slack ? place.channel : place.ts, root)
      return hqResolveRouterScope(
        placing,
        current,
        place.channel,
        projects,
        watch,
        confirmed,
        ownerPick
      )
    })
  }
  const placementCurrent = () => !revision || hqPlacementRevision(hqPath) === revision
  const scope = resolve(channels)
  if (!scope || !placementCurrent()) {
    return null
  }
  const currentSource = () => {
    let rules: string | null = null
    if (slack) {
      try {
        rules = readFileSync(join(hqPath, HQ_SLACK_CHANNELS_FILE), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          return false
        }
      }
    }
    return placementCurrent() && resolve(rules)?.key === scope.key
  }
  return { ...scope, currentSource }
}
