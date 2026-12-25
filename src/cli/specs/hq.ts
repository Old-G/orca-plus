/* eslint-disable max-lines -- Why: custom build (hq-task-progress, C7) adds one more hq command; the file was past the limit already, split it when it next grows */
import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

// Custom build (hq-plus-journal): HQ+'s journal for agents. Each chat reads its own room; a chat
// in the HQ repo (HQ+) reads every room's headings.

export const HQ_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['hq', 'events'],
    summary: "What happened in this chat's room and whose move it is, newest first",
    usage:
      'orca hq events [--since <24h|7d|ISO date>] [--project <slug>] [--needs <owner|agent|person|nobody|value>] [--kind <kind|family.*>] [--query <words>] [--limit <n>] [--room <slug>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'since', 'project', 'needs', 'kind', 'query', 'limit', 'room'],
    notes: [
      'The room comes from the chat that runs the command; a chat in one room cannot read another.',
      'From HQ+ (a chat in the HQ repo) it lists every room by title only; --room <slug> shows one room in full and is recorded.',
      '--needs owner lists what is open on owner:decide, owner:approve or owner:reply; a full value such as person:<id> matches only itself.',
      "--kind 'approve.*' matches a whole family (quote it in the shell); --limit defaults to 50.",
      '--query keeps rows holding every word in the title, text, project, thread or links; a root («анн») finds every form.',
      'In a room each entry shows its links (Slack, ClickUp, MR, file): cite those as the source.'
    ],
    examples: [
      'orca hq events --since 24h',
      "orca hq events --needs owner --kind 'approve.*'",
      'orca hq events --query "реактивац" --since 30d'
    ]
  },
  {
    // Custom build (hq-plus-reports)
    path: ['hq', 'report'],
    summary: "Report this turn: what was done, the owner's question, what comes next",
    usage:
      'orca hq report --done <text> [--ask <question> --options <a|b|c>] [--next <text>] [--blocked-by <person>] [--link <url>]... [--address <project>/<task>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'done',
      'ask',
      'options',
      'next',
      'blocked-by',
      'link',
      'address'
    ],
    repeatableFlags: ['link'],
    notes: [
      'It lands in the journal as chat.report. Where a Stop hook already writes the turn report from your answer (first line = what was done, a question at the end = the owner’s move), run this only for what the answer cannot carry: --blocked-by, --next, --link; a second report for the same turn doubles the entry.',
      'The first report names the thread <project>/<chat name>; --address names it yourself, and the name stays across handoffs.',
      "--ask makes it the owner's move; --blocked-by <name> makes it that person's."
    ],
    examples: [
      'orca hq report --done "Journal sync ships behind a switch" --next "Step 17.2: reports"',
      'orca hq report --done "Two ways to store addresses" --ask "Which one?" --options "table|column"'
    ]
  },
  {
    // Custom build (hq-closed-loop)
    path: ['hq', 'job'],
    summary: 'Report a background run: what it found, what the owner must decide, what it did',
    usage:
      'orca hq job --job <name> [--found <text>] [--ask <question> --options <a|b|c>] [--did <text>] [--learned <rule>] [--link <url>]... [--project <slug>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'job',
      'found',
      'ask',
      'options',
      'did',
      'learned',
      'link',
      'project'
    ],
    repeatableFlags: ['link'],
    notes: [
      'For scripts and automations, not chats (a chat runs `orca hq report`). Lands in the journal as job.report, thread job/<name>.',
      "--ask makes it the owner's move in HQ+; the job's next report settles its older open question.",
      "--learned names a rule the job wrote from the owner's corrections: HQ+ shows it as a card he can undo.",
      'The owner answers in thread job/<name>; read it on the next run with `orca hq thread job/<name>`.',
      'Without --ask or --learned the run is a quiet line. A job that runs every few minutes reports only when it found or did something.'
    ],
    examples: [
      'orca hq job --job slack-scout --found "3 new requests, 1 urgent" --did "2 answered in threads already"',
      'orca hq job --job commit-review --project acme-app --ask "Fix the P1 in billing now?" --options "now|tonight|skip"'
    ]
  },
  {
    // Custom build (hq-closed-loop)
    path: ['hq', 'person'],
    summary: 'Who someone is: role, projects, where to write them, what is open between you',
    usage: 'orca hq person <name|@handle|Slack id|ClickUp id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'query'],
    positionalArgs: ['query'],
    notes: [
      "Read from HQ's people/<name>.md dossier, the org matrix and the pulse. Before writing someone, check here where to write them.",
      'Several matches list them; ask again with the full name.'
    ],
    examples: ['orca hq person Ann', 'orca hq person @ann.b']
  },
  {
    path: ['hq', 'who'],
    summary: "A project's people: who decides, who builds, where to write each",
    usage: 'orca hq who <project> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'project'],
    positionalArgs: ['project'],
    examples: ['orca hq who acme-api']
  },
  {
    path: ['hq', 'thread'],
    summary: 'Everything said in one thread, oldest first, with what each answer replied to',
    usage: 'orca hq thread [<project>/<task>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'address'],
    positionalArgs: ['address'],
    notes: ["Without an address it shows this chat's own thread."]
  },
  {
    // Custom build (router v4 T1, owner 08.12)
    path: ['hq', 'route', 'explain'],
    summary:
      'Why one 👾 went where it went: each router signal as of the mark → the chat it points to → why, then the route and its outcome',
    usage: 'orca hq route explain <slack-link|key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target'],
    positionalArgs: ['target'],
    notes: [
      'key: slack:<channel>:<ts> (as in router_log), hq-intake:<channel>:<ts> or note:<id>; a Slack link to the marked message works too.',
      "Signals are read from Orca+ records as they were at the mark; «bound» is the thread's chat now."
    ],
    examples: ['orca hq route explain https://acme.slack.com/archives/C0123ABCD/p1796000000000100']
  },
  {
    // Custom build (hq-router T0, owner 28.11)
    path: ['hq', 'router-stats'],
    summary:
      'How the 👾 router did, per route class: cards that went to a chat, how often the first offer or the same work was right, and the rest',
    usage: 'orca hq router-stats [--days <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'days'],
    notes: [
      'n = cards that went to a chat (sent, sent by itself, or pasted into one); chat = the first offered chat; work = a chat of the same work; top3 = one of the first three offered.',
      'Skipped, gone (mark removed, card expired) and still-open cards are counted apart and never as wrong. --days defaults to 30.'
    ],
    examples: ['orca hq router-stats', 'orca hq router-stats --days 7 --json']
  },
  {
    // Custom build (hq-attribution-log, owner 03.11)
    path: ['hq', 'accuracy'],
    summary:
      'How often HQ guessed an incoming conversation right: project, chat and card kind kept or changed by you, per source',
    usage: 'orca hq accuracy [--days <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'days'],
    notes: [
      'Kept = you sent it to the proposed project and chat unchanged; changed = you picked another; skipped cards are counted apart and never as wrong.',
      'Choices made before any guess was written are left out. --days defaults to 14.'
    ],
    examples: ['orca hq accuracy', 'orca hq accuracy --days 7 --json']
  },
  {
    // Custom build (hq-plus-ladder)
    path: ['hq', 'ladder'],
    summary:
      'The trust ladder: per kind of action, how you decided on what was offered, its step and the move the counts call for',
    usage: 'orca hq ladder [--since <24h|7d|ISO date>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'since'],
    notes: [
      'Steps live in HQ/routing.yaml under ladder: 0 suggest, 1 acts with a card, 2 acts and says so, 3 acts quietly.',
      'Raise: 0→1 at ≥20 decisions with ≥90% taken as offered; 1→2 at ≥50 with ≤5% changed; 3 only by your word. Messages to people stay at 1 without allow_people; prod and irreversible never pass 1.',
      'Also counts the effort each chat message went with. --since defaults to 30 days.'
    ]
  },
  {
    // Custom build (hq-plus-routing)
    path: ['hq', 'route'],
    summary:
      "What HQ/routing.yaml does now: fixing chats for the evening Codex findings, people's answers to the asking chat",
    usage:
      'orca hq route [--now] [--since <7d|ISO date>] [--run] [--report <updates/…md>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'now', 'since', 'run', 'report'],
    booleanFlags: ['now', 'run'],
    notes: [
      'Without --run it only lists what it would do; Orca+ itself runs the rules every 5 minutes.',
      "--now ignores the rule's hour and the Claude limit; --run carries the actions out at once and implies --now.",
      "--since replaces the rules' since, to see what they would have done over the past.",
      'person.reply: a complete answer said where it was asked goes to the asking chat; money, production, a deadline, a new request, a counter-question or a partial answer stays a card.'
    ],
    examples: [
      'orca hq route',
      'orca hq route --now --since 2026-10-22',
      'orca hq route --report updates/codex-review-2026-10-24T18-50.md --run'
    ]
  },
  {
    // Custom build (hq-fix-now-all)
    path: ['hq', 'merge-slot'],
    summary:
      "Take or give back a project's merge slot, so chats working side by side merge one at a time",
    usage:
      'orca hq merge-slot <take|release|status> <project> [--since <ref>] [--target <ref>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'action', 'project', 'since', 'target'],
    positionalArgs: ['action', 'project'],
    notes: [
      'take: busy means another chat is merging — wait 2 minutes and try again; then rebase on the fresh target, re-run tests, merge.',
      'release right after merging, and on failure too; a slot nobody gave back frees itself after 30 minutes.',
      "take (when yours) and status also list the commits on the target that the last ship did not carry — other chats' work that leaves with your merge. --since: last shipped ref (default git config orca.shipped, written by scripts/orca-plus-ship.sh); --target: ref the ship is cut from (default git config orca.shipTarget, then origin/HEAD)."
    ],
    examples: ['orca hq merge-slot take acme-api', 'orca hq merge-slot release acme-api']
  },
  {
    // Custom build (hq-task-progress, C7)
    path: ['hq', 'task-event'],
    summary:
      'Record the stage of this chat’s task, or add «PR opened / merged / shipped» to «Ход» of its plan row file (runs/<plan>/<row>.md)',
    usage:
      'orca hq task-event <opened|merged|shipped> [--link <url>] [--note <text>] [--json]\n  orca hq task-event stage <plan|doing|checking|works> [--evidence <proof>] [--partial <what is left>] [--report <page>] [--ask <session id>] [--task <plan>:<row>] [--note <text>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'event',
      'link',
      'note',
      'stage',
      'task',
      'evidence',
      'partial',
      'report',
      'ask'
    ],
    positionalArgs: ['event', 'stage'],
    notes: [
      'opened, merged, shipped: the row is the one this chat holds (taken by `orca agent launch` from the brief); a chat without a row writes nothing.',
      'They write only the row file, never the plan. The same event and link twice adds one line. Settings: hqTaskProgressEnabled (default on); off, nothing is written.',
      'stage (also план, делаем, проверяем, работает) goes to the row this chat holds; a chat without a plan records its own task. A Lead, a reviewer or a chat another chat started without a row names it with --task; on no plan at all it passes --task none.',
      'works needs --evidence: a link, or what was checked on the live system and seen; merged but not live is checking. Something left — --partial "<what>". Accepting is the owner’s alone.',
      '--report: a .md page in HQ (path from its root) or an https link. --ask: the session id of the chat where the owner asked for it.',
      'Run it right after the event: opened — after `gh pr create` / `glab mr create`; merged — after the merge and `merge-slot release`; shipped — after the deploy is checked.'
    ],
    examples: [
      'orca hq task-event opened --link https://github.com/acme/api/pull/9',
      'orca hq task-event merged --link https://github.com/acme/api/pull/9',
      'orca hq task-event shipped --note "1.4.283"',
      'orca hq task-event stage doing',
      'orca hq task-event stage works --evidence "https://github.com/acme/api/pull/9 is live, refund test passed" --partial "phone screen"',
      'orca hq task-event stage checking --task 2026-11-28-refunds:T3'
    ]
  },
  {
    path: ['hq', 'settle'],
    summary:
      'Close a journal row this chat was handed: fixed (with the commit) or not needed (with why)',
    usage: 'orca hq settle <id> (--done [--commit <sha>] | --dropped --why <text>) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'done', 'dropped', 'commit', 'why'],
    booleanFlags: ['done', 'dropped'],
    positionalArgs: ['id'],
    notes: ['A Codex finding handed to a «Codex: починить» chat closes this way, one per finding.'],
    examples: [
      'orca hq settle e-0193… --done --commit 1a2b3c4d5e',
      'orca hq settle e-0193… --dropped --why "Intended: the cap is per order"'
    ]
  },
  {
    // Custom build (hq-plus-context)
    path: ['hq', 'context'],
    summary:
      "A project's card in at most 60 lines: plan step, who we wait for, decisions, chats, where things are",
    usage: 'orca hq context [<project>] [--session-start] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'project', 'session-start'],
    booleanFlags: ['session-start'],
    positionalArgs: ['project'],
    notes: [
      "Without a project it shows this chat's own; a chat reads only projects of its room.",
      'Each block names its source and age; «⚠ устарело» marks a source too old to trust as is.',
      '--session-start prints what a new chat is told: the room notes (HQ/workspaces/<room>/context.md) and the card.'
    ],
    examples: ['orca hq context', 'orca hq context acme-billing']
  },
  {
    path: ['hq', 'step'],
    summary: "Tick a step of the project's plan (HQ/plans/<project>.md) as done, or open it again",
    usage: 'orca hq step <id> (--done | --undo) [--project <slug>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'done', 'undo', 'project'],
    booleanFlags: ['done', 'undo'],
    positionalArgs: ['id'],
    notes: ['The id is the step number the plan shows (2.3), or #n for an unnumbered step.'],
    examples: ['orca hq step 2.3 --done']
  },
  {
    path: ['hq', 'where'],
    summary: 'Which source answers such a question, from the knowledge map HQ/wiki/where.md',
    usage: 'orca hq where <question> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'question'],
    positionalArgs: ['question'],
    examples: ['orca hq where "кто кому что должен"']
  },
  {
    path: ['hq', 'workspace', 'add'],
    summary: 'A new room: HQ/workspaces/<slug>/workspace.yaml and a context.md to fill in',
    usage:
      'orca hq workspace add <name> [--slug <slug>] [--color <#rrggbb>] [--messenger <slack|…>] [--tasks <clickup|…>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'slug', 'color', 'messenger', 'tasks'],
    positionalArgs: ['name'],
    notes: ['Projects join a room by its groups or projects lists in workspace.yaml.'],
    examples: ['orca hq workspace add "Acme" --color "#22c55e" --messenger slack --tasks jira']
  },
  {
    // Custom build (hq-plus-sessions)
    path: ['hq', 'dispatch'],
    summary:
      'Hand work to a thread: its chat continues it, a new chat takes it over, or it waits in the queue',
    usage: 'orca hq dispatch <project>/<task> --prompt <text> [--dry-run] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'address', 'prompt', 'dry-run'],
    positionalArgs: ['address'],
    notes: [
      'Continues the chat on the thread while its context is under 60% and it was active in the last 12 h; otherwise a new chat starts there with the last report and the thread.',
      'A chat the owner is in, or one mid-turn, is not handed work; nor does a project with two live chats get a third, or a new chat start while five questions wait for the owner — the work waits in the queue.',
      'Settings → Workspace → «Session dispatcher»: Off, Report only (writes what it would do to the journal; the default) or On.'
    ],
    examples: ['orca hq dispatch acme-api/refunds --prompt "Add the partial-refund cap" --dry-run']
  },
  {
    // Custom build (hq-lead-reassign)
    path: ['hq', 'reassign'],
    summary: "Hand a Lead's chats to another chat: they report there, and the plan names it",
    usage:
      'orca hq reassign --from <project>/<task>|<session id>|none [--to <project>/<task>|<session id>|none] [--chats <a,b>] [--plans <file,…>] [--keep-old] [--dry-run] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'from', 'to', 'chats', 'plans', 'keep-old', 'dry-run'],
    booleanFlags: ['keep-old'],
    notes: [
      '--to defaults to the chat that runs the command; --chats moves only those (thread addresses or session ids), otherwise every open chat under the old Lead.',
      'The chats hang under the new Lead in HQ+, and what they send to the old Lead goes to the new one. The new Lead gets the Lead role, the messages held for the old one and a list of its chats. No turn starts in the moved chats or the old Lead: the change is on their threads.',
      'Without --chats the «Lead chat:» line of each plan in HQ/runs naming the old Lead names the new one, with «(was: …)»; with --chats only the plans named in --plans (file names in HQ/runs) change.',
      "Without --chats the old Lead's tab closes by itself — at once, or once its turn ends (looked at for 10 min); a running turn or an unsent message keeps it open. History keeps the chat (search, --revive). --keep-old leaves the tab open; --dry-run prints «Would close tab of …».",
      "A handoff needs none of this: the new chat keeps the Lead's thread. Undo: the line the command prints — --from and --to swapped, --chats of what moved and --plans of the plans it rewrote.",
      '--from none (or no --from) with --chats takes chats that have no Lead — a chat the owner started — under the new Lead; a chat that has one is refused with its Lead named. --to none leaves the chats with no Lead (the printed undo), whatever started them.'
    ],
    examples: [
      'orca hq reassign --from hq/lead-refunds --dry-run',
      'orca hq reassign --from hq/lead-refunds --to hq/lead-billing --chats acme-api/w-refund-cap',
      'orca hq reassign --from none --to hq/lead-billing --chats acme-api/w-refund-cap --dry-run'
    ]
  },
  {
    path: ['hq', 'sessions'],
    summary:
      'The chats now — thread, state, context, the owner in it — and what the dispatcher would do',
    usage:
      'orca hq sessions [--state <working|waiting|done|closed,…>] [--role <role>] [--project <text>] [--address <text>] [--name <text>] [--find <words>] [--limit <n>] [--run] [--cleanup <off|report|on>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'run',
      'cleanup',
      'state',
      'role',
      'project',
      'address',
      'name',
      'find',
      'limit'
    ],
    booleanFlags: ['run'],
    notes: [
      'Plain call: open chats and those mid-turn, newest first, 20 at most, one short line each.',
      '--find <words>: chats whose name, address, project or session id has every word — closed chats too (a closed chat is brought back from History: «Bring back chat» in HQ+). --state closed lists only closed ones.',
      '--state, --role, --project, --address, --name narrow by field (substring, case-insensitive; --state a comma list); --limit cuts the list. With any of them --json prints the filtered sessions; with none, --json is the whole list as before.',
      'Lists queued work that can go, handoffs nobody took up, and threads with open work but no chat.',
      '--run carries it out now, as Orca+ does every two minutes when the dispatcher is on.',
      '--cleanup <off|report|on> sets «Close finished agent chats» first (report: only writes what it would close).'
    ],
    examples: [
      'orca hq sessions --find "orca lead"',
      'orca hq sessions --project orca --state working'
    ]
  },
  // Custom build (hq-organism, B1)
  {
    path: ['hq', 'board'],
    summary:
      'The plan on one screen: going · waiting for the owner · waiting for people · waiting for the Lead · lost',
    usage: 'orca hq board [--plan <file>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plan'],
    notes: [
      'Reads the plan of this chat (or --plan), the chats now, the open waitings and the sweep; ten lines at most.',
      'Changes nothing: the sweep is only read, not run.'
    ],
    examples: ['orca hq board', 'orca hq board --plan 2026-11-29-orca-helicopter --json']
  },
  {
    path: ['hq', 'whoami'],
    summary: 'Where this chat works: its room, project, thread address and task',
    usage: 'orca hq whoami [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  }
]
