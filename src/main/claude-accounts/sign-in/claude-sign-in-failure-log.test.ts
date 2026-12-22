import { expect, it } from 'vitest'
import { describeClaudeSignInFailure } from './claude-sign-in-failure-log'

it('keeps the reason and drops link parameters, codes, tokens and account names', () => {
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
      'Code [redacted] for [account] was rejected: [redacted]'
  )
  expect(
    describeClaudeSignInFailure(
      new Error('Could not update the macOS Keychain item for the Claude login.')
    )
  ).toBe('Could not update the macOS Keychain item for the Claude login.')
  expect(
    describeClaudeSignInFailure(
      new Error(
        'You signed in as bob@acme.example (Acme (EU)), not ann@acme.example (Ann Co). Sign in again as ann@acme.example (Ann Co), or add it as a new account.'
      )
    )
  ).toBe(
    'You signed in as [account], not [account]. Sign in again as [account], or add it as a new account.'
  )
})
