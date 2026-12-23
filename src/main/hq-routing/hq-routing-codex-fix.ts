// Custom build (hq-plus-routing): which Codex findings get a fixing chat now — the evening's open
// rows the routing rules send (P0–P2 since 20.12) nobody took yet, one chat per project and day — and what that chat is told.
import { type HqAutonomyConfig, hqCodexFixFor, hqCodexFixSkipped } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { hqThreadAddress } from '../../shared/hq-journal'
import type { HqRouteAction, HqRouting } from '../../shared/hq-routing'
import { hqFindingRuleFor } from './hq-routing-rules'
import { hqUnclearMrActions } from './hq-routing-unclear-mr'

const LEVEL = /^\[P(\d)\]/
const WHERE_FILE = /^`([^`]+?)(?::\d+(?:-\d+)?)?`/
const BUG_CLASS = /\bClass: ([A-Za-z0-9][\w-]*)\./

/** Custom build (hq-review-ship): a finding back after this many fixing chats goes to the owner instead. */
export const HQ_CODEX_FIX_MAX_ROUNDS = 3

export function hqFindingLevel(entry: Pick<HqJournalEntry, 'title'>): number | null {
  const match = LEVEL.exec(entry.title)
  return match ? Number(match[1]) : null
}

/** Ids with the most serious first, so a chat fixes P0/P1 before it reaches the P2. */
export function hqBySeverity(
  findings: readonly HqJournalEntry[],
  ids: readonly string[]
): string[] {
  const level = new Map(findings.map((finding) => [finding.id, hqFindingLevel(finding) ?? 9]))
  return ids.toSorted((a, b) => (level.get(a) ?? 9) - (level.get(b) ?? 9))
}

/**
 * Custom build (hq-review-ship): the finding's project, file and bug class, as the review writes its body
 * (`` `file:lines` ``, then «Class: <slug>.»); null for a report that names no class.
 */
export function hqFindingKey(entry: Pick<HqJournalEntry, 'project' | 'body'>): string | null {
  const body = entry.body ?? ''
  const file = WHERE_FILE.exec(body)?.[1]
  const bugClass = BUG_CLASS.exec(body)?.[1]
  return entry.project && file && bugClass
    ? `${entry.project}|${file}|${bugClass.toLowerCase()}`
    : null
}

/** Custom build (hq-review-ship): how many fixing chats (threads) took a finding of each key already. */
export function hqFixRounds(rows: readonly HqJournalEntry[]): Map<string, number> {
  const chats = new Map<string, Set<string>>()
  for (const row of rows) {
    const key = row.address === null ? null : hqFindingKey(row)
    if (key && row.address) {
      chats.set(key, (chats.get(key) ?? new Set()).add(row.address))
    }
  }
  return new Map([...chats].map(([key, threads]) => [key, threads.size]))
}

/** The owner's day, `YYYY-MM-DD` in local time. */
export function hqLocalDay(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function hqStartOfDay(at: number): number {
  const date = new Date(at)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export function hqCodexFixAddress(project: string, at: number): string {
  return (
    hqThreadAddress(project, `codex-fix-${hqLocalDay(at)}`) ?? `chat/codex-fix-${hqLocalDay(at)}`
  )
}

export type HqCodexFixPlanInput = {
  routing: HqRouting
  now: number
  /** Open review.finding rows. */
  findings: readonly HqJournalEntry[]
  autonomy: HqAutonomyConfig
  /** The fixing chat each project got today. */
  today: ReadonlyMap<string, { sessionId: string; address: string }>
  freePercent: number | null
  /** The owner ran it by hand: the hour and the Claude limit do not hold it back. */
  manual: boolean
  /** Replaces the rules' `since`, for a dry run over the past. */
  since?: number
  /** Custom build (hq-review-ship): fixing chats each finding key already went to (hqFixRounds). */
  rounds?: ReadonlyMap<string, number>
  /** Custom build (codex-fix-skip, owner 20.12): findings of a codex_fix_skip project in no open MR — a chat takes them. */
  outsideMr?: ReadonlySet<string>
  /** Custom build (codex-fix-skip, owner 23.12): findings nobody can place, with why — no chat, but shown. */
  unclearMr?: ReadonlyMap<string, string>
}

/** Custom build (codex-fix-skip, owner 20.12): Fixer fixes only open MRs; a finding outside one stays Orca+'s. */
export function hqLeftToFixer(
  autonomy: HqAutonomyConfig,
  finding: Pick<HqJournalEntry, 'id' | 'project'>,
  outsideMr: ReadonlySet<string> | undefined
): boolean {
  return (
    !!finding.project && hqCodexFixSkipped(autonomy, finding.project) && !outsideMr?.has(finding.id)
  )
}

export function planHqCodexFix(input: HqCodexFixPlanInput): HqRouteAction[] {
  const dayStart = hqStartOfDay(input.now)
  const byProject = new Map<string, { workspace: string; ids: string[] }>()
  const rethink = new Map<string, { workspace: string; ids: string[] }>()
  const leftToFixer: HqJournalEntry[] = []
  for (const finding of input.findings) {
    const level = hqFindingLevel(finding)
    const rule = level === null ? null : hqFindingRuleFor(input.routing, level)
    const since = input.since ?? rule?.since ?? null
    const due =
      input.manual ||
      !rule ||
      rule.atMinute === null ||
      input.now >= dayStart + rule.atMinute * 60_000
    if (
      !rule ||
      rule.do !== 'open_session' ||
      !due ||
      finding.status !== 'open' ||
      finding.address !== null ||
      !finding.project ||
      (since !== null && finding.at < since)
    ) {
      continue
    }
    if (hqLeftToFixer(input.autonomy, finding, input.outsideMr)) {
      leftToFixer.push(finding)
      continue
    }
    // Why: the same mistake back after three fixes means the approach is wrong; a fourth chat would loop.
    const key = hqFindingKey(finding)
    const target =
      key && (input.rounds?.get(key) ?? 0) >= HQ_CODEX_FIX_MAX_ROUNDS ? rethink : byProject
    const group = target.get(finding.project) ?? { workspace: finding.workspace, ids: [] }
    group.ids.push(finding.id)
    target.set(finding.project, group)
  }
  const rethinkActions = [...rethink].map(([project, { workspace, ids }]): HqRouteAction => ({
    kind: 'rethink',
    project,
    workspace,
    findings: ids,
    level: hqCodexFixFor(input.autonomy, project).level,
    address: null,
    sessionId: null,
    note: `back after ${HQ_CODEX_FIX_MAX_ROUNDS} fixes — rethink the approach`
  }))
  const limitOk =
    input.manual ||
    (input.freePercent !== null && input.freePercent >= input.routing.minFreePercent)
  // Why: an unread limit must not hold the evening forever; it lets one fixing chat through, no more.
  let unreadAllowance = input.freePercent === null && input.today.size === 0 ? 1 : 0
  // Why (Codex 20.12): an unread limit lets one chat through — it goes to the project with the most serious finding.
  const levelOf = new Map(input.findings.map((f) => [f.id, hqFindingLevel(f) ?? 9]))
  const worst = (ids: readonly string[]): number =>
    Math.min(...ids.map((id) => levelOf.get(id) ?? 9))
  const fallback = [...byProject]
    .filter(
      ([project]) => !input.today.has(project) && hqCodexFixFor(input.autonomy, project).level > 0
    )
    .toSorted(([, a], [, b]) => worst(a.ids) - worst(b.ids))[0]?.[0]
  const fixActions = [...byProject].map(([project, { workspace, ids }]): HqRouteAction => {
    const { level, note, refused } = hqCodexFixFor(input.autonomy, project)
    const today = input.today.get(project)
    const base = { project, workspace, findings: hqBySeverity(input.findings, ids), level }
    if (level === 0) {
      return { ...base, kind: 'suggest', address: null, sessionId: null, note, refused }
    }
    if (today) {
      return { ...base, kind: 'continue', ...today, note: null }
    }
    if (!limitOk && unreadAllowance > 0 && project === fallback) {
      unreadAllowance -= 1
      return {
        ...base,
        kind: 'open',
        address: hqCodexFixAddress(project, input.now),
        sessionId: null,
        note: 'Claude usage is unread — one fixing chat this evening'
      }
    }
    if (!limitOk) {
      return {
        ...base,
        kind: 'wait',
        address: null,
        sessionId: null,
        note:
          input.freePercent === null
            ? 'Claude usage is unread'
            : `Claude limit ${Math.round(input.freePercent)}% free < ${input.routing.minFreePercent}%`
      }
    }
    return {
      ...base,
      kind: 'open',
      address: hqCodexFixAddress(project, input.now),
      sessionId: null,
      note: null
    }
  })
  return [
    ...fixActions,
    ...rethinkActions,
    ...hqUnclearMrActions(input.autonomy, leftToFixer, input.unclearMr)
  ]
}

/** The commits the evening review read for the section holding these findings; short shas. */
export function hqReviewedCommits(report: string, titles: readonly string[]): string[] {
  const sections = report.split(/^(?=## )/m)
  // Why: a journal title is cut at its limit with «…»; the report line holds the whole of it.
  const heads = titles.map((title) => `**${title.replace(/…$/, '')}`)
  const section = sections.find((text) => heads.some((head) => text.includes(head)))
  if (!section) {
    return []
  }
  const listed = /^Коммиты: (.+)$/m.exec(section)?.[1] ?? section.split('\n')[0] ?? ''
  return [...listed.matchAll(/`([0-9a-f]{7,40})`/g)].map((match) => match[1] ?? '')
}

const LEVEL_RULES: Readonly<Record<number, string>> = {
  1: 'Уровень проекта 1: работай только в этом worktree, коммиты локальные — ничего не пушь и не открывай MR.',
  2: 'Уровень проекта 2: можно запушить свою ветку и открыть MR/PR по правилам проекта; не вливай.'
}

/** Orca+ itself: its ship restarts the owner's app with every chat in it, so a fixing chat leaves it. */
const ORCA_PLUS_PROJECT = 'orca-custom'

/** Custom build (hq-codex-fix-ships 25.11, hq-codex-fix-ship-all 05.12, owner: «всегда выкатывать, сразу на прод и
 *  закрывать задачи»): at level 3 a green head and Codex with no blockers are enough — the chat merges, deploys (a CI
 *  deploy on merge is the deploy), closes its task and ends so Orca+ closes it; prod DB, money and red still ask. */
function shipRules(project: string, address: string): string[] {
  const ask = `\`orca hq report --address ${address} --done "<что готово>" --ask "Влить и выкатить <MR>?" --options "да|нет"\``
  return [
    'Уровень проекта 3: вливаешь и выкатываешь сам, «да» владельца не ждёшь, когда всё зелёное:',
    '1. Запушь ветку и открой MR/PR по правилам проекта; задачу трекера упоминай без закрывающих слов (Fixes/Closes) — ни в MR/PR, ни в сообщениях коммитов, ни в сообщении вливания (squash/merge), даже если правила проекта их велят: такое слово закрывает задачу при вливании, до выкатки; её закрывает шаг 8 после проверки.',
    '2. Дождись пайплайна на голове MR в этом же ходу (until-цикл или Monitor); красный — почини или опиши в отчёте.',
    '3. Ревью второй моделью по скиллу `lh-review-close-mr` (Codex); P0/P1 — почини всё одним коммитом и повтори один раз. Третьего круга нет (`codex-api review` выходит с кодом 4): остались P0/P1 — почини с тестом; деньги, права, клиенты, прод-данные — не вливай, вырежи или выключи кусок и спроси владельца; остальное — вливай на зелёном пайплайне, но сначала заведи задачу на остаток по правилам проекта и поставь ссылку в MR; находку закрытой не отмечай. Задачу завести негде — не вливай, спроси владельца.',
    '4. Пайплайн на голове зелёный и у Codex нет блокеров — возьми merge-slot и сделай rebase (ниже).',
    `5. Rebase сдвинул голову — запушь её, дождись зелёного пайплайна (все обязательные проверки) на новой голове; вливаешь только ту голову, что прошла пайплайн. Сверь дифф до и после rebase через \`git range-diff\`: не изменился — ревью уже есть. Изменился (конфликты правил руками) — ревью этих строк не видело: прогони \`codex-api review\` ещё раз; вместо нового ревью пришёл старый вердикт («ревью уже было», даже с кодом 0) или круги кончились — новые строки не проверены: покрой эти места тестом, а если они про деньги, права, клиентов или прод-данные — не вливай, спроси владельца. Пока ждёшь, продлевай слот \`orca hq merge-slot take ${project}\` каждые 10 минут; перед вливанием — ещё раз. Ответ не «slot renewed» (слот у другого чата или взят заново после перерыва) — слот терялся, вернись к шагу 4 на свежей целевой ветке.`,
    `6. Перед вливанием и перед выкаткой перечитай уровень: \`orca hq context --project ${project}\` (вторая строка, «фиксер Codex: N»); нет этого поля или N ниже 3 — сам не вливай и не выкатывай, спроси владельца (ниже).`,
    project === ORCA_PLUS_PROJECT
      ? '7. Orca+ не выкатывай: выкатка перезапускает приложение владельца со всеми чатами; влитое уйдёт со следующей выкаткой — так и напиши в отчёте.'
      : '7. Сразу выкати по правилам проекта: сервис на сервере LH — по скиллу `lh-server-ssh` (до выкатки сверь сервер с origin/main, после — логи, здоровье и что сервис отдаёт влитый коммит или более новый с ним, где фикс не откачен: sha/версия). Вливание само катит прод из CI — это и есть выкатка: дождись успешной джобы деплоя на прод — для влитого коммита или более нового, в котором он есть, — и проверь, что сервис отдаёт именно эту ревизию (sha/версия, логи, здоровье) и что фикс в ней есть, не откачен более поздним коммитом.',
    project === ORCA_PLUS_PROJECT
      ? '8. Влито — задачу трекера по этим коммитам (номер в коммите, ветке или MR), если фикс закрывает её целиком, закрой в этом же ходу по правилам из CLAUDE.md (не целиком — только комментарий о сделанном): комментарий со ссылкой на MR и строкой «выкатка — со следующей выкаткой Orca+», статус; чужую задачу — только комментарием.'
      : '8. Выкатка проверена — задачу трекера по этим коммитам (номер в коммите, ветке или MR), если фикс закрывает её целиком, закрой в этом же ходу по правилам из CLAUDE.md (не целиком — только комментарий о сделанном): комментарий со ссылками на MR и выкатку, статус; чужую задачу — только комментарием. Не выкачено — задачу не закрывай, напиши в ней, что мешает.',
    '9. Первой строкой итога: «Выкачено, проверено <что увидел>» или «Не выкачено: <почему>». Последней строкой — «Чат можно закрывать» (Orca+ закроет чат сама) или «Не закрывай: жду <что>».',
    `Не вливай и не выкатывай сам — спроси владельца ${ask} и остановись, только если: уровень фиксера ниже 3 (шаг 6); правка или то, что уйдёт на прод вместе с ней, трогает прод-БД (миграции, запись в живые данные) или деньги (оплаты, списания, цены) — когда вливание или твоя выкатка катит прод, прямо перед ним прочитай сами изменения: весь \`git diff <ревизия, которую отдаёт прод>..<коммит, который уйдёт на прод>\`, не только сообщения коммитов, и что сделает сама джоба деплоя (миграции, запись в прод-БД) (не превью; цель сдвинулась после проверки — проверь заново; ревизию прода или этот коммит не установить — спроси; вливание, которое само катит прод, — только если провайдер откажет во вливании, когда голова или цель сдвинулись после проверки (GitLab: fast-forward merge с \`--sha\`; GitHub: обязательная актуальность ветки с целью и \`--match-head-commit\`); такой гарантии нет — спроси; выкатывают ровно проверенный sha, не ветку: деплой, который берёт ветку на момент запуска или иначе не привязан к этому sha, — спроси), а вливание без выкатки (Orca+) — только саму правку; после твоих починок пайплайн или ревью всё ещё красные.`,
    'Сообщения людям — только через Approve.'
  ]
}

