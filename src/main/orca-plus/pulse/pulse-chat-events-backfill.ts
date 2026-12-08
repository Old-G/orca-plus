// Router v4 T2: the one-time fill of chat_events from the tables that held these facts before it. Only
// facts with evidence: a send needs the ledger row its Slack result wrote (a draft marked sent was only
// released); a 👾 needs the reaction intake (an inbox card or an answer mark), not a route key, which a
// pasted link has too, and a mention card shares its key (Codex r2); a handoff needs the journal row written
// once the successor took the work, not a parent link reserved before; a 🆕's chat the router started is no
// owner choice; a Lead move table keeps only its latest state, so it fills one snapshot per chat.

/** Channel and message ts of a `<prefix>:<channel>:<ts>` key; `from` is the 1-based start after the prefix. */
const ch = (col: string, from: number): string =>
  `substr(${col}, ${from}, instr(substr(${col}, ${from}), ':') - 1)`
const tail = (col: string, from: number): string =>
  `substr(substr(${col}, ${from}), instr(substr(${col}, ${from}), ':') + 1)`
const SLACK_KEY = (col: string): string => `${col} GLOB 'slack:[A-Z0-9]*:[0-9]*.[0-9]*'`
const slackCh = (col: string): string => `CASE WHEN ${SLACK_KEY(col)} THEN ${ch(col, 7)} END`
const slackTs = (col: string): string => `CASE WHEN ${SLACK_KEY(col)} THEN ${tail(col, 7)} END`

/** Fills the log once from the tables that already hold these facts, oldest state they kept. Each insert
 *  carries the dedupe key the live writer uses for the same fact, so a re-run or a live row adds nothing. */
/** Codex 08.12: a plan's Lead handover on the Lead's own thread, from its journal row — unless the log
 *  already has that handover (same new chat, same old Lead by id or address). Run once per database, its
 *  step mark in chat_events_steps (Codex r2): retention may later drop every such row, and the next open
 *  must not bring them back. */
export const CHAT_EVENTS_PLAN_HANDOVERS = `
INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, source, detail, dedupe)
SELECT j.at, 'lead_handover', j.ref_id, j.session_id, 'backfill:journal',
  json_object('fromSession', j.session_id, 'planOnly', json('true')),
  'lead_handover:plan:' || j.session_id || ':' || j.ref_id
FROM journal j WHERE j.kind = 'session.plan' AND j.dedupe_key LIKE 'session.plan:lead-handover:%'
  AND j.session_id IS NOT NULL AND j.ref_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM chat_events e WHERE e.kind = 'lead_handover' AND e.session_id = j.ref_id
    AND json_extract(e.detail, '$.fromLead') IN (j.session_id, COALESCE(j.address, j.session_id)));
INSERT OR IGNORE INTO chat_events_steps (step, at) VALUES ('plan_handovers', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
`

