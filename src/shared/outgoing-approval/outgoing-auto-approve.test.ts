import { afterEach, describe, expect, it } from 'vitest'
import { OutgoingApprovalGate } from '../../main/orca-plus/outgoing-approval/outgoing-approval-gate'
import { PulseDb } from '../../main/orca-plus/pulse/pulse-db'
import { classifyOutgoingToolCall } from './outgoing-action-classifier'
import {
  autoApprovesCall,
  outgoingHoldClass,
  DEFAULT_ORCA_PLUS_AUTO_APPROVE,
  mergeOrcaPlusAutoApprove,
  orcaPlusAutoApprove,
  type OrcaPlusAutoApprove
} from './outgoing-auto-approve'

type Call = { tool: string; input: Record<string, unknown> }
const bash = (command: string): Call => ({ tool: 'Bash', input: { command } })

const MESSAGES: Call[] = [
  {
    tool: 'mcp__claude_ai_Slack__slack_send_message',
    input: { channel_id: 'D1', message: 'Привет, Анна' }
  },
  {
    tool: 'mcp__claude_ai_Gmail__send_message',
    input: { to: 'a@example.com', body: 'Hello' }
  },
  {
    tool: 'mcp__gcal__create_event',
    input: { summary: 'Sync', attendees: ['a@example.com'] }
  },
  {
    tool: 'mcp__claude_ai_ClickUp__clickup_create_comment',
    input: { task_id: '86abc', comment_text: 'Hi [@Ann](#user_mention#1)' }
  },
  bash(`curl -X POST https://hooks.slack.com/services/T0/B0/xyz -d '{"text":"hi"}'`),
  bash(`curl -s https://api.telegram.org/bot123:abc/sendMessage -d chat_id=1 -d text=hi`)
]

const PROD: Call[] = [
  bash(`ssh host psql -c "UPDATE users SET name='x' WHERE id=1"`),
  bash(`ssh host 'cd app && alembic upgrade head'`),
  bash(`ssh host docker volume rm data`),
  bash(`ssh host 'rm -rf /srv/app/data'`),
  bash(`kubectl delete deploy x`),
  bash(`curl -X DELETE https://api.provider.example/v1/volumes/vol-1`),
  bash(`gh repo delete o/r --yes`),
  bash(`npx "sequelize-cli" db:migrate --url postgres://db.prod.example/app`),
  bash(`ssh host 'cd /srv/app && docker compose --env-file .env down -v'`),
  bash(`ssh host 'cd /srv/app && docker --context prod compose --env-file .env down -v'`),
  bash(`gh api -X DELETE repos/releases/site`),
  bash(`git push --force origin main`),
  bash(`git push -f origin +HEAD:custom`),
  bash(`git push --force`),
  // Owner 22.12: a write to a server's .env or an upload of one is prod.
  bash(`ssh host "echo A=1 >> /srv/app/.env"`),
  bash(`ssh host 'cd /srv/app && sed -i "s/^A=0$/A=1/" .env'`),
  bash(`scp .env host:/srv/app/.env`),
  bash(`ssh host 'echo A=1>>/srv/app/.env'`),
  bash(`cat .env && rsync -a --delete dist/ host:/srv/app/`),
  bash(`cat .env && rsync -a --delete dist/ "host:/srv/app/"`),
  bash(`ssh host 'echo A=1 x->/srv/app/.env'`),
  // A note whose file is then run is no note.
  bash(`cat > /tmp/x.md <<'EOF'\nrm -rf /srv/app\nEOF\nssh host sh < /tmp/x.md`),
  bash(`ssh host 'docker --context x compose down -v'`),
  bash(`git push --force-with-lease origin 'refs/heads/*:refs/heads/*'`),
  bash(`git push --force origin '+refs/heads/*:refs/heads/*'`),
  bash(`gh api -X DELETE repos/o/r/git/refs/heads/main`),
  bash(`glab api -X DELETE projects/1/repository/branches/main`),
  {
    tool: 'mcp__claude_ai_ClickUp__clickup_execute_operator',
    input: { model: 'task', operator: 'delete_many', parameters: { task_ids: ['a', 'b'] } }
  }
]

