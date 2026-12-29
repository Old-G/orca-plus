import { afterEach, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  B,
  C,
  O,
  rig,
  settleTeammateRig
} from '../../../../bots/team-share/teammate-tabs.test-support'
import { resolveChatTabActivation } from '../../../session-tabs/chat/agent-session-tab-identity'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

const closeFrom = (
  r: Rig,
  tabId: string,
  worktree = `id:${r.workspace}`,
  clientKind: 'mobile' | 'runtime' = 'mobile'
) =>
  r.send(
    clientKind === 'mobile' ? 'owner-phone' : 'owner-desk',
    'session.tabs.close',
    { worktree, tabId, reason: 'user' },
    clientKind
  )

const tabOf = async (r: Rig, sessionId: string) =>
  (await r.list('owner-phone', undefined, undefined, 'mobile')).tabs.find(
    (tab) => tab.sessionId === sessionId
  )?.id

const CLOSED = { ok: true, result: { closed: true, retirementConfirmed: true } }
const NOT_FOUND = { ok: false, error: { message: 'tab_not_found' } }

it('closes a chat by any id form the phone sends', async () => {
  const r = await rig()
  for (const chat of [B, C, O]) {
    await r.reveal('owner-desk', chat)
  }

  expect(await closeFrom(r, `structured-agent-session-${C}`)).toMatchObject(CLOSED)
  expect(await r.hostChats()).toEqual([B, O])
  expect(r.host.tabs.isSessionTabVisible(C)).toBe(false)

  expect(await closeFrom(r, `agent-session:${B}`)).toMatchObject(CLOSED)
  expect(await r.hostChats()).toEqual([O])

  // Opened again, a chat sits in a tab of a new id that does not carry its session.
  for (const id of [`structured-agent-session-${C}`, `agent-session:${C}`, 'its own']) {
    await r.reveal('owner-desk', C)
    const reopened = await tabOf(r, C)
    expect(reopened).toMatch(/^agent-chat-tab-v1-/)
    expect(await closeFrom(r, id === 'its own' ? reopened! : id)).toMatchObject(CLOSED)
    expect(await r.hostChats()).toEqual([O])
  }
})

it("a close for another workspace's chat is refused", async () => {
  const r = await rig()
  await r.reveal('owner-desk', C)
  const other = r.profile.createFolderWorkspace({
    projectGroupId: r.groupId,
    folderPath: r.profile.getFolderWorkspace(r.folderId)!.folderPath,
    name: 'Acme'
  })

  const elsewhere = `id:${folderWorkspaceKey(other.id)}`
  expect(await closeFrom(r, `structured-agent-session-${C}`, elsewhere)).toMatchObject(NOT_FOUND)
  for (const id of [
    `structured-agent-session-${C}9`,
    `structured-agent-session-${C.slice(0, -1)}`
  ]) {
    expect(await closeFrom(r, id)).toMatchObject(NOT_FOUND)
  }
  expect(await closeFrom(r, 'structured-agent-session-')).toMatchObject(NOT_FOUND)
  expect(await r.hostChats()).toEqual([C])

  const terminal = {
    id: 'structured-agent-session-s1::leaf',
    type: 'terminal',
    parentTabId: 'structured-agent-session-s1'
  }
  const chat = { id: 'agent-session:s10', type: 'agent-session', sessionId: 's10' }
  expect(resolveChatTabActivation([terminal, chat], 'structured-agent-session-s1')).toBe(
    'structured-agent-session-s1'
  )
})

it('a desktop’s late close of a chat’s old tab leaves the tab it was opened in again', async () => {
  const r = await rig()
  await r.reveal('owner-desk', C)
  await closeFrom(r, `agent-session:${C}`, undefined, 'runtime')
  await r.reveal('owner-desk', C)
  expect(await closeFrom(r, `agent-session:${C}`, undefined, 'runtime')).toMatchObject(NOT_FOUND)
  expect(await r.hostChats()).toEqual([C])
})
