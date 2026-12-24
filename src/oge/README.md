# OGE

A separate program next to Orca+: every 12 s it reads the live base and the plans, and writes only its own
`oge.db`. It sends nothing and starts nothing. It must never import Electron or open the live base for writing.

## Plug in a row

1. Your folder is `parts/<name>/` (g2 works, g3 talks, g4 address, g5 sending, g6 dispatch, g7 proof, g8 serve,
   g9 shadow). Fill `part.ts` there; `parts/index.ts` already imports it, so nobody edits a shared file.
2. `onEvents(events, tx)`: every event once, in order, from the very first. Your writes and your cursor land
   in one transaction; throw → all of it rolls back and comes again. It must be synchronous.
3. An event says what changed (`chat.added`, `message.added`, `plan.changed`…); read the row with `tx.get`.
4. Write contract rows only with `tx.put`, `tx.setLinks(source, links)` and `tx.event`. The relations are a
   closed list in `kernel/contract.ts`. `setLinks` replaces everything that `source` said before.
5. Own tables: `migrations`, named `<name>_…`, versions from 1. Write them through `tx.db`.
6. Need another Orca+ table? Add a `PulseSource` to `sources`; copy the shape from `read-orca/pulse-core-sources.ts`.
7. `verify(context)` returns the lines of `oge verify g<N>`; replays may open `context.pulseDb` with `openPulse`.
8. `work.id` is always Orca+'s `hq_work.work_id`: it survives a rename of the plan, `work.key` does not.
   A plan Orca+ has not taken in yet is no work here. `work_id` is empty until g2 fills it: the reader never writes it. `message.author_ref` is the raw author id.
   Letters are not copied at all, and command cards (`operation = 'other'`) have no text.

Run by hand: `node scripts/oge/build.mjs /tmp/oge.mjs`, then `node /tmp/oge.mjs run | health | verify g1 | stop`
with `OGE_HOME`, `OGE_PULSE_DB`, `OGE_RUNS_DIR` set. Tests: `src/oge/**/*.test.ts`.

Install or update on the Mac: `scripts/oge/install.sh` (always from `origin/oge`), back: `install.sh rollback`.
The installed process runs in a macOS sandbox (`oge.sb`): no network, no writes outside its folder.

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
- `FakeSender` is the only sender, and a test holds that. Nothing runs the door yet; after a start call `deliverReady()`.
