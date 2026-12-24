# OGE

A separate program next to Orca+: every 12 s it reads the live base and the plans, and writes only its own
`oge.db`. It sends nothing and starts nothing. It must never import Electron or open the live base for writing.

## Plug in a row

1. Your folder is `parts/<name>/` (g2 works, g3 talks, g4 address, g5 sending, g6 dispatch, g7 proof, g8 serve,
   g9 shadow, l1 choices). Fill `part.ts` there; `parts/index.ts` already imports it, so nobody edits a shared file.
2. `onEvents(events, tx)`: every event once, in order, from the very first. Your writes and your cursor land
   in one transaction; throw → all of it rolls back and comes again. It must be synchronous.
   `onPass(tx)`: once in every pass after the events, also when there are none; the same rules.
3. An event says what changed (`chat.added`, `message.added`, `plan.changed`…); read the row with `tx.get`.
4. Write contract rows only with `tx.put`, `tx.setLinks(source, links)` and `tx.event`. The relations are a
   closed list in `kernel/contract.ts`. `setLinks` replaces everything that `source` said before.
5. Own tables: `migrations`, named `<name>_…`, versions from 1. Write them through `tx.db`.
6. Need another Orca+ table? Add a `PulseSource` to `sources`; copy the shape from `read-orca/pulse-core-sources.ts`.
7. `verify(context)` returns the lines of `oge verify g<N>`; a replay of past days reads `openFrozen(context)`, never `context.pulseDb`.
   `commands` adds `oge <name> …`. `start(context)` runs something beside the looks and says its `problem()`: a
   service that fails is named in `down` of `oge health` and stops nobody else.
8. `work.id` is always Orca+'s `hq_work.work_id`: it survives a rename of the plan, `work.key` does not.
   A plan Orca+ has not taken in yet is no work here. `work_id` is empty until g2 fills it: the reader never writes it. `message.author_ref` is the raw author id.
   Letters are not copied at all, and command cards (`operation = 'other'`) have no text.

Run by hand: `node scripts/oge/build.mjs /tmp/oge.mjs`, then `node /tmp/oge.mjs run | health | verify g1 | stop`
with `OGE_HOME`, `OGE_PULSE_DB`, `OGE_RUNS_DIR` set. Tests: `src/oge/**/*.test.ts`.

Install or update on the Mac: `scripts/oge/install.sh` (always from `origin/oge`), back: `install.sh rollback`.
The installed process runs in a macOS sandbox (`scripts/oge/oge.sb`): nothing goes out, no port listens unless
`config.json` has one (g8), no writes outside its folder; SQLite's temp files go to its `tmp/`.
`oge health`: `ok` is false and `broken` names a source or part that failed five looks in a row; `reading` says
the live base still comes in, and only that decides an install.

## When it stops

- **By hand** (`oge stop`, the `STOP` file, a signal): final and silent. Only taking the file away and starting it brings OGE back.
- **By itself** (`run/oge-life.ts`): swap over 12 GB, own memory over 200 MB, an error (the base, the disk, a broken
  `config.json`), a process cut off. It rests with its base closed and looks once a minute; swap must fall to 10 GB, and each new
  fall within an hour doubles the wait, up to an hour. A new version does not wait.
- **The owner hears twice:** one macOS notice that it is down, one that it is back (after five full looks). `life.json`
  remembers what was said across restarts; `oge health` shows it as `life`.
- `"maxSwapMb"` in `config.json` moves the swap limit without a restart; OGE comes back at 5/6 of it. For trials only.

## Works (g2): whose work is it, and who carries it on now

- **Work id** = `work.id` = Orca+'s `hq_work.work_id`; it survives a renamed plan. `chat.work_id`, `wait.work_id`,
  `approval.work_id` and an outgoing `message.work_id` hold it.
- **No plan behind it:** `chat:<first chat of the handoff chain>`, `thread:<conversation key>`, `wait:<id>` or
  `approval:<id>`. Such an id has no row in `work`; ask `isOwnWork(id)` (`parts/works/work-of-chat.ts`).
