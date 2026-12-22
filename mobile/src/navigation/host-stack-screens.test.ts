import { expect, it } from 'vitest'
import type { Translate } from '../i18n/mobile-i18n'
import { HOST_STACK_SCREENS } from './host-stack-screens'

// The host stack reads every title as it mounts, so one that throws keeps the whole phone app shut.
it('every host screen gives its title without a global translate', () => {
  const t = ((_key: string, fallback: string) => fallback) as Translate
  const titles = HOST_STACK_SCREENS.map((screen) => screen.title(t))
  expect(titles).toContain('HQ+')
  expect(titles.every((title) => title.length > 0)).toBe(true)
})
