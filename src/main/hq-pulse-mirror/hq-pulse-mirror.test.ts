import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqPulseMirror, type HqPulseMirrorDeps } from './hq-pulse-mirror'

// Made-up people and decisions; the HQ is a throwaway folder.
const dirs: string[] = []
const dbs: PulseDb[] = []
const hqs = new Map<PulseDb, string>()
const hqOf = (db: PulseDb): string => hqs.get(db) ?? ''

function setup(options: { dirty?: boolean; hq?: string | null; db?: PulseDb | null } = {}) {
  const hq = mkdtempSync(join(tmpdir(), 'orca-hq-pulse-'))
  dirs.push(hq)
  mkdirSync(join(hq, 'projects'))
  writeFileSync(join(hq, 'projects', 'app-a.md'), '# app-a\n')
  let tick = Date.parse('2026-09-28T09:00:00')
  let id = 0
  const db =
    options.db === undefined
      ? new PulseDb(':memory:', { now: () => (tick += 60_000), newId: () => `id-${++id}` })
      : options.db
  if (db) {
    dbs.push(db)
    hqs.set(db, hq)
  }
  const git: string[][] = []
  const deps: HqPulseMirrorDeps = {
    hqPath: () => (options.hq === undefined ? hq : options.hq),
    openDb: () => db,
    git: async (args) => {
      git.push([...args])
      return {
        code: 0,
        stdout: args[0] === 'status' && options.dirty ? ' M x.md\n' : '',
        stderr: ''
      }
    },
    log: () => {},
    debounceMs: 5
  }
  return { hq, db: db!, git, mirror: createHqPulseMirror(deps) }
}