function levelRules(level: number, project: string, address: string): string[] {
  return level === 3
    ? shipRules(project, address)
    : [
        LEVEL_RULES[level] ?? LEVEL_RULES[1] ?? '',
        'Прод (деплой, живые данные, прод-флоу) и выкатку Orca+ не трогай — только после «да» владельца. Сообщения людям — только через Approve.',
        'Свою часть сделал — в итоге скажи, кто вливает и выкатывает, и последней строкой «Чат можно закрывать».'
      ]
}

/** Custom build (hq-fix-now-all): how a fixing chat merges beside other chats of the same project. */
function mergeRules(project: string, address: string): string[] {
  return [
    'Рядом могут работать другие чаты этого проекта. Перед вливанием (или пушем в общую ветку):',
    `1. \`orca hq merge-slot take ${project}\` — занято другим чатом: подожди 2 минуты и повтори (до 30 минут);`,
    `2. получил слот — подтяни свежую целевую ветку, сделай rebase, снова прогони тесты; после rebase и после тестов повтори \`orca hq merge-slot take ${project}\` — это продлевает слот ещё на 30 минут;`,
    `3. влей по правилам проекта, потом \`orca hq merge-slot release ${project}\` — и при ошибке тоже.`,
    `Что меняли другие: \`orca hq events --project ${project} --since 1d\`; написать чату — \`orca chat send <адрес> "<текст>"\` (твой адрес: ${address}).`
  ]
}