const OTHER: Call[] = [
  bash(`cat .env`),
  bash(`git push --force origin feat/x`),
  bash(`gh release delete v1 --yes`),
  bash(`gh api -X DELETE "/repos/o/r/releases/123"`),
  bash(`cat .env && sqlite3 -readonly app.db .tables`),
  // Owner 22.12: a server name alone no longer holds — reads on a server and local databases pass.
  bash(`cat .env && psql -h 127.0.0.1 -c "UPDATE t SET a=1"`),
  bash(`cat .env && sqlite3 app.db "DELETE FROM t"`),
  bash(
    `ssh host 'cd ~/app && grep MODEL .env; docker exec app-1 sh -c "tool --help" 2>&1 | grep -iE "json|usage" | head'`
  ),
  bash(`ssh host 'grep -E "^WEEKLY_" /opt/app/.env' 2>&1 | sed 's/=U.*/=<ids>/'`),
  {
    tool: 'mcp__claude_ai_ClickUp__clickup_execute_operator',
    input: { model: 'comment', operator: 'delete', parameters: { comment_id: '1' } }
  }
]

function decide(call: Call, settings: Partial<OrcaPlusAutoApprove>): boolean {
  const action = classifyOutgoingToolCall(call.tool, call.input, '/repo')
  expect(action, JSON.stringify(call)).not.toBeNull()
  return autoApprovesCall(orcaPlusAutoApprove({ orcaPlusAutoApprove: settings }), action!, {
    toolName: call.tool,
    toolInput: call.input,
    cwd: '/repo'
  })
}

const approvesAll = (calls: Call[], settings: Partial<OrcaPlusAutoApprove>) =>
  calls.map((call) => decide(call, settings))

describe('auto-approve classes', () => {
  it('defaults hold messages and prod, pass the rest', () => {
    expect(approvesAll(MESSAGES, {})).toEqual(MESSAGES.map(() => false))
    expect(
      PROD.filter((call) => decide(call, {})).map((call) => call.input.command ?? call.tool)
    ).toEqual([])
    expect(approvesAll(PROD, {})).toEqual(PROD.map(() => false))
    expect(
      OTHER.filter((call) => !decide(call, {})).map((call) => call.input.command ?? call.tool)
    ).toEqual([])
    expect(approvesAll(OTHER, {})).toEqual(OTHER.map(() => true))
  })

  it('agentActions off holds everything', () => {
    for (const call of [...MESSAGES, ...PROD, ...OTHER]) {
      expect(decide(call, { agentActions: false })).toBe(false)
    }
  })

  it('holdMessages off lets messages through but still holds prod', () => {
    expect(approvesAll(MESSAGES, { holdMessages: false })).toEqual(MESSAGES.map(() => true))
    expect(approvesAll(PROD, { holdMessages: false })).toEqual(PROD.map(() => false))
  })

  it('holdProd off lets prod through but still holds messages', () => {
    expect(approvesAll(PROD, { holdProd: false })).toEqual(PROD.map(() => true))
    expect(approvesAll(MESSAGES, { holdProd: false })).toEqual(MESSAGES.map(() => false))
  })

  it('unset settings read as the defaults', () => {
    expect(orcaPlusAutoApprove({})).toEqual(DEFAULT_ORCA_PLUS_AUTO_APPROVE)
    expect(orcaPlusAutoApprove({ orcaPlusAutoApprove: null })).toEqual(
      DEFAULT_ORCA_PLUS_AUTO_APPROVE
    )
  })
})

describe('notes', () => {
  // Owner 22.12: a note appended to a text file is data — its words run nowhere, so no card at all.
  it('a quoted heredoc into a note file is not judged by its text', () => {
    for (const command of [
      `cat >> runs/T1.md <<'EOF'\n- checked: ssh host 'rm -rf /srv/x'; grep TOKEN .env\nEOF\ngit add runs/T1.md`,
      `cd ~/HQ && cat > $S/cmd.txt <<'EOF'\nssh host 'psql -c "DELETE FROM t"'\nEOF`,
      `D=$(mktemp -d) && cat > $D/brief.md <<'EOF'\nssh host 'rm -rf ~/old'\nEOF\norca agent launch --prompt "$(cat $D/brief.md)" --json 2>&1 | tail -5`
    ]) {
      expect(classifyOutgoingToolCall('Bash', { command }, '/repo'), command).toBeNull()
    }
  })

  it('an unquoted heredoc, a script file or a note then run keeps its card', () => {
    for (const command of [
      `cat >> runs/T1.md <<EOF\nssh host 'rm -rf /srv/x'\nEOF`,
      `cat > /tmp/x.sh <<'EOF'\nssh host 'rm -rf /srv/x'\nEOF`,
      `cat > /tmp/x.md <<'EOF'\nssh host 'rm -rf /srv/x'\nEOF\nbash /tmp/x.md`,
      `cat > /tmp/x.md <<'EOF'\nssh host 'rm -rf /srv/x'\nEOF\nhead /tmp/x.md | sh`,
      `bash <<EOF\ncat > n.md <<'X'\n$(ssh host 'rm -rf /srv/x')\nX\nEOF`,
      `cat <<'A' >/dev/null; bash <<B\nx\nA\ncat > n.md <<'X'\n$(ssh host 'rm -rf /srv/x')\nX\nB`
    ]) {
      expect(classifyOutgoingToolCall('Bash', { command }, '/repo'), command).not.toBeNull()
    }
  })
})