const read = (hq: string, rel: string): string => readFileSync(join(hq, rel), 'utf8')

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('HQ pulse mirror', () => {
  it('writes a decision page and its person page, marks it, and commits only those files', async () => {
    const { hq, db, git, mirror } = setup()
    const ann = db.upsertPerson({ name: 'Ann', role: 'PM', slackUserId: 'U1' })
    db.logDecision({
      title: 'Ship on Monday',
      body: 'After QA.',
      project: 'app-a',
      personId: ann.id,
      source: 'agent'
    })
    expect(await mirror.runNow()).toBe('committed')

    const [decision] = db.listDecisions()
    expect(decision?.mirroredPath).toBe('decisions/2026-09-28-ship-on-monday.md')
    const page = read(hq, 'decisions/2026-09-28-ship-on-monday.md')
    expect(page).toContain('# Ship on Monday')
    expect(page).toContain('After QA.')
    expect(page).toContain('- **Project:** [app-a](../projects/app-a.md)')
    expect(page).toContain('- **With:** [Ann](../people/ann.md)')
    const person = read(hq, 'people/ann.md')
    expect(person).toContain('- **Role:** PM')
    expect(person).toContain(
      '[2026-09-28 Ship on Monday](../decisions/2026-09-28-ship-on-monday.md)'
    )
    expect(git.at(-2)).toEqual([
      'add',
      '--',
      'decisions/2026-09-28-ship-on-monday.md',
      'people/ann.md'
    ])
    expect(git.at(-1)?.slice(0, 3)).toEqual(['commit', '-q', '-m'])

    git.length = 0
    expect(await mirror.runNow()).toBe('unchanged')
    expect(git.map((args) => args[0])).toEqual(['status'])
  })

  it('leaves approvals of drafts out of HQ', async () => {
    const { hq, db, mirror } = setup()
    const draft = db.addDraft({ kind: 'message', body: 'hi', source: 'agent' }).record
    db.decideDraft(draft.id, 'approved')
    expect(await mirror.runNow()).toBe('unchanged')
    expect(readdirSync(join(hq, 'decisions'))).toEqual([])
  })

  it('updates only the marked block of a person page and keeps the owner notes', async () => {
    const { hq, db, mirror } = setup()
    const ann = db.upsertPerson({ name: 'Ann', role: 'PM' })
    await mirror.runNow()
    writeFileSync(join(hq, 'people/ann.md'), `${read(hq, 'people/ann.md')}Prefers mornings.\n`)
    db.upsertPerson({ id: ann.id, name: 'Ann', role: 'Head of product' })
    expect(await mirror.runNow()).toBe('committed')
    const page = read(hq, 'people/ann.md')
    expect(page).toContain('- **Role:** Head of product')
    expect(page).toContain('Prefers mornings.')
  })

  it('leaves a person page alone once the owner removed the markers', async () => {
    const { hq, db, mirror } = setup()
    const ann = db.upsertPerson({ name: 'Ann' })
    await mirror.runNow()
    writeFileSync(
      join(hq, 'people/ann.md'),
      `---\npulse_person_id: "${ann.id}"\n---\n# Ann, by hand\n`
    )
    db.upsertPerson({ id: ann.id, name: 'Ann', role: 'PM' })
    expect(await mirror.runNow()).toBe('unchanged')
    expect(read(hq, 'people/ann.md')).toContain('# Ann, by hand')
  })

  it('keeps a renamed person on their page and gives a namesake another one', async () => {
    const { hq, db, mirror } = setup()
    const ann = db.upsertPerson({ name: 'Ann' })
    await mirror.runNow()
    db.upsertPerson({ id: ann.id, name: 'Ann Lee' })
    const other = db.upsertPerson({ name: 'Ann' })
    await mirror.runNow()
    expect(readdirSync(join(hq, 'people')).sort()).toEqual([
      `ann-${other.id.slice(0, 8)}.md`,
      'ann.md'
    ])
  })

  it('names a Russian decision readably and never overwrites an existing page', async () => {
    const { hq, db, mirror } = setup()
    db.logDecision({ title: 'Выкатываем в понедельник', source: 'agent' })
    db.logDecision({ title: 'Выкатываем в понедельник', source: 'agent' })
    await mirror.runNow()
    expect(readdirSync(join(hq, 'decisions')).sort()).toEqual([
      '2026-09-28-выкатываем-в-понедельник-2.md',
      '2026-09-28-выкатываем-в-понедельник.md'
    ])
  })

  it('adopts a page written before a crash instead of writing a second one', async () => {
    const { hq, db, mirror } = setup()
    const decision = db.logDecision({ title: 'Keep it', source: 'agent' })
    mkdirSync(join(hq, 'decisions'), { recursive: true })
    writeFileSync(
      join(hq, 'decisions/old-name.md'),
      `---\npulse_decision_id: "${decision.id}"\n---\n# Keep it\n`
    )
    await mirror.runNow()
    expect(readdirSync(join(hq, 'decisions'))).toEqual(['old-name.md'])
    expect(db.listDecisions()[0]?.mirroredPath).toBe('decisions/old-name.md')
  })

  it('writes but does not commit into an HQ with the owner’s changes', async () => {
    const { hq, db, git, mirror } = setup({ dirty: true })
    db.logDecision({ title: 'Pause', source: 'agent' })
    expect(await mirror.runNow()).toBe('left-uncommitted')
    expect(existsSync(join(hq, 'decisions/2026-09-28-pause.md'))).toBe(true)
    expect(git.some((args) => args[0] === 'commit')).toBe(false)
  })

  describe('work cards', () => {
    const planText = [
      '# LEAD · Acme rollout',
      "Lead chat: chat/lead-acme (aaaaaaaa) · started 2026-12-10 · Ann's go: «ship the acme rollout this week» (note)",
      '',
      '| # | Task | Project | Chat | Status / waiting for | Budget $ | Check |',
      '|---|---|---|---|---|---|---|',
      '| T1 | Scout | acme | ? | DONE | 5 | x |',
      '| T2 | Build | acme | ? | идёт | 5 | x |',
      '',
      '## Decisions',
      '- 10.12 Lead: base branch custom',
      ''
    ].join('\n')
    // Cards live under the test HQ's runs/, as syncFromRuns would put them.
    const sync = (db: PulseDb, text = planText, key = '2026-12-10-acme') =>
      db.works.sync([{ key, path: join(hqOf(db), 'runs', `${key}.md`), text, mtime: Date.now() }])

    it('writes a page per work, commits it, and rewrites nothing when the card is unchanged', async () => {
      const { hq, db, git, mirror } = setup()
      sync(db)
      expect(await mirror.runNow()).toBe('committed')
      const page = read(hq, 'works/2026-12-10-acme.md')
      expect(page).toContain('pulse_work_key: "2026-12-10-acme"')
      expect(page).toContain('# Acme rollout')
      expect(page).toContain('<!-- orca-pulse:work -->')
      expect(page).toContain('- **Goal (lead):** ship the acme rollout this week')
      expect(page).toContain('[x] T1 — DONE')
      expect(page).toContain('[ ] T2 — идёт')
      expect(git.at(-2)).toEqual(['add', '--', 'works/2026-12-10-acme.md'])
      git.length = 0
      expect(await mirror.runNow()).toBe('unchanged')
    })

    it('marks the page of a gone plan and makes no page for a gone plan without one (HX T2f)', async () => {
      const { hq, db, mirror } = setup()
      mkdirSync(join(hq, 'runs'))
      writeFileSync(join(hq, 'runs', '2026-12-10-acme.md'), planText)
      writeFileSync(join(hq, 'runs', '2026-12-10-beta.md'), planText)
      expect(await mirror.runNow()).toBe('committed')
      rmSync(join(hq, 'works', '2026-12-10-beta.md'))
      rmSync(join(hq, 'runs', '2026-12-10-acme.md'))
      rmSync(join(hq, 'runs', '2026-12-10-beta.md'))
      expect(await mirror.runNow()).toBe('committed')
      expect(read(hq, 'works/2026-12-10-acme.md')).toContain('- **Plan gone:** ')
      expect(existsSync(join(hq, 'works', '2026-12-10-beta.md'))).toBe(false)
      expect(db.works.list()).toEqual([])
    })

    it('replaces only the marked block and keeps the owner text outside it', async () => {
      const { hq, db, mirror } = setup()
      sync(db)
      await mirror.runNow()
      const file = 'works/2026-12-10-acme.md'
      const edited = read(hq, file).replace('# Acme rollout\n', '# Acme rollout\nOwner intro.\n')
      writeFileSync(join(hq, file), `${edited}Owner outro.\n`)
      sync(db, planText.replace('| идёт |', '| DONE |'))
      expect(await mirror.runNow()).toBe('committed')
      const page = read(hq, file)
      expect(page).toContain('Owner intro.')
      expect(page).toContain('Owner outro.')
      expect(page).toContain('[x] T2 — DONE')
      expect(page.match(/orca-pulse:work/g)).toHaveLength(1)
    })

    it('leaves a page without markers, or one that belongs to another key, untouched', async () => {
      const { hq, db, mirror } = setup()
      mkdirSync(join(hq, 'works'))
      writeFileSync(
        join(hq, 'works/by-hand.md'),
        '---\npulse_work_key: "by-hand"\n---\n# by hand\n'
      )
      writeFileSync(join(hq, 'works/other.md'), '---\npulse_work_key: "x"\n---\n# other\n')
      sync(db, planText, 'by-hand')
      sync(db, planText, 'other')
      await mirror.runNow()
      expect(read(hq, 'works/by-hand.md')).toContain('# by hand')
      expect(read(hq, 'works/by-hand.md')).not.toContain('orca-pulse')
      expect(read(hq, 'works/other.md')).toContain('# other')
      expect(read(hq, 'works/other.md')).not.toContain('orca-pulse')
    })

    it('mirrors only the plans of this HQ and keeps CRLF pages in CRLF', async () => {
      const { hq, db, mirror } = setup()
      db.works.sync([
        { key: 'old-hq', path: '/other-hq/runs/old-hq.md', text: planText, mtime: Date.now() }
      ])
      sync(db)
      await mirror.runNow()
      expect(readdirSync(join(hq, 'works'))).toEqual(['2026-12-10-acme.md'])
      const file = 'works/2026-12-10-acme.md'
      writeFileSync(join(hq, file), read(hq, file).replace(/\n/g, '\r\n'))
      sync(db, planText.replace('| идёт |', '| DONE |'))
      expect(await mirror.runNow()).toBe('committed')
      const page = read(hq, file)
      expect(page).toContain('[x] T2 — DONE')
      expect(page.replace(/\r\n/g, '')).not.toContain('\n')
    })

    it('reads the Lead plans from HQ/runs on its own', async () => {
      const { hq, mirror } = setup()
      mkdirSync(join(hq, 'runs'))
      writeFileSync(join(hq, 'runs/2026-12-10-acme.md'), planText)
      expect(await mirror.runNow()).toBe('committed')
      expect(read(hq, 'works/2026-12-10-acme.md')).toContain('# Acme rollout')
    })

    it('gives a colliding key its own page and keeps updating both', async () => {
      const { hq, db, mirror } = setup()
      const both = () => {
        sync(db, planText, 'acme')
        sync(db, planText.replace('| идёт |', '| DONE |'), 'acme!')
      }
      both()
      await mirror.runNow()
      const keys = () =>
        readdirSync(join(hq, 'works'))
          .map((name) => /pulse_work_key: "(.*)"/.exec(read(hq, `works/${name}`))?.[1])
          .sort()
      expect(keys()).toEqual(['acme', 'acme!'])
      db.works.sync([
        {
          key: 'acme',
          path: join(hq, 'runs', 'acme.md'),
          text: planText.replace('| идёт |', '| ждём Ann |'),
          mtime: Date.now()
        }
      ])
      expect(await mirror.runNow()).toBe('committed')
      expect(keys()).toEqual(['acme', 'acme!'])
    })

    it('does not write through a link, and a quoted marker does not split the block', async () => {
      const { hq, db, mirror } = setup()
      const outside = mkdtempSync(join(tmpdir(), 'orca-hq-outside-'))
      dirs.push(outside)
      mkdirSync(join(hq, 'works'))
      symlinkSync(join(outside, 'x.md'), join(hq, 'works/linked.md'))
      sync(db, planText, 'linked')
      sync(
        db,
        planText.replace('base branch custom', 'say <!-- /orca-pulse:end --> twice'),
        'quoted'
      )
      await mirror.runNow()
      expect(existsSync(join(outside, 'x.md'))).toBe(false)
      await mirror.runNow()
      const page = read(hq, 'works/quoted.md')
      expect(page.split('<!-- /orca-pulse:end -->')).toHaveLength(2)
      sync(
        db,
        planText.replace('base branch custom', 'say <!-- /orca-pulse:end --> thrice'),
        'quoted'
      )
      await mirror.runNow()
      expect(read(hq, 'works/quoted.md').match(/orca-pulse:work -->/g)).toHaveLength(1)
    })

    it('never lets a key leave the works folder', async () => {
      const { hq, db, mirror } = setup()
      sync(db, planText, '..')
      await mirror.runNow()
      expect(readdirSync(join(hq, 'works'))).toEqual(['work.md'])
    })
  })

  it('does nothing without an HQ folder or a pulse database', async () => {
    expect(await setup({ hq: null }).mirror.runNow()).toBe('off')
    expect(await setup({ hq: '/nonexistent/hq' }).mirror.runNow()).toBe('off')
    expect(await setup({ db: null }).mirror.runNow()).toBe('no-db')
  })
})
