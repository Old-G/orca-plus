import { expect, it } from 'vitest'
import { describeClaudeSignInFailure } from './claude-sign-in-failure-log'

it('keeps the reason and drops link parameters, codes, tokens and emails', () => {
  const secret = 'Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE'
  expect(
    describeClaudeSignInFailure(
      new Error(
        `Claude command failed: enge=${secret}&state=${secret}\n` +
          `\u001B[1mVisit\u001B[0m https://claude.example/oauth/authorize?code=true&state=short#frag\n` +
          `Code ${secret}#${secret} for ann@acme.example was rejected: sk-ant-oat01-${secret}`
      )
    )
  ).toBe(
    'Claude command failed: [redacted]\n' +
      'Visit https://claude.example/oauth/authorize?[redacted]\n' +
      'Code [redacted] for [email] was rejected: [redacted]'
  )
  expect(
    describeClaudeSignInFailure(
      new Error('Could not update the macOS Keychain item for the Claude login.')
    )
  ).toBe('Could not update the macOS Keychain item for the Claude login.')
})