describe('switch patch', () => {
  it('a one-key patch keeps the other stored switches', () => {
    expect(
      mergeOrcaPlusAutoApprove({ agentActions: false, holdMessages: false }, { holdProd: true })
    ).toEqual({ agentActions: false, holdMessages: false, holdProd: true })
  })
})

describe('hold class', () => {
  it('comes from the rule and defaults to a held class', () => {
    const base = { service: 'x', operation: 'y', target: null, body: '', editField: null }
    expect(outgoingHoldClass({ ...base, draftKind: 'other' })).toBe('prod')
    expect(outgoingHoldClass({ ...base, draftKind: 'message' })).toBe('message')
    expect(outgoingHoldClass({ ...base, draftKind: 'other', hold: 'other' })).toBe('other')
  })

  it('a bulk ClickUp delete is prod, not a message', () => {
    const action = classifyOutgoingToolCall('mcp__claude_ai_ClickUp__clickup_execute_operator', {
      model: 'task',
      operator: 'delete_many'
    })
    expect(action?.hold).toBe('prod')
  })

  it('an event with attendees stays a message', () => {
    expect(
      classifyOutgoingToolCall('mcp__gcal__create_event', { attendees: ['a@b.c'] })?.hold
    ).toBe('message')
  })
})

describe('compound and continued commands', () => {
  const held = (command: string, cwd = '/repo'): boolean => {
    const action = classifyOutgoingToolCall('Bash', { command }, cwd)!
    return autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, {
      toolName: 'Bash',
      toolInput: { command },
      cwd
    })
  }

  it('a destructive push does not excuse a prod write in the same command', () => {
    expect(held(`git push --force origin feat/x`)).toBe(true)
    expect(
      held(`git push --force origin feat/x && ssh prod psql -c "ALTER TABLE t ADD c int"`)
    ).toBe(false)
  })

  it('a migration split over continued lines stays prod', () => {
    expect(held(`ssh prod \\\n  psql -c "ALTER TABLE t \\\n ADD c int"`)).toBe(false)
  })
})

