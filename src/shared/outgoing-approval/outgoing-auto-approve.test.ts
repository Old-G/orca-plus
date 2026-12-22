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
  bash(`docker --context prod compose --env-file .env down -v`),
  bash(`docker --context prod compose --env-file .env rm -fsv`),
  bash(`cat .env && docker --context prod container rm --volumes app-1`),
  bash(`cat .env && docker -H ssh://host rm -fv app-1`),
  // Codex 22.12: every spelling of a Docker command that drops volumes, local or by another daemon.
  ...[
    `docker container remove --volumes app-1`,
    `docker --context prod container remove -v app-1`,
    `DOCKER_HOST=ssh://host docker rm -fsv app-1`,
    `docker rm app-1 --volumes=true`,
    `docker-compose -f prod.yml rm -fv`,
    `docker-compose down --volumes`,
    `docker compose -p app down --volumes`,
    `docker compose -p exec down -v`,
    `docker compose -papp rm -fsv run`,
    `docker compose --workdir /srv/app down -v`,
    `docker compose -f./compose.yml rm -fsv`,
    `docker compose -f "My App/compose.yml" down -v`,
    `docker compose -f "R & D/compose.yml" down -v`,
    `docker compose -f "a \\"b\\"; c.yml" down -v`,
    `docker compose -f O\\'Brien/compose.yml down -v`,
    `docker compose "down" '-v'`,
    `docker compose down \\\n  --volumes`,
    `docker -Dc prod rm -v app-1`,
    `docker -H ssh://host volume remove data`,
    `docker "volume" "rm" data`,
    `docker volume prune -f`,
    `docker exec app-1 docker volume rm data`,
    `docker --context prod system prune -af --volumes`,
    `docker system prune -f "--volumes"`,
    // Lead 22.12, rule by meaning: any container engine, any delete verb, any volume sign.
    `podman rm -fv app-1`,
    `podman volume rm data`,
    `nerdctl compose down --volumes`,
    `nerdctl container rm -vf app-1`,
    `podman-compose down -v`,
    `docker volume delete data`,
    `docker volume create data`,
    `docker volumes prune`,
    `docker ps; docker exec app-1 rm -v /tmp/f`,
    `docker exec db rm -rv /var/lib/postgresql/data`,
    `docker run --rm -v data:/d img rm -Rv /d`,
    `podman "volume" import data dump.tar`,
    `podman volume --log-level=debug rm data`,
    `ssh host 'nerdctl volume --debug prune -f'`,
    `docker volume 2>/dev/null rm data`,
    `docker volume rm ls-backup`,
    `docker volume ls|head; docker volume rm data`,
    `docker --config "R & D" volume create data`,
    `docker run -v data:/d img rm -rf /d`,
    `docker run --mount type=volume,src=data,dst=/d img rm -f /d/x`,
    `docker run --rm \\\n  -v data:/d \\\n  alpine rm -f /d/x`,
    `docker run --rm -v data:/d alpine sh -c 'cd /d && rm -f x'`,
    `docker run --rm -v "$PWD/my data:/d" alpine /bin/rm -f /d/x`,
    `docker run --rm --volumes-from app-1 alpine rm -f /d/x`,
    `docker run --rm --entrypoint rm -v "$SPEC" alpine -f /d/x`,
    `docker run --rm -i -v data:/d alpine sh <<'EOF'\nrm -f /d/x\nEOF`,
    `docker run --rm -v data:/d alpine sh -c "echo \\"a b\\" && rm -f /d/x"`,
    `docker compose down -vt10`,
    `docker compose down --volume`,
    // Review of #335: the engine sits in a variable or a function, away from the `volume` word.
    `D="docker"; $D volume rm data`,
    `D="ssh host docker"; $D volume rm data`,
    `d() { ssh host docker "$@"; }; d volume rm data`,
    `docker \${CTX:+--context $CTX} volume rm data`,
    `docker $CTX volume prune -f`,
    `docker volume --help; docker volume rm data`,
    // Codex on #319: a container's own `rm -v` may empty a mounted volume, so it keeps its card.
    `docker exec app-1 rm -v /tmp/f`,
    `ssh host docker exec app-1 rm -v /tmp/f`
  ].map((command) => bash(`cat .env && ${command}`)),
  bash(`cat .env && rsync -a --delete dist/ "host:/srv/app/"`),
  bash(`ssh host 'echo A=1 x->/srv/app/.env'`),
  // A note whose file is then run is no note.
  bash(`cat > /tmp/x.md <<'EOF'\nrm -rf /srv/app\nEOF\nssh host sh < /tmp/x.md`),
  bash(`ssh host 'docker --context x compose down -v'`),
  // Codex 22.12: volume loss through a remote Docker context holds without ssh.
  bash(`docker --context prod compose --env-file .env down -v`),
  bash(`DOCKER_HOST=ssh://host docker volume rm data`),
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
  ...[
    `docker rm -f app-1`,
    `docker compose down`,
    `docker compose down && docker volume ls`,
    `docker volume inspect data`,
    `docker system prune -af`,
    `docker run --rm -v src:/dst img`,
    `docker compose -f docker-compose.dev.yml up -d app-v2`,
    `rm -rf dist; docker run -v src:/dst img`,
    `docker ps`,
    `docker compose up -d`,
    `docker logs app-1`,
    `docker run --mount type=volume,src=data,dst=/d --rm img`,
    `docker inspect --type "volume" data`,
    `docker inspect --type "volume" prune`,
    `docker volume ls|head`,
    `docker run -v src:/dst img; rm -rf dist`,
    `bash -c 'docker run -v src:/dst img'; bash -c 'rm -rf dist'`,
    `docker volume ls; docker ps`,
    `docker volume --help`
  ].map((command) => bash(`cat .env && ${command}`)),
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