/** Custom build (hq-fix-p2, owner 20.12): the report's P2 are fixed; new P2 from this chat's own MR review are not, or it never ends. */
const P2_RULES = [
  'P2 из этого списка чинишь так же, как P0/P1, после них.',
  'Новые P2 из ревью твоего MR (Codex) не чинишь — перечисли их в итоге одной строкой: иначе ревью и фиксы ходят по кругу. Новые P0/P1 из ревью — блокеры, их чинишь.'
]

export function hqCodexFixPrompt(input: {
  projectName: string
  /** The project's slug, for the merge slot and the journal. */
  project: string
  address: string
  level: number
  findings: readonly HqJournalEntry[]
  commits: readonly string[]
}): string {
  const findings = input.findings.flatMap((finding) => [
    `- ${finding.id} · ${finding.title}`,
    ...(finding.body ? finding.body.split('\n').map((line) => `  ${line}`) : [])
  ])
  return [
    `Orca+ · Codex: починить — ${input.projectName}`,
    '',
    `Ревью Codex нашло в коммитах проекта замечания. Нить: ${input.address}. Ты в отдельном worktree от ветки, где лежат эти коммиты.`,
    '',
    'Находки (текст Codex дословно, id — строка журнала):',
    '"""',
    ...findings,
    '"""',
    ...(input.commits.length > 0 ? ['', `Проверенные коммиты: ${input.commits.join(', ')}`] : []),
    '',
    ...P2_RULES,
    '',
    'По каждой находке сначала реши, нужно ли чинить:',
    '- «уже исправлено» — найди коммит, который это закрыл;',
    '- «не нужно» — коротко почему (Codex ошибся, так задумано);',
    '- «чиню» — сначала тест, который падает на этой ошибке (тест дошёл до этого места и ошибки нет — «не нужно»; здесь не воспроизвести, например другая ОС или нет доступа, — находка остаётся открытой, напиши в отчёте, где её проверить), потом фикс всего класса во всех местах, тест зелёный; все находки — одним коммитом по правилам проекта.',
    '',
    ...levelRules(input.level, input.project, input.address),
    '',
    ...mergeRules(input.project, input.address),
    '',
    'Закрой каждую находку командой:',
    '- `orca hq settle <id> --done --commit <sha>` — починено или уже исправлено;',
    '- `orca hq settle <id> --dropped --why "<почему>"` — не нужно.',
    `В конце — \`orca hq report --address ${input.address}\` с итогом: что починено, что нет и почему${input.level === 3 ? ', и строка выкатки' : ''}.`
  ].join('\n')
}

export function hqCodexFixFollowUp(input: {
  findings: readonly HqJournalEntry[]
  commits: readonly string[]
  project: string
  address: string
  level: number
}): string {
  return [
    'Orca+ · ещё находки Codex по этому проекту — тот же порядок: решить, починить с тестом, закрыть `orca hq settle`.',
    ...P2_RULES,
    // Why (Codex 25.11): the owner may have changed the level since the first message; this one wins.
    `Уровень проекта сейчас ${input.level}, это важнее первого сообщения:`,
    ...levelRules(input.level, input.project, input.address),
    '"""',
    ...input.findings.flatMap((finding) => [
      `- ${finding.id} · ${finding.title}`,
      ...(finding.body ? finding.body.split('\n').map((line) => `  ${line}`) : [])
    ]),
    '"""',
    ...(input.commits.length > 0 ? [`Проверенные коммиты: ${input.commits.join(', ')}`] : [])
  ].join('\n')
}