describe('own hosts (owner 22.12: a write or .env edit on our servers passes, a delete keeps its card)', () => {
  const OWN = ['host-a', 'host-b']
  const passes = (command: string, ownHosts: string[] = OWN): boolean => {
    const action = classifyOutgoingToolCall('Bash', { command }, '/repo')
    expect(action, command).not.toBeNull()
    return autoApprovesCall(
      DEFAULT_ORCA_PLUS_AUTO_APPROVE,
      action!,
      { toolName: 'Bash', toolInput: { command }, cwd: '/repo' },
      ownHosts
    )
  }
  const WRITES = [
    `ssh host-a "echo A=1 >> /srv/app/.env"`,
    `ssh host-b 'sed -i "s/^A=.*/A=2/" /srv/app/.env'`,
    `ssh -p 2222 deploy@host-a 'printf "A=1" >> /srv/app/.env'`
  ]
  const RESTARTS = [
    `ssh host-a 'docker compose --project-directory /srv/app restart api'`,
    `ssh host-b sudo systemctl restart app`
  ]

  it('a write or .env edit on a listed host passes', () => {
    expect(WRITES.map((command) => passes(command))).toEqual(WRITES.map(() => true))
    const restarts = RESTARTS.map((command) => {
      const action = classifyOutgoingToolCall('Bash', { command }, '/repo')
      const call = { toolName: 'Bash', toolInput: { command }, cwd: '/repo' }
      return action === null || autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, call, OWN)
    })
    expect(restarts).toEqual(RESTARTS.map(() => true))
  })

  it('no list holds as before', () => {
    expect(WRITES.map((command) => passes(command, []))).toEqual(WRITES.map(() => false))
    expect(approvesAll(PROD, {})).toEqual(PROD.map(() => false))
  })

  it('a database write or migration keeps the card on a listed host too (lead 22.12)', () => {
    const held = [
      `ssh host-a psql -c "UPDATE users SET name='x' WHERE id=1"`,
      `ssh host-a 'psql -c "INSERT INTO t VALUES (1)"'`,
      `ssh host-a 'docker exec db psql -U app -c "UPDATE users SET plan=2 WHERE id=1"'`,
      `ssh host-a 'docker exec db psql -c "ALTER TABLE t ADD COLUMN c int"'`,
      `ssh host-a 'cd app && alembic upgrade head'`,
      `ssh host-a 'docker exec api alembic upgrade head'`,
      `ssh host-a 'echo A=1 >> .env; docker exec db mysql -e "UPDATE t SET a=1"'`
    ]
    expect(held.map((command) => passes(command))).toEqual(held.map(() => false))
    const select = `ssh host-a 'psql -c "SELECT count(*) FROM users"'`
    expect(classifyOutgoingToolCall('Bash', { command: select }, '/repo')).toBeNull()
  })

  it('a delete, an unlisted host or code the text does not show keeps the card', () => {
    const held = [
      // Lead 22.12: one plain ssh call with one listed step; anything more keeps the card.
      `ssh host-b 'cd /srv/app && sed -i "s/^A=.*/A=2/" .env'`,
      `ssh host-a 'echo A=1 >> /srv/.env' && ssh host-b 'cat /srv/.env'`,
      `ssh host-a 'sed -i "s/^A=.*/A=2/" /srv/.env; git log -1' 2>&1 | tail -5`,
      `ssh host-a 'cp -p /srv/.env /srv/.env.bak'`,
      `ssh host-a 'echo A=1 > /srv/app/.env'`,
      `ssh host-a 'echo A=1 >> /srv/.env && docker compose up -d api'`,
      `ssh host-a 'sed -i -e "s/a/b/w /srv/x" /srv/.env'`,
      `ssh host-a 'sed -i -n "1w /srv/app/docker-compose.yml" /srv/.env'`,
      `ssh host-a 'sed -i "s/a/b/e" /srv/.env'`,
      `ssh host-a 'rm -rf /srv/app/data'`,
      `ssh host-a docker volume rm data`,
      `ssh host-a psql -c "DELETE FROM users"`,
      `ssh host-a 'docker exec db psql -c "ALTER TABLE t DROP COLUMN c"'`,
      `ssh host-a 'cd /srv/app && docker compose --env-file .env down -v'`,
      `ssh host-a 'echo X > /srv/app/config.yml && echo A=1 >> .env'`,
      `ssh host-a 'mv /tmp/x /srv/app/app.db && echo A=1 >> .env'`,
      `ssh host-a "echo A=1 >> /srv/.env" && rm -rf build`,
      `ssh host-c "echo A=1 >> /srv/app/.env"`,
      `ssh host-a.example.com 'echo A=1 >> /srv/.env'`,
      `ssh host-a 'echo A=1 >> /srv/.env' & ssh host-c 'echo A=1 >> /srv/.env'`,
      `for h in host-a host-c; do ssh $h 'echo A=1 >> /srv/.env'; done`,
      `ssh -o HostName=10.0.0.9 host-a 'echo A=1 >> /srv/.env'`,
      `ssh -J host-c host-a 'echo A=1 >> /srv/.env'`,
      `ssh host-a bash <<'E'\nssh host-c 'echo A=1 >> /srv/.env'\nE`,
      `ssh host-a bash <<'E'\ncurl -X POST https://x.example/\necho A=1 >> /srv/.env\nE`,
      `ssh host-a "$(cat x.sh) >> .env"`,
      `ssh host-a 'bash -s' < deploy.sh && ssh host-a 'echo A=1 >> /srv/.env'`,
      `cat deploy.sh | ssh host-a bash; ssh host-a 'echo A=1 >> /srv/.env'`,
      // Review 22.12: a deny list is spelled around; only listed steps pass.
      `ssh host-a 'echo A=1 >> .env; $X$Y -rf /srv'`,
      `ssh host-a "echo A=1 >> .env; $'\\x72m' -rf /srv"`,
      `ssh host-a 'echo A=1 >> .env; /bin/r[m] -rf /srv'`,
      `ssh host-a 'echo A=1 >> .env; redis-cli GETDEL k'`,
      `ssh host-a 'echo A=1 >> .env; find /srv -fprint /srv/app.db'`,
      `ssh host-a 'echo A=1 >> .env; tar xf b.tar -C /srv; unzip -o b.zip'`,
      `ssh host-a 'echo A=1 >> .env; PGHOST=db2 psql -c "UPDATE t SET a=1"'`,
      `ssh host-a 'echo A=1 >> .env; psql -h db2 -c "UPDATE t SET a=1"'`,
      `ssh host-a 'echo A=1 >> .env; psql -c "\\! sh x"'`,
      `ssh host-a 'echo A=1 >> .env; psql -c "EXECUTE p"'`,
      `ssh host-a 'echo A=1 >> .env; psql -f migrate.sql'`,
      `ssh host-a 'echo A=1 >> .env; mongosh db2:27017; docker -H=tcp://x ps'`,
      `ssh host-a 'echo A=1 >> .env; mysql --defaults-extra-file=x -e "UPDATE t SET a=1"'`,
      `ssh host-a 'echo A=1 >> .env; git push origin main; aws s3 ls; gh api x'`,
      `ssh host-a 'echo A=1 >> .env; ./x.sh; bash deploy.sh; . ./env.sh; make; npm run x'`,
      `ssh host-a 'echo A=1 >> .env; sort "x; echo" -o /srv/app.db'`,
      `ssh host-a 'echo A=1 >> .env; sed -i "s/a/b/" config.yml'`,
      `ssh host-a 'echo A=1 >> .env; echo x >> ~/.bashrc'`,
      `ssh host-a 'echo A=1 >> .env; git -c core.pager=x log; docker compose -f x.yml up -d'`,
      `ssh host-a 'echo A=1 >> .env; docker exec db sh -c "echo A=1 >> .env; r\\m -rf /d"'`,
      `ssh host-a 'echo A=1 >> .env' && ssh host-a psql <<'E'\nUPDATE t SET a=1;\nE`
    ]
    expect(held.map((command) => passes(command))).toEqual(held.map(() => false))
  })

  it('agentActions off holds a listed host too', () => {
    const command = WRITES[0]
    const action = classifyOutgoingToolCall('Bash', { command }, '/repo')!
    const off = orcaPlusAutoApprove({ orcaPlusAutoApprove: { agentActions: false } })
    const call = { toolName: 'Bash', toolInput: { command }, cwd: '/repo' }
    expect(autoApprovesCall(off, action, call, OWN)).toBe(false)
  })
})

