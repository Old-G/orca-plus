# HQ routing and feed modes

**Send** on a routing card passes work to an internal agent chat. Check the destination and choose **Approve** before an agent messages a person.

## What changes with `hqFeedMode`

| Source                                   | `mechanical` (default)                                                                                                                     | `full`                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack and ClickUp answers                | Rules check the author, addressee, thread, task and topic. Clear answers can go straight to a chat. Ambiguous matches can prompt a choice. | Review the answer card and choose **Pass** or **Skip**. Slack can use a model to match questions. Marking a Slack answer with 👾 can also pass it. |
| New Slack requests                       | Direct messages and mentions can produce routing cards when `hqLedger` is `on`, the router is on and the chats view is enabled.            | Slack requests can enter the request ledger.                                                                                                       |
| ClickUp task comments and Gmail messages | The router can show **Where to?** for work that needs a chat.                                                                              | Ledger readers can group conversations. The chats view also enables ClickUp triage and mail intake.                                                |
| GitLab merge request comments            | A comment can go to the chat working on the branch. A fresh comment without a chat can prompt **Where to?**                                | Eligible comments enter the ledger when enabled.                                                                                                   |

**Both modes can call models.** Mechanical hides ledger conversations and disables ledger drafts. The router can still use message text to classify work or suggest a chat. After three failed work checks on an unchanged external request, you choose the chat. In full mode `hqLedger` can be `off`, `shadow` (background reading) or `on`.

Ann replies “The export is ready” under your question. In mechanical mode the asking chat can receive it automatically. In full mode you can inspect it first. Mechanical mode treats a separate question about access as new work. A single message containing both an answer and a question can travel intact.

## Which chat gets the message?

- **Answers.** HQ follows a verified handoff to the current chat. For a closed worker, HQ first checks for an eligible open lead in the same room. If there is no eligible lead or delivery was explicitly refused, it tries to reopen the worker, then restore its work from a handoff. For `sameSessionOnly`, only the original chat may receive the answer. If delivery is uncertain, the card stays available for review without a second send. Check Activity for the receiving chat.
- **New Slack work.** HQ looks for active work in the source room. A task reference linked to one project can suggest its current HQ lead for confirmation. A new question, conflicting tasks or an unclear room can require your choice. A model suggestion alone cannot send to an existing chat.
- **Slack reactions.** 👾 marks work for routing. Verified conversation history or a strong match with a reliable track record can route it directly. While evidence accumulates, eligible matches can go to a chat with instructions to check first. Set `hqRouterSendFirst` to `false` to disable this early send. 🆕 explicitly requests a new chat.
- **Slack DMs.** The card appears immediately. Routing short fragments waits for 30 seconds of quiet, up to 90 seconds from the first message. An explicit mark skips the wait. A clear continuation can follow your previous choice.
- **Unassigned requests.** In mechanical mode, new actionable Slack DMs, mentions, 👾 marks and ClickUp comments classified as work can go to a project lead. The channel mapping, a task linked to an open question or an explicit project slug must point to one project in the verified room. A model suggestion alone cannot select the project.
- **Project leads.** HQ uses a single open lead for that local repository and room, active in the past five days. If none qualifies, it starts one background lead with the request. If several qualify, choose the chat on the card. When the project is unclear, a new HQ chat checks the source and relevant context. New chats use Auto mode. Messages to people still require approval.
- **On the desktop Board**, choose **Start lead** to open an existing project lead or start one. Choose **+ chat** under a lead to create a linked worker in the lead’s repository. Any open chat that heads a card can take one, even with a finished plan or after a week of quiet. The default agent is Claude. The dropdown also offers Codex.
- **Limits and exceptions.** Review starts only for new messages received since startup within two hours, with a single verified source room and sufficient free Claude capacity (40% by default). Explicit choices, conflicting assignments, possible answers to open questions, unknown sources, mail and GitLab stay on their existing paths. Set `hqRouterNoChatAuto` to `false` to disable automatic startup. An explicit `true` also enables project launches for work marked by the owner. The router, ledger and chats view must be on for automatic HQ review.

## Board and project routing

Board shows every project with an open team: first those with work in progress, an active plan, a draft or a pending decision or wait, then the quiet ones. **Other projects** is folded and holds only projects with none. Search also finds those without expanding the list. Search by project or lead, expand the chat count to see workers, or use **No lead** for an independent HQ conversation. **Your move** identifies an owner decision. **WAITING FOR LEAD** holds a worker for its supervisor. Completed workers close to History after the report and the usual activity, draft, visibility and child-work checks.

