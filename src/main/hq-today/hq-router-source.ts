import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IntakeConnection } from '../../shared/hq-intake-event'
import { HQ_SLACK_CHANNELS_FILE, parseHqSlackChannels } from '../../shared/hq-slack-channels'
import {
  getStoredClickUpMetadata,
  hasStoredClickUpCredential
} from '../clickup/clickup-credential-store'
import { getSlackReaderMetadata, hasSlackReaderToken } from '../slack/slack-reader-token-store'
import { slackIdentity } from '../slack/slack-headquarters'
import { readHqSpacePlacing } from './hq-spaces'
import { hqResolveRouterScope, type HqRouterScope, type RouterPlace } from './hq-router-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

function connectionFor(place: RouterPlace): IntakeConnection | null {
  if (place.channel === 'clickup') {
    const meta = getStoredClickUpMetadata()
    const tenant =
      meta?.selectedWorkspaceId ?? (meta?.workspaces.length === 1 ? meta.workspaces[0].id : null)
    return meta && tenant && hasStoredClickUpCredential()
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
  place: RouterPlace
): Promise<HqRouterScope | null> {
  if (!hqPath || !place.ts) {
    return null
  }
  const connection = connectionFor(place)
  if (!connection) {
    return null
  }
  const slack = connection.provider === 'slack'
  const root = place.threadTs ?? place.ts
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
  const current = connectionFor(place)
  if (!current || current.tenant !== connection.tenant || current.account !== connection.account) {
    return null
  }
  const projects = slack
    ? runtime.pulseRouter().placeProjects(place.channel, root, place.authorSlackId)
    : []
  const channelProject = parseHqSlackChannels(channels)[place.channel]
  if (channelProject) {
    projects.push(channelProject)
  }
  const watch = runtime.pulseIntake().routeWatch(connection, slack ? place.channel : place.ts, root)
  return hqResolveRouterScope(placing, connection, place.channel, projects, watch)
}
