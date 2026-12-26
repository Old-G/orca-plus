import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listHqWikiEntries, readHqRunsPage, readHqWikiPage } from './hq-wiki-files'

let root: string
let hq: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hq-wiki-'))
  hq = join(root, 'hq')
  for (const dir of [
    'wiki',
    'projects/_archive',
    'chats/work',
    '.git',
    'scripts',
    'page-templates'
  ]) {
    mkdirSync(join(hq, dir), { recursive: true })
  }
  writeFileSync(join(hq, 'CLAUDE.md'), '# HQ\n')
  writeFileSync(join(hq, 'wiki', 'index.md'), '# Index\n')
  writeFileSync(join(hq, 'projects', 'shop.md'), '---\nproject: shop\n---\n\n# Shop — store\n')
  writeFileSync(join(hq, 'projects', 'untitled.md'), 'no heading\n')
  writeFileSync(join(hq, 'projects', '_archive', 'old.md'), '# Old\n')
  writeFileSync(join(hq, 'chats', 'work', 'CLAUDE.md'), '# Chat\n')
  writeFileSync(join(hq, '.git', 'notes.md'), '# Git\n')
  writeFileSync(join(hq, 'scripts', 'README.md'), '# Scripts\n')
  writeFileSync(join(hq, 'page-templates', 'project.md'), '# <Display name>\n')
  writeFileSync(join(root, 'secret.md'), '# Outside\n')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('listHqWikiEntries', () => {
  it('lists the pages with their headings, skipping chats, scripts, templates, git and the archive', async () => {
    expect(await listHqWikiEntries(hq)).toEqual([
      { path: 'CLAUDE.md', title: 'HQ' },
      { path: 'projects/shop.md', title: 'Shop — store' },
      { path: 'projects/untitled.md', title: 'untitled' },
      { path: 'wiki/index.md', title: 'Index' }
    ])
  })
})

describe('readHqWikiPage', () => {
  it('reads a page inside HQ', async () => {
    expect(await readHqWikiPage(hq, 'wiki/index.md')).toBe('# Index\n')
  })

  it('refuses anything outside HQ or not markdown', async () => {
    symlinkSync(join(root, 'secret.md'), join(hq, 'wiki', 'link.md'))
    await expect(readHqWikiPage(hq, '../secret.md')).rejects.toThrow('Not an HQ page.')
    await expect(readHqWikiPage(hq, 'wiki/link.md')).rejects.toThrow('Not an HQ page.')
    await expect(readHqWikiPage(hq, 'hq.yaml')).rejects.toThrow('Not an HQ page.')
  })
})

describe('readHqRunsPage', () => {
  beforeEach(() => {
    mkdirSync(join(hq, 'runs', 'acme'), { recursive: true })
    mkdirSync(join(root, 'elsewhere'))
    writeFileSync(join(hq, 'runs', 'acme', 'T1.md'), '# T1\n')
    writeFileSync(join(hq, 'runs', 'data.json'), '{}')
    writeFileSync(join(hq, '.env'), 'KEY=1\n')
    writeFileSync(join(root, 'elsewhere', 'page.md'), '# Outside\n')
  })

  it('reads a page of runs/ by its path from HQ or its whole path', async () => {
    expect(await readHqRunsPage(hq, 'runs/acme/T1.md')).toBe('# T1\n')
    expect(await readHqRunsPage(hq, join(hq, 'runs', 'acme', 'T1.md'))).toBe('# T1\n')
  })

  it('refuses whatever is not a page inside runs/, also behind a link', async () => {
    symlinkSync(join(root, 'secret.md'), join(hq, 'runs', 'file.md'))
    symlinkSync(join(root, 'elsewhere'), join(hq, 'runs', 'folder'))
    symlinkSync(join(hq, 'wiki', 'index.md'), join(hq, 'runs', 'wiki.md'))
    symlinkSync(join(hq, '.env'), join(hq, 'runs', 'env.md'))
    for (const path of [
      'runs/../wiki/index.md',
      'runs/acme/../../../secret.md',
      `${hq}/runs/../CLAUDE.md`,
      'wiki/index.md',
      join(root, 'secret.md'),
      'runs/file.md',
      'runs/folder/page.md',
      'runs/wiki.md',
      'runs/env.md',
      'runs/data.json',
      'runs'
    ]) {
      await expect(readHqRunsPage(hq, path), path).rejects.toThrow('Only a page inside runs/')
    }
  })

  it('refuses every page when runs/ itself leads out of HQ', async () => {
    rmSync(join(hq, 'runs'), { recursive: true })
    symlinkSync(join(root, 'elsewhere'), join(hq, 'runs'))
    for (const path of ['runs/page.md', join(hq, 'runs', 'page.md')]) {
      await expect(readHqRunsPage(hq, path), path).rejects.toThrow('Only a page inside runs/')
    }
  })

  it('a link inside HQ named like a page does not open what is not one', async () => {
    symlinkSync(join(hq, '.env'), join(hq, 'wiki', 'env.md'))
    await expect(readHqWikiPage(hq, 'wiki/env.md')).rejects.toThrow('Not an HQ page.')
  })
})
