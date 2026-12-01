// Custom build (secret-put): the dialog passes the PR localization coverage gate by a reviewed
// allowlist entry, since Orca+ screens are English-only.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collectLocalizationCandidates,
  findNewCandidates
} from '../../../../../../config/scripts/localization/source-extraction/audit-localization-coverage.mjs'

const root = process.cwd()
const file = 'src/renderer/src/components/orca-plus/secret-put/SecretPutDialog.tsx'

describe('SecretPutDialog localization coverage', () => {
  it('has no copy the coverage gate would reject', () => {
    const reports = collectLocalizationCandidates(
      path.join(root, file),
      readFileSync(path.join(root, file), 'utf8'),
      root
    )
    expect(reports.length).toBeGreaterThan(0)
    const allowlist = JSON.parse(
      readFileSync(path.join(root, 'config/localization-coverage-allowlist.json'), 'utf8')
    )
    expect(findNewCandidates(reports, allowlist)).toEqual([])
  })
})