Automatic review in HQ works without a project policy. To let new requests reach project leads directly, save the following in `~/.config/orca-plus/project-intake.json` on the desktop host. Use the exact configured HQ path and the rooms you choose. Removing the file returns ordinary requests to HQ review. The app rechecks the policy at admission and requires an Auto session for automatic project intake.

```json
{ "hqPath": "/Users/me/HQ", "autoLeadRooms": ["work"] }
```

Optional display names live in `board-projects.json` in the HQ folder. Keys identify a room, project slug and optionally the plan prefix after its date. A label only changes presentation. Use optional `aliases` for local names at the beginning of an HQ lead title. An unambiguous name can group an otherwise unassigned lead into an existing project in the visible room. Closing a plan keeps its display name for the original open lead without restoring the plan or changing routing.

```json
{
  "work": {
    "store-api": { "label": "Store", "aliases": ["Shop"], "plans": { "catalog": "Catalog" } }
  }
}
```

## What ClickUp checks

An open question can have a saved link without active monitoring. Use a ClickUp URL or the equivalent reference below. A linked recipient needs a ClickUp user ID.

| Source       | Reference                          | What HQ checks                                                                                                                                         |
| ------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Task         | `clickup:<task>`                   | Comments from the linked recipient. Without one, HQ keeps the link for reference.                                                                      |
| Comment      | `clickup:<task>:<comment>`         | Your verified comment thread, mentions of you and relevant comments from the recipient. Nested links can include both `comment` and `threadedComment`. |
| Direct chat  | `clickup:chat:<channel>`           | Top-level messages in a verified two-person DM with the linked recipient.                                                                              |
| Chat message | `clickup:chat:<channel>:<message>` | Your question's thread with a linked recipient. A top-level DM question also checks the DM itself. Channels and group DMs require a specific question. |

On the Board, **Last read** records a successful check by Orca+. It says nothing about whether the recipient saw your message. For **No confirmed read** or a failed attempt, check the reason, workspace, recipient and original question. For pre-existing URL and Chat entries, HQ skips messages from before monitoring started.

## Check routing offline

From a checkout with Node 24 and installed dependencies, set `DB` to a private Pulse database copy and `ARCH` to a matching Slack DM archive directory. Replace the example date and time zone. The cutoff is exclusive.

```sh
node --experimental-strip-types scripts/hq-router-replay-1218.ts "$DB" 2026-01-15 --zone UTC --no-model
node node_modules/tsx/dist/cli.mjs scripts/hq-router-replay-dm.ts "$ARCH/cards.tsv" 2026-01-15 --zone UTC --before 2026-01-15T18:00:00Z --db "$DB" --step 30
```

The first command compares logged routes with choices. The second replays DM grouping and reads `owner_dm_ts.tsv` if present beside `cards.tsv`. Both print aggregates without sending messages or calling models. Exit code 2 indicates insufficient evidence. Historical logs alone cannot reconstruct the original candidates.

## Optional local observations

Recording is off by default. On macOS, quit Orca+ and launch it from a private shell. Normal routing remains active.

```sh
export ORCA_HQ_ROUTER_SHADOW_DIR="$(mktemp -d /tmp/orca-routing.XXXXXXXX)"
export ORCA_HQ_ROUTER_SHADOW_KEY="$(openssl rand -hex 32)"
"/Applications/Orca Plus.app/Contents/MacOS/Orca Plus"
```

Use an absolute directory and a secret of at least 32 characters. Daily files contain timestamps, rules, route type and keyed identifiers for events, candidates, the shortlist, proposal and selected target. They omit text, names and links. Keep the files and key private.

After quitting, check for recorded decisions without printing their contents. Use the same shell and a fresh database copy.

```sh
wc -l "$ORCA_HQ_ROUTER_SHADOW_DIR"/router-observations/*.jsonl
```

Set `SNAPSHOT` to the relevant file. Repeat `--snapshots` for a local day spanning two UTC files.

```sh
node --experimental-strip-types scripts/hq-router-replay-1218.ts "$DB" 2026-01-15 --zone UTC --snapshots "$SNAPSHOT"
unset ORCA_HQ_ROUTER_SHADOW_KEY ORCA_HQ_ROUTER_SHADOW_DIR
```

Launch normally to keep recording off. Unsetting the variables leaves existing files in place. Each write keeps up to seven UTC days of files for the same key.
