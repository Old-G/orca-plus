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