- **By what record:** `works_chat.via` is `lock | lead | plan | handoff | moved | launch | own`.
- **Leads:** `leadsOfWork(tx, work)` (`work-leads.ts`): the current one first, then the former ones.
- **Thread:** `workOfThread(tx, key)`, `tracesOf(tx, key)`, `threadKeyOf(link)` (`work-threads.ts`); the key is
  `message.conversation_key`. Also the link `thread belongs_to work`.
- **Live chat:** `liveChatOfWork(tx, work, { chat })` (`live-chat.ts`) → `{ chat, via }` with `via` one of
  `same | successor | lead | work-lead`, or null. Pass `chat`, the one that wrote here last, when it is known.
- **A guess, for a hint only:** `guessLeadByName(tx, address)`.
- **Decisions:** `replacedBy(tx, approvalId)` (`work-decisions.ts`); the link is `approval replaces approval`.
- Links used: `belongs_to`, `continues`, `handed_to`, `replaces`. A chat's room is `works_origin.room`, a work's
  is `works_plan.room`.

## Sending (g5): the one way out

- **For a chat:** `new SendDoor(store, sender).ask({ asker, requestId, toolName, toolInput, cwd, attachments })` and
  `status(asker, requestId)`. The same `requestId` is the same ask, however often it is repeated.
- **For the owner only:** `cards()`, `decide(id, { outcome, by, shown, editedText })`, `settle(id, outcome, by)`.
  `shown` is the `hash` of the card he saw. Never hand these to a chat.
- **Answers:** `pass` a read, do it yourself · `stopped` nothing was sent by this call · `card` waits for a yes ·
  `sent` · `rejected` · `replaced` a newer text took its place · `failed` nothing left · `unknown` it may have left:
  never repeated, only `settle` closes it. `edited`: the words are the owner's, not the chat's.
- **What the yes covers:** the text, the addressee and the bytes of every file attached or named in the call. A folder, a pipe,
  a glob or a `$VARIABLE` in a command is not opened: a real sender must refuse those.
- **Which rules:** Orca+'s own (`src/shared/outgoing-approval`), with its default switches.
- **Where it landed:** once `sent`, the `message` row gets the `conversation_key` Orca+ gives that place, from the receipt's
  link or else the call, so an answer there finds the chat. Nobody named the place → null, never a guess.
  Its `at` is when it left, always later than the letter before it (unless the clock went back by over a second), so one
  chat is the last to have written in a place.
- `FakeSender` is the only sender, and a test holds that. Nothing runs the door yet; after a start call `deliverReady()`.

## Address (g4): which chat a message is for

- **Ask:** `findAddress(tx, messageId)` (`parts/address/find-address.ts`), always as of now. It never sends.
- **Order:** this thread → a thread the message links to → the task or MR it names → our send in this DM in the
  72 h before the message. Each trace goes to its work's live chat (`liveChatOfWork`). A name like that of a closed chat is a guess.
- **`trust`:** `exact` = a record names it; `hint` = a guess, records that disagree (two links, two tasks, two chats
  in one DM), or a send made for another work: show it, never act on it; `sort` = nobody known, `chat` is null, a person sorts it out. `askFirst` is always true.
