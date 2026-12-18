import type {
  ClickUpConnectResult,
  ClickUpConnectionStatus,
  ClickUpViewer,
  ClickUpWorkspace
} from '../../shared/clickup-types'
import {
  clearStoredClickUpCredential,
  getClickUpCredentialError,
  getStoredClickUpMetadata,
  hasStoredClickUpCredential,
  loadStoredClickUpToken,
  saveClickUpCredential,
  setClickUpCredentialError,
  writeClickUpMetadata
} from './clickup-credential-store'
import { mapClickUpViewer, mapClickUpWorkspaces } from './clickup-task-mapping'
import { ClickUpApiError, clickUpRequest, isClickUpAuthError } from './clickup-request'

export type ClickUpSession = {
  token: string
  viewer: ClickUpViewer
  workspaceId: string
}

// A reconnect can return to the same account. No reader may span the two credential-file writes.
let revision = 0
let changing = false
let verified: Promise<void> | undefined

export const clickUpConnectionRevision = () => revision

async function changeConnection(write: () => Promise<void>): Promise<void> {
  if (changing) {
    throw new ClickUpApiError('A ClickUp connection change is already in progress.')
  }
  changing = true
  verified = undefined
  revision++
  try {
    await write()
  } finally {
    changing = false
    revision++
  }
}

// After an interrupted save, the two files on disk can belong to different connections.
function verifyOwner(): Promise<void> {
  return withClickUpSession(async ({ token, viewer }) => {
    const owner = mapClickUpViewer(await clickUpRequest(token, '/user'))
    if (!owner || owner.id !== viewer.id) {
      throw new ClickUpApiError('Could not verify the saved ClickUp account. Reconnect ClickUp.')
    }
  })
}

/** A bound operation enters withClickUpSession synchronously after checking this revision. */
export function clickUpReadSession() {
  const started = revision
  const metadata = hasStoredClickUpCredential() ? getStoredClickUpMetadata() : null
  const current = () =>
    !changing && started === revision && !!metadata && metadata === getStoredClickUpMetadata()
  const requireCurrent = () => {
    if (!current()) {
      throw new ClickUpApiError('ClickUp connection unavailable or changed. Retry the read.')
    }
  }
  function bind<Args extends unknown[], T>(read: (...args: Args) => Promise<T>) {
    return async (...args: Args): Promise<T> => {
      requireCurrent()
      const check = (verified ??= verifyOwner())
      try {
        await check
      } catch (error) {
        if (verified === check) {
          verified = undefined
        }
        throw error
      }
      requireCurrent()
      const result = await read(...args)
      requireCurrent()
      return result
    }
  }
  return { current, bind, requireCurrent }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function getClickUpStatus(): ClickUpConnectionStatus {
  const metadata = hasStoredClickUpCredential() ? getStoredClickUpMetadata() : null
  const credentialError = getClickUpCredentialError()
  return {
    connected: metadata !== null,
    viewer: metadata?.viewer ?? null,
    workspaces: metadata?.workspaces ?? [],
    selectedWorkspaceId: metadata?.selectedWorkspaceId ?? null,
    ...(credentialError ? { credentialError } : {})
  }
}

async function readAccount(
  token: string
): Promise<{ viewer: ClickUpViewer; workspaces: ClickUpWorkspace[] }> {
  const viewer = mapClickUpViewer(await clickUpRequest(token, '/user'))
  if (!viewer) {
    throw new ClickUpApiError('ClickUp did not return the token owner.')
  }
  const workspaces = mapClickUpWorkspaces(await clickUpRequest(token, '/team'))
  if (workspaces.length === 0) {
    throw new ClickUpApiError('This ClickUp token has no workspace access.')
  }
  return { viewer, workspaces }
}

export async function connectClickUp(apiToken: string): Promise<ClickUpConnectResult> {
  const token = apiToken.trim()
  if (!token) {
    return { ok: false, error: 'Personal API token is required.' }
  }
  try {
    const { viewer, workspaces } = await readAccount(token)
    const previous = getStoredClickUpMetadata()?.selectedWorkspaceId
    await changeConnection(() =>
      saveClickUpCredential({
        token,
        viewer,
        workspaces,
        selectedWorkspaceId: workspaces.some((workspace) => workspace.id === previous)
          ? (previous ?? null)
          : workspaces[0].id
      })
    )
    return { ok: true, viewer }
  } catch (error) {
    return { ok: false, error: errorMessage(error, 'Could not connect to ClickUp.') }
  }
}

export async function disconnectClickUp(): Promise<void> {
  await changeConnection(clearStoredClickUpCredential)
}

export async function selectClickUpWorkspace(
  workspaceId: string
): Promise<ClickUpConnectionStatus> {
  const metadata = getStoredClickUpMetadata()
  if (metadata && metadata.workspaces.some((workspace) => workspace.id === workspaceId)) {
    await changeConnection(() =>
      writeClickUpMetadata({ ...metadata, selectedWorkspaceId: workspaceId })
    )
  }
  return getClickUpStatus()
}

export async function testClickUpConnection(): Promise<ClickUpConnectResult> {
  try {
    const read = clickUpReadSession()
    return await withClickUpSession(async (session) => {
      const { viewer, workspaces } = await readAccount(session.token)
      read.requireCurrent()
      const metadata = getStoredClickUpMetadata()
      if (metadata) {
        // Why: refresh the workspace list so a newly joined workspace shows up.
        await changeConnection(() =>
          writeClickUpMetadata({
            ...metadata,
            viewer,
            workspaces,
            selectedWorkspaceId: workspaces.some(
              (workspace) => workspace.id === metadata.selectedWorkspaceId
            )
              ? metadata.selectedWorkspaceId
              : workspaces[0].id
          })
        )
        setClickUpCredentialError(null)
      }
      return { ok: true, viewer }
    })
  } catch (error) {
    return { ok: false, error: errorMessage(error, 'Could not reach ClickUp.') }
  }
}

/** Runs one authenticated operation and records a rejected token for the status card. */
export async function withClickUpSession<T>(
  run: (session: ClickUpSession) => Promise<T>
): Promise<T> {
  const started = revision
  if (changing) {
    throw new ClickUpApiError('ClickUp connection is changing. Try again.')
  }
  const metadata = getStoredClickUpMetadata()
  const token = loadStoredClickUpToken()
  if (!metadata || !token) {
    throw new ClickUpApiError('Not connected to ClickUp.')
  }
  const workspaceId = metadata.selectedWorkspaceId ?? metadata.workspaces[0]?.id
  if (!workspaceId) {
    throw new ClickUpApiError('No ClickUp workspace is selected.')
  }
  try {
    const result = await run({ token, viewer: metadata.viewer, workspaceId })
    if (started === revision) {
      setClickUpCredentialError(null)
    }
    return result
  } catch (error) {
    if (started === revision && isClickUpAuthError(error)) {
      setClickUpCredentialError(errorMessage(error, 'ClickUp rejected the API token.'))
    }
    throw error
  }
}