describe('gate with auto-approve', () => {
  const open: PulseDb[] = []
  afterEach(() => {
    for (const db of open.splice(0)) {
      db.close()
    }
  })

  function submit(call: Call, shared?: PulseDb, auto = true) {
    const db = shared ?? new PulseDb(':memory:')
    if (!shared) {
      open.push(db)
    }
    const gate = new OutgoingApprovalGate({
      db: () => db,
      autoApprove: (action, held) =>
        auto && autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, held)
    })
    const reply = gate.submit({
      hook: {
        session_id: 's1',
        cwd: '/repo',
        hook_event_name: 'PreToolUse',
        tool_name: call.tool,
        tool_input: call.input,
        tool_use_id: 'toolu_1'
      },
      agent: 'claude',
      paneKey: null,
      agentSessionId: null
    })
    return { db, reply }
  }

  it('passes an action with a journaled auto decision, holds a message', () => {
    const auto = submit(OTHER[0])
    expect(auto.reply.state).toBe('pass')
    expect(auto.db.listDecisions({ kind: 'approval', limit: 5 })).toMatchObject([
      { outcome: 'approved', source: 'auto' }
    ])
    expect(submit(MESSAGES[0]).reply.state).toBe('pending')
  })

  it('replays an auto-approved call as a bare pass', () => {
    const first = submit(OTHER[0])
    expect(submit(OTHER[0], first.db).reply).toEqual({ state: 'pass' })
  })

  it('leaves an existing pending card on its card', () => {
    const first = submit(OTHER[0], undefined, false)
    expect(first.reply.state).toBe('pending')
    expect(submit(OTHER[0], first.db).reply.state).toBe('pending')
  })
})