- **Why this one:** `trace` (`thread | link | task | mr | sent | name`), `record` (the row that says so) and
  `via` (from that row's chat to the live one). With `sort` they name the trace that led to nobody.
- **As first answered:** `firstAddress(tx, messageId)`; the event is `address.found`. Messages from before the
  first pass have none: today's chats say nothing about those days.
- **On Orca+'s cards:** with `"cardHint": true` in `config.json` OGE keeps `hints.json` in its folder, anew every 12 s: these
  first answers for open cards, by the card's inbox id, with no text of a message. Orca+ only
  shows them and drops a file older than two minutes. Taking the line out removes the file; neither needs a restart.
- **Known gap:** a chat that asked here and closed itself is not offered, though Orca+ wakes it when the answer comes.
  Offering it added 9 false answers and no found ones; g9 looks at it on the live flow.
- **Replay:** `oge verify g4`, on the frozen copy (below). `PulseMoment` shows Orca+'s base as it was at each message, so the answer cannot
  look ahead. `REPLAY` = at the moment the router decided (the labels stand on it), `WRITTEN` = when the message
  was written. On 24.12, of 40 messages with a live chat and 20 with none: `found=29 false=1 auto=0`, and 28 and 1.
  These are familiar days, the rule was fitted on them: no proof for new ones. The exam is g9's.

### The frozen copy

`frozenDir` in `config.json` (or `OGE_FROZEN_DIR`) is a folder outside the repository with `pulse.db` and `oge.db` of one
day; `verify g3`, `g4` and `g9` replay past days on it and fail without it. Orca+ keeps only the last closing of a chat and
does not always write a `close` event, so in the live base a chat opened again looks as if it had never been closed.
Take a copy with `sqlite3 -readonly <live> ".backup <copy>"`, then `PRAGMA journal_mode = DELETE` and `chmod 400` on the copy.
What was overwritten before the copy was taken is lost in it too. A chat opened again counts as open from its own next
turn (`chat.effort`, `chat-finished`, `chat-report`), not from a letter to it; only
a Codex chat, whose turns leave no record at the start, counts from the letter (`chat-send`) that woke it.
**Known gap:** Orca+ records no reopening. A letter held for a closed Codex lead looks like one that woke it, and a Codex
chat woken just before the copy, with no report yet, still counts as closed. Taking the Codex rule out changes no answer of g4.

## Dispatch (g6): who works, who waits, who is asked

- **The window contract** is `host/window.ts`: twelve commands and nothing else. `host/fake-window.ts` is the only
  window in this build, and `Dispatcher` refuses any other. A new app = one new `ChatWindow`; the chats go on there
  by their session ids.
- **`DispatchDesk`** is for chats and their owner: `add`, `tell`, `report`, `ask`, `note`, `check`, `questions`,
  `reply`, `cancel`. It only writes down. **`Dispatcher.tick()`** acts: reads the window's list, then stops, sends, starts, sleeps.
- **An attempt** (`<task>#<n>`) is one chat at a task and its name in the window. Whatever comes from an older one is
  `late`; a second final report is a `repeat`; `unread` = letters came that the chat has not seen; `open-workers` =
  a lead finishes after its workers (or `cancel`s them). After the final report nothing opens the task again.
- **An answer** is for one question of one chat, never for the next one.
- **Limits:** 8 chats of the whole window work at once; 3 failed starts in a row stop the task; the 3rd failure in a
  row of one check leaves a note, the 5th gives the task to a fresh chat with the note and the diff, the next 5th
  is a question. A lead is never replaced. A worker starts no chats.
- **Its chat** has a `chat` row, a room and its work (its own or its lead's) in the same write that learns the session id,
  before Orca+ lists it (`placeStartedChat`, `parts/works/started-chat.ts`). Orca+ then fills in the same row.
  Replaced, cancelled or reported, it is over (`works_over`), even while Orca+ shows it open: answers to it go to its
  lead. Whoever asks whether a chat is open asks `isOpenChat` (`parts/works/live-chat.ts`).
- **Silence** is checked three times and then asked about; only the window's word `exited` lets another chat start.
- **On the live base** `oge verify g6` prints `WOULD …`: it reads and does nothing.

## Compare (g9): Orca+, OGE and the owner side by side

- **Run:** `oge verify g9` (about 45 s, read only). `COMPARE base=… unseen=… live=…`, then each set by itself.
- **Sets:** `base` = the 160 cards of 21–23.12, the days g3 and g4 were fitted on: no proof. `unseen seen=yes` = 18.12,
  another day, though earlier replays of the router had it. `seen=no` = ten messages: counts only, never a share.
  `live` = what `address_first` wrote down as messages came; nobody labelled those, only the owner's choice judges.
  It counts from `shadow:since`: the first moment `inbox_cards` and `works_origin` had been read to the end.
- **How:** every Slack card of those days goes through the real g2, g3 and g4 in order (`replayFlow`), each message
  asked about when Orca+ decided on it, on the frozen copy (g4); only `live` reads the live base. Before each card all earlier ones count as dealt with: the worst case for `lost`.
- **By the labels:** `right` is the very chat, `team` one of the same work, `other` a wrong one, `nobody` left to a
  person, `undecided` no decision of Orca+ on record. `team` leans on what was known on the day of the copy, for all three alike.
- **The owner's choice** has one source: `slack_ai_marks` with `via = 'owner'`, the first by time. No mark means no
  record: such messages are printed as a number of their own and count neither for nor against anyone.
- **`oge verify g9 json`** prints the rows with real words and names: for the owner's page, never for this repository.

## The measure (l0): four labelled days, one line each

- **Run:** `oge verify l0`, or one set alone (`oge verify l0 live`); `json` adds number and key of every row behind
  `lost`, `mixed` and `false`, never its text. The replay is g9's; each row is judged when it came.
- **Sets:** `base` = 21–23.12, `seen` = the file of 18–19.12, `fresh` = 16–17.12 (the exam: nobody fits a rule on it), `live` =
  24.12, read from its own copy `2026-12-24-day` next to `frozenDir`. A file that is not there yet is named, not counted.
- **`lost`** = a request (`work=yes`) that raised no card when it came, or lies in a talk whose first labelled row is of
  another theme, or is labelled REQUEST, does not open its talk and was not taken for an `ask`. **`mixed`** = the other
  rows under another theme. **`false`** = OGE named a chat where the label says `none` or another one; `unknown` is neither.
  **`found`** counts every row with a right chat, repeats too; **`chats`** leaves the repeats out, as g9 does.
- **Theme:** the column `theme`; without it (`base`, `seen`) the `topic` of the row that starts the series, so there it is
  weaker: `base` has no REQUEST label and no `repeat_of` either.
- **A label speaks for the rest of its card** that has no label: «Hi» and the ask after it are one row,
  also when they land on two talks. **`quiet`** asks the same of noise; g9 looks at the whole card, so its number may be lower.
- **`CARDS`** = every DM card Orca+ made on the days of the set, labelled or not. `now`: a day as it was; `perDay`: when a card
  joins an open one of its talk, by the time of the message; `perDayByCard`: by the time the card came up, nearer to the
  screen. Closed is the first `inbox.done` event, not `done_at`. Only the talk counts here: the view also keeps apart
  cards already sent. `live` ends in the afternoon of its day.
- **`OUTSIDE`** = rows from GitLab or ClickUp. OGE takes no such card, so a request among them is counted as lost.

## A work in one answer (g8)

- **Ask:** `oge work [<plan | work id | chat>] --chat <id of the asking chat>`; without a name it is that chat's own
  work; `--note` gives the note for a new chat (under 2000 tokens). In code: `workContext(tx, ref, room)` (`parts/serve/work-context.ts`).
- **In it:** goal, step (rows of the plan file as it is now), who waits, last decisions, `proof`, lead, links; `more`
  counts what is not shown.
- **`proof`:** `checked` and `failed` are `evidence` rows, `said` is a report. While a work has no evidence at all,
  the plan's own DONE rows stand under `said`: a word in a plan is never a check.
- **Room:** the one Orca+ has on record for the asking chat; nobody can name a room, and a chat without one is refused.
  `_all` sees everything. Another room sees a work only if its plan or one of its chats is there. When chats of
  a third room carry it too (`mixed`), the plan's decisions, other rows and other chats' waits are counted as `hidden`.
  A row belongs to the chat that holds it now; for ~20 s after an edit of such a plan its rows are `hidden` too.
  "Not yours" and "no such work" are one answer.
- **MCP is off.** Only a line `"port": <n>` in `config.json` and a new install open `http://127.0.0.1:<n>/mcp`; without it
  nothing listens, the sandbox forbids it, and `off` in `oge health` says so. A taken port is named in `down`. Tools
  `work_get` and `work_note` give the same text as the command.
- **Its key** is `oge key --chat <id>`, sent as `Authorization: Bearer <key>`: it names the chat, and the room comes from
  the base at each call. It guards against mistakes and web pages (an `Origin` or a foreign `Host` gets 403), not
  against a program of the same user, who can read the files anyway.
- **Do not connect chats to the port.** A client cannot tell who answers there: if OGE is down and another program took
  the port, that program gets the key. Chats are to get MCP over stdio, with no port and no key.
- **`oge verify g8`** asks the command and MCP, on a listener of its own, about every work for a chat of every
  room: `SAME n/n`.

## Proof (g7): what was asked, what is proved, what waits for the owner

- **What was asked:** `briefOfWork(tx, work)` (`parts/proof/read-works.ts`): goal, rows with their Check, what it
  leaves out, budget, stops. `briefGaps(brief)` names what the plan does not say.
- **What is proved:** `workProof(tx, work)` (`work-evidence.ts`). For each row `reported` is somebody's word and
  `check` is the output written down in the task file or the plan, with its place. They are two rows of `evidence`:
  `kind` is `reported`, or `verified | failed`. A work is `checked` only when every row said to be done has a passed Check.
- **OGE never runs a Check:** it is somebody else's command. A result nobody wrote down stays a word.
- **When the task file and the plan disagree,** the result first seen later wins; at the first look that is the time of
  the file. A PASS keeps its first time however its line is edited.
- **Whose words:** `chat_id` of a report is the chat that holds the row now; empty while the plan is newer than what
  is known of the holders. Files are looked at once a minute, also while the live base cannot be read.
- **What waits for the owner:** `ownerWaits(tx)` (`owner-waits.ts`): cards, then questions, then waits; `source` is the
  record in Orca+, `also` the other records of the same ask. Two cards are never folded: they are two yeses.
- **A review:** `new ReviewBook(store)` (`review-book.ts`): `open` → `task` → `closeList` → `fixed` → `task` → `recheck`.
  The list closes after round one, there is one fix, round two is the last. `advice`: `split` or `second-solution`.
- **Lessons:** `lessonsOfDay(tx, from, to)` (`lessons.ts`), at most three, from the `rakes.md` next to a plan.
- **On the live base:** `oge verify g7`, with `works` or `waits` every line and its source.

## Choices (l1): who decided what about each incoming message

- `choices_message`: one row per message since `shadow:since`: the card, Orca+'s first decision (`orca_*`) and OGE's answer
  as it was given when the message came (`oge_*`). `choices_act`: everything that happened to it, one row each, never rewritten.
- Nothing is deleted when Orca+ prunes its own base. The words of a message stay in `message`, which nobody deletes from;
  `choices_message.words` holds them only when it has no record of its own there (ClickUp, GitLab, an answer of several
  messages). It is for counting only: not a text for a model, and it goes nowhere.
- `firstChoice(tx, { channel, ts })` (`ledger.ts`): the owner's first act (`chat`, `skipped`, `answered`), else `router`, `left`
  or `unknown`. `unknown` is a card that went away and nobody wrote why. `opened`: the chat began after the message was decided on.
- `raw = 'card-sent'`: the card names the chat that got the message without his press (forwarded, passed on by an agent,
  answered in the thread). It counts as `router`, also when the card is still open or was closed as `gone`.
- `verify l1` counts `messages` anew from the live base, so `kept` below it is a loss; `fresh` came after the last look.
- A message in ClickUp or GitLab has no OGE answer; which chat he sent a ClickUp card to is not on Orca+'s record.
