// Custom build (codex-fix-skip, owner 23.12): whether one finding's own code sits in an open MR. A report
// section mixes commits already on main with commits of open MRs, so the section as a whole says nothing.
import {
  createHqRepoCommits,
  hqGitLines,
  type HqCommitPlace,
  type HqRepoCommits
} from './hq-commits-open-mr'

export type HqFindingPlace = { file: string; start: number | null; end: number | null }

export type HqFindingOnMr = {
  /** True: Fixer's. False: a fixing chat's. Null: cannot be told, `why` says what stopped it. */
  onMr: boolean | null
  why: string | null
  /** The reviewed commits behind the finding, in the report's order. */
  commits: string[]
  /** Those of them not on the default branch: the fixing chat starts from their branch. */
  unlanded: string[]
  /** The default branch the landed ones are on. */
  main: string | null
}

export type HqFindingOpenMrCheck = (
  repoPath: string,
  finding: { body: string | null; commits: readonly string[] }
) => Promise<HqFindingOnMr>

const PLACE = /^`?([^`]+?)(?::(\d+)(?:[-–](\d+))?)?`?$/
const LINES_ONLY = /^`?(\d+)(?:[-–](\d+))?`?$/
const ALSO = /(?:\bAlso|Ещё здесь): (.+?)\.(?=\s|$)/g
const BLAMED = /^[0-9a-f]{40} \d+ \d+/
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/
// Why: the review itself looks at this many tips and this far around a removed line (review.py).
const TIPS = 4
const REMOVED_NEAR = 3

/** The finding's `file:lines` and every place it lists after «Also:». */
export function hqFindingPlaces(body: string | null): HqFindingPlace[] {
  const text = body ?? ''
  const main = /^`([^`]+)`/.exec(text)?.[1]
  const also = [...text.matchAll(ALSO)].flatMap((match) => (match[1] ?? '').split(/,\s*/))
  const places: HqFindingPlace[] = []
  for (const item of [...(main ? [main] : []), ...also].map((part) => part.trim())) {
    const only = LINES_ONLY.exec(item)
    const match = only ? null : PLACE.exec(item)
    const file = only ? places.at(-1)?.file : match?.[1]
    const [start, end] = only ? [only[1], only[2]] : [match?.[2], match?.[3]]
    if (file) {
      places.push({
        file,
        start: start ? Number(start) : null,
        end: start ? Number(end ?? start) : null
      })
    }
  }
  return places
}

/** All in open MRs, none, or — parts in both, or a part that cannot be read — not known. */
function together(places: readonly (HqCommitPlace | null)[]): boolean | null {
  if (places.length === 0 || places.includes(null)) {
    return null
  }
  const inMr = places.filter((place) => place === 'mr').length
  return inMr === 0 ? false : inMr === places.length ? true : null
}

async function filesOf(
  repoPath: string,
  shas: readonly string[]
): Promise<Map<string, Set<string>> | null> {
  const shown = await hqGitLines(repoPath, [
    '-c',
    'core.quotePath=false',
    'show',
    '--name-only',
    '--no-renames',
    '--format=%x01%H',
    ...shas
  ])
  const files = new Map<string, Set<string>>()
  let current = new Set<string>()
  for (const line of shown ?? []) {
    if (line.startsWith('\u0001')) {
      current = new Set()
      files.set(line.slice(1), current)
    } else {
      current.add(line)
    }
  }
  return shown && files
}

/** The reviewed commits that touched the file, without those another of them already contains. */
async function tipsOf(repoPath: string, touching: readonly string[]): Promise<string[]> {
  const tips = await hqGitLines(repoPath, ['merge-base', '--independent', ...touching])
  return (tips ?? touching.toReversed()).slice(0, TIPS)
}

/** The commits behind these lines at the reviewed tip: who wrote them, and who removed lines beside them. */
async function writersAt(
  repoPath: string,
  tip: string,
  touching: readonly string[],
  place: { file: string; start: number; end: number }
): Promise<string[]> {
  const blamed = await hqGitLines(repoPath, [
    'blame',
    '-w',
    '--porcelain',
    '-L',
    `${place.start},${place.end}`,
    tip,
    '--',
    place.file
  ])
  const writers = new Set(
    (blamed ?? []).filter((line) => BLAMED.test(line)).map((line) => line.slice(0, 40))
  )
  // Why: blame cannot see a removed line — a deleted guard leaves its bug on an old neighbour line.
  for (const sha of touching) {
    const within = ['merge-base', '--is-ancestor', sha, tip]
    if (writers.has(sha) || (sha !== tip && !(await hqGitLines(repoPath, within)))) {
      continue
    }
    const diff = await hqGitLines(repoPath, ['show', '-U0', '--format=', sha, '--', place.file])
    const removedHere = (diff ?? []).some((line) => {
      const hunk = HUNK.exec(line)
      const at = Number(hunk?.[1])
      return hunk?.[2] === '0' && at >= place.start - REMOVED_NEAR && at <= place.end + REMOVED_NEAR
    })
    if (removedHere) {
      writers.add(sha)
    }
  }
  return [...writers]
}

/** The repo path behind a name the review cut short («Also: jobs.py:12»): one reviewed file, else a neighbour of the finding's. */
function fullPath(
  file: string,
  reviewed: readonly string[],
  beside: string | undefined
): string | null {
  if (reviewed.includes(file)) {
    return file
  }
  const [only, ...more] = new Set(reviewed.filter((path) => `/${path}`.endsWith(`/${file}`)))
  if (only) {
    // Why: two files share the short name; unresolved, it starts no second fixer.
    return more.length === 0 ? only : null
  }
  const folder = beside?.includes('/') ? beside.slice(0, beside.lastIndexOf('/') + 1) : ''
  return file.includes('/') ? file : `${folder}${file}`
}

/** Who wrote a place no reviewed commit touched: its lines' authors, or the file's last commit. */
async function writersOf(repoPath: string, tip: string, place: HqFindingPlace): Promise<string[]> {
  const { file, start, end } = place
  return start !== null && end !== null
    ? writersAt(repoPath, tip, [], { file, start, end })
    : ((await hqGitLines(repoPath, ['log', '-1', '--format=%H', tip, '--', file])) ?? [])
}

async function decide(
  repoPath: string,
  repo: HqRepoCommits,
  finding: { body: string | null; commits: readonly string[] }
): Promise<HqFindingOnMr> {
  const unclear = (why: string): HqFindingOnMr => ({
    onMr: null,
    why,
    commits: [],
    unlanded: [],
    main: null
  })
  const unready = await repo.unready()
  if (unready) {
    return unclear(unready)
  }
  const reviewed: string[] = []
  for (const commit of finding.commits) {
    const sha = await repo.sha(commit)
    if (!sha) {
      return unclear(`the reviewed commit ${commit.slice(0, 10)} is not in the repo`)
    }
    reviewed.push(sha)
  }
  const files = reviewed.length > 0 ? await filesOf(repoPath, reviewed) : null
  if (!files) {
    return unclear('the reviewed commits could not be read')
  }
  const behind = new Set<string>()
  let lost: string | null = null
  const answers: (HqCommitPlace | null)[] = []
  const judge = async (shas: readonly string[]): Promise<void> => {
    const own = shas.filter((sha) => reviewed.includes(sha))
    own.forEach((sha) => behind.add(sha))
    const ownPlaces = await Promise.all(own.map((sha) => repo.place(sha)))
    // Why: a reviewed line of an open MR among older ones is that MR's change; the older lines are only its surroundings.
    if (ownPlaces.includes('mr')) {
      answers.push('mr')
      return
    }
    const around = shas.filter((sha) => !own.includes(sha))
    answers.push(...ownPlaces, ...(await Promise.all(around.map((sha) => repo.place(sha)))))
  }
  const untouched: HqFindingPlace[] = []
  const places = hqFindingPlaces(finding.body)
  const reviewedFiles = [...files.values()].flatMap((paths) => [...paths])
  for (const { file: named, start, end } of places) {
    const file = fullPath(named, reviewedFiles, places[0]?.file)
    if (file === null) {
      lost = named
      answers.push(null)
      continue
    }
    const touching = reviewed.filter((sha) => files.get(sha)?.has(file))
    if (touching.length === 0) {
      untouched.push({ file, start, end })
      continue
    }
    const known: string[][] = []
    if (start !== null && end !== null) {
      for (const tip of await tipsOf(repoPath, touching)) {
        const writers = await writersAt(repoPath, tip, touching, { file, start, end })
        // Why: a tip whose lines no reviewed commit wrote is not the revision the finding speaks of.
        if (writers.some((sha) => reviewed.includes(sha))) {
          known.push(writers)
        }
      }
    }
    if (known.length > 0) {
      for (const writers of known) {
        await judge(writers)
      }
    } else {
      for (const sha of touching) {
        await judge([sha])
      }
    }
  }
  if (answers.length === 0) {
    // Why: the finding names no file these commits touched; only a section all on one side answers for it.
    for (const sha of reviewed) {
      await judge([sha])
    }
  } else {
    // Why: a place outside the reviewed changes may still be another open MR's code; the finding is then in both.
    // Why: «Also: the same in the exporter» is prose, not a file; a real path with spaces ends in an extension.
    for (const place of untouched.filter(({ file }) => !/\s/.test(file) || /\.\w+$/.test(file))) {
      let writers: string[] = []
      for (const tip of await tipsOf(repoPath, reviewed)) {
        writers = writers.length > 0 ? writers : await writersOf(repoPath, tip, place)
      }
      if (writers.length === 0) {
        lost = place.file
        answers.push(null)
      }
      await judge(writers)
    }
  }
  const onMr = together(answers)
  const commits = finding.commits.filter((_, index) => behind.has(reviewed[index] ?? ''))
  const unlanded: string[] = []
  for (const commit of commits) {
    const sha = await repo.sha(commit)
    if (sha && (await repo.place(sha)) !== 'landed') {
      unlanded.push(commit)
    }
  }
  const why =
    onMr !== null
      ? null
      : answers.includes(null)
        ? lost
          ? `${lost} cannot be found in the reviewed commits`
          : 'the open MRs could not be read'
        : 'its code is partly in an open MR'
  return { onMr, why, commits, unlanded, main: await repo.main() }
}

/** The check for one routing pass; a repo is fetched once however many findings it has. */
export function createHqFindingOpenMrCheck(options: {
  fetch: boolean
  openReview?: (repoPath: string, branch: string) => Promise<boolean | null>
}): HqFindingOpenMrCheck {
  const repos = new Map<string, HqRepoCommits>()
  return (repoPath, finding) => {
    const repo = repos.get(repoPath) ?? createHqRepoCommits(repoPath, options)
    repos.set(repoPath, repo)
    return decide(repoPath, repo, finding)
  }
}
