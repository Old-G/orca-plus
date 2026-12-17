import { expect, it, vi } from 'vitest'
import { getIssueSummary } from './jira-issue-read'

const site = {
  id: 's',
  siteUrl: 'https://jira.example',
  email: '',
  accountId: 'a',
  displayName: 'Site'
}
let credential = 'one'

vi.mock('./client', () => ({
  getClients: async () => [{ site, authorization: credential }],
  isAuthError: () => false,
  clearToken: () => {}
}))
vi.mock('./authenticated-request', () => ({
  apiBasePath: () => '/rest/api/3',
  jiraRequest: async (entry: { authorization: string }) => {
    await Promise.resolve()
    return { id: '1', key: 'A-1', fields: { summary: entry.authorization } }
  }
}))

it('shares concurrent summary reads only within one credential and keeps the remaining reader on cancel', async () => {
  const controller = new AbortController()
  const cancelled = getIssueSummary('A-1', 's', controller.signal)
  const first = getIssueSummary('A-1', 's')
  const sibling = getIssueSummary('A-1', 's')
  await Promise.resolve()
  controller.abort()
  credential = 'two'
  const second = getIssueSummary('A-1', 's')
  await expect(cancelled).rejects.toThrow()
  expect((await first)?.title).toBe('one')
  expect((await second)?.title).toBe('two')
  expect(await sibling).toBe(await first)
})
