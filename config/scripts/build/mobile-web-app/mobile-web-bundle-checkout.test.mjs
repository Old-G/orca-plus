import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const workflows = join(import.meta.dirname, '../../../../.github/workflows')
const BUILDS_PAGE =
  /build-mobile-web-bundle|build-mobile-web-app-bundle\.mjs|pnpm run build:mobile-web/
const COMPLETES_CHECKOUT = /complete-checkout\.sh|git sparse-checkout disable/

function jobsBuildingThePage() {
  return readdirSync(workflows)
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) =>
      Object.entries(parse(readFileSync(join(workflows, file), 'utf8')).jobs).map(
        ([job, { steps = [] }]) => ({ name: `${file} ${job}`, steps })
      )
    )
    .filter(({ steps }) => steps.some((step) => BUILDS_PAGE.test(`${step.uses} ${step.run}`)))
}

describe('jobs that build the mobile web page', () => {
  // The page reads files outside mobile/ and src/shared/, such as the renderer's main.css.
  it('check out the whole tree', () => {
    const jobs = jobsBuildingThePage()
    expect(jobs.map(({ name }) => name)).toContain('node-server-tests.yml mobile_web_bundle')
    const sparse = jobs.filter(
      ({ steps }) =>
        steps.some(
          (step) => step.uses?.startsWith('actions/checkout@') && step.with?.['sparse-checkout']
        ) && !steps.some((step) => COMPLETES_CHECKOUT.test(step.run))
    )
    expect(sparse.map(({ name }) => name)).toEqual([])
  })
})