export const CHAT_EVENTS_BACKFILL = `
INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, channel, ts, thread_ts, ref, source, detail, dedupe)
SELECT m.at, 'send', m.session_id, NULL,
  CASE WHEN c.key LIKE 'slack:%' THEN substr(c.key, 7, instr(substr(c.key, 7), ':') - 1) END,
  CASE WHEN c.key LIKE 'slack:%' THEN m.ts END,
  CASE WHEN c.key LIKE 'slack:%' THEN COALESCE((SELECT b.thread_ts FROM router_bindings b
    WHERE b.channel = substr(c.key, 7, instr(substr(c.key, 7), ':') - 1) AND b.ts = m.ts LIMIT 1),
    NULLIF(substr(substr(c.key, 7), instr(substr(c.key, 7), ':') + 1), '')) END,
  c.key, 'backfill:conversation_messages',
  json_object('decisionId', m.decision_id, 'draftId', (SELECT d.draft_id FROM decisions d WHERE d.id = m.decision_id)),
  'send:' || CASE WHEN c.key LIKE 'slack:%' THEN substr(c.key, 7, instr(substr(c.key, 7), ':') - 1) ELSE c.key END || ':' || m.ts
FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
WHERE m.direction = 'out' AND m.reader = 'sent';

INSERT OR IGNORE INTO chat_events (at, kind, session_id, channel, ts, thread_ts, ref, source, detail, dedupe)
SELECT b.at, 'send', b.chat, b.channel, b.ts, b.thread_ts, 'slack:' || b.channel || ':' || COALESCE(b.thread_ts, ''),
  'backfill:router_bindings', json_object('task', b.task), 'send:' || b.channel || ':' || b.ts
FROM router_bindings b WHERE b.source = 'approve';

INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, source, dedupe)
SELECT at, CASE via WHEN 'send' THEN 'relay' ELSE 'launch' END, session_id, parent_session_id,
  'backfill:chat_links', 'link:' || session_id
FROM chat_links;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, source, dedupe)
SELECT at, 'handoff', session_id, ref_id, 'backfill:journal', 'handoff:' || session_id || ':' || ref_id
FROM journal WHERE kind = 'session.handoff' AND session_id IS NOT NULL AND ref_id IS NOT NULL;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, source, detail, dedupe)
SELECT at, 'handoff', session_id, ref_id, 'backfill:journal', json_object('seeded', 1),
  'handoff:' || session_id || ':' || ref_id
FROM journal WHERE kind = 'session.open' AND ref_kind = 'session' AND session_id IS NOT NULL
  AND ref_id IS NOT NULL;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, ref, source, dedupe)
SELECT at, 'close', session_id, id, 'backfill:journal', 'close:' || id
FROM journal WHERE kind = 'session.close' AND session_id IS NOT NULL;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, source, detail, dedupe)
SELECT s.closed_at, 'close', s.session_id, 'backfill:sessions', json_object('noJournalRow', 1),
  'close:sessions:' || s.session_id
FROM sessions s WHERE s.state = 'closed' AND s.closed_at IS NOT NULL AND NOT EXISTS
  (SELECT 1 FROM journal j WHERE j.kind = 'session.close' AND j.session_id = s.session_id);

INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, source, detail, dedupe)
SELECT MAX(at), 'lead_move', session_id, NULLIF(to_session_id, ''), 'backfill:chat_lead_moves',
  json_object('chat', chat, 'toLead', to_lead, 'snapshot', 1), 'lead_move:snapshot:' || chat
FROM chat_lead_moves GROUP BY chat;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, source, detail, dedupe)
SELECT at, 'lead_handover', NULLIF(to_session_id, ''), 'backfill:lead_handovers',
  json_object('fromLead', from_lead, 'toLead', to_lead, 'snapshot', 1),
  'lead_handover:' || from_lead || ':' || to_lead || ':' || at
FROM lead_handovers;

${CHAT_EVENTS_PLAN_HANDOVERS}

INSERT OR IGNORE INTO chat_events (at, kind, channel, ts, ref, source, detail, dedupe)
SELECT at, 'answer_mark', ${ch('key', 11)}, ${tail('key', 11)}, key, 'backfill:router_answer_marks',
  json_object('answer', state), 'answer_mark:' || substr(key, 11)
FROM router_answer_marks WHERE key GLOB 'hq-intake:[A-Z0-9]*:[0-9]*.[0-9]*';

INSERT OR IGNORE INTO chat_events (at, kind, channel, ts, thread_ts, ref, source, detail, dedupe)
SELECT created_at, 'mark', ${ch('dedupe_key', 11)}, ${tail('dedupe_key', 11)}, json_extract(ref_id, '$.threadTs'),
  dedupe_key, 'backfill:inbox',
  json_object('mark', CASE WHEN json_extract(ref_id, '$.newMark') THEN 'new' ELSE 'intake' END,
    'author', json_extract(ref_id, '$.author'), 'authorId', json_extract(ref_id, '$.authorSlackId'),
    'venue', json_extract(ref_id, '$.venue'), 'msgAt', json_extract(ref_id, '$.at'),
    'text', substr(json_extract(ref_id, '$.text'), 1, 2000),
    'textIsCard', json_type(ref_id, '$.more') IS NOT NULL),
  'mark:' || substr(dedupe_key, 11)
FROM inbox WHERE kind = 'hq-intake' AND dedupe_key GLOB 'hq-intake:[A-Z0-9]*:[0-9]*.[0-9]*'
  AND json_valid(ref_id) AND json_extract(ref_id, '$.via') IS NULL AND json_extract(ref_id, '$.pasted') IS NULL;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, channel, ts, ref, source, detail, dedupe)
SELECT at, 'route', NULLIF(target, 'new'), ${slackCh('key')}, ${slackTs('key')}, key, 'backfill:router_log',
  json_object('how', how, 'target', target, 'top', json(top), 'auto', auto, 'autoClass', auto_class),
  'route:' || key || ':' || how || ':' || target || ':' || auto || ':' || COALESCE(auto_class, '') || ':' || top
FROM router_log;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, channel, ts, ref, source, detail, dedupe)
SELECT outcome_at, 'outcome', chosen, NULLIF(target, 'new'), ${slackCh('key')}, ${slackTs('key')}, key,
  'backfill:router_log', json_object('outcome', outcome, 'reason', reason),
  'outcome:' || key || ':' || outcome || ':' || outcome_at
FROM router_log WHERE outcome IS NOT NULL AND outcome_at IS NOT NULL;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, channel, ts, ref, source, detail, dedupe)
SELECT chosen_at, 'owner_choice', chosen, NULLIF(target, 'new'), ${slackCh('key')}, ${slackTs('key')}, key,
  'backfill:router_log', json_object('fix', chosen <> target),
  'owner_choice:' || key || ':' || chosen || ':' || chosen_at
FROM router_log WHERE chosen IS NOT NULL AND chosen_at IS NOT NULL
  AND outcome IN ('sent', 'other', 'paste') AND (auto = 0 OR outcome = 'paste' OR reason IN ('ok', 'wrong-chat'))
  AND how <> 'new-mark';

INSERT OR IGNORE INTO chat_events (at, kind, session_id, channel, ts, ref, source, dedupe)
SELECT at, 'router_send', chat, ${slackCh('key')}, ${slackTs('key')}, key, 'backfill:router_sends',
  'router_send:' || key || ':' || chat
FROM router_sends;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, channel, ts, ref, source, detail, dedupe)
SELECT refused_at, 'router_refusal', chat, ${slackCh('key')}, ${slackTs('key')}, key, 'backfill:router_sends',
  json_object('reason', reason), 'router_refusal:' || key || ':' || chat || ':' || refused_at
FROM router_sends WHERE refused_at IS NOT NULL;

INSERT OR IGNORE INTO chat_events (at, kind, session_id, channel, thread_ts, source, detail, dedupe)
SELECT at, 'bind_choice', chat, channel, thread_ts, 'backfill:router_bindings', json_object('task', task),
  'bind_choice:' || channel || ':' || thread_ts || ':' || chat || ':' || at
FROM router_bindings WHERE source = 'choice';
`
