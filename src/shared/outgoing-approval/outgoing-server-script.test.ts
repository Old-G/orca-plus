import { afterEach, beforeEach, expect, it } from 'vitest'
import { parseHqRemoteNoApprove } from '../hq-autonomy'
import { classifyOutgoingToolCall } from './outgoing-action-classifier'
import { autoApprovesCall, DEFAULT_ORCA_PLUS_AUTO_APPROVE } from './outgoing-auto-approve'
import { setScriptReader } from './outgoing-fed-script'
import { setRemoteNoApprove } from './outgoing-remote-own-rules'
import { isStandingRuleEligible } from './outgoing-standing-rules'

const AUTONOMY = [
  'default: 3',
  'remote_no_approve:',
  '  hosts: myserver',
  '  containers: api-mcp-check, *-check, *-shadow'
].join('\n')

const FILES: Record<string, string> = {
  '/w/plan.py': `"""Dry-run unless APPLY=1. dry=False writes."""\ndef run(cfg, dry=False):\n    # dry=False\n    pass\nrun(1, dry=True)`,
  '/w/send.py': 'import app\napp.run(cfg, client, dry=False)'
}

const keepsCard = (command: string): boolean => {
  const action = classifyOutgoingToolCall('Bash', { command })
  const call = { toolName: 'Bash', toolInput: { command }, cwd: null }
  return action !== null && !autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, call)
}

beforeEach(() => {
  setRemoteNoApprove(parseHqRemoteNoApprove(AUTONOMY))
  setScriptReader((_cwd, path) => FILES[path] ?? null)
})
afterEach(() => {
  setRemoteNoApprove(null)
  setScriptReader(() => null)
})

const HELD = [
  `ssh myserver 'docker exec -i -e APPLY=1 -w /app api python -' < /w/plan.py 2>&1 | tail`,
  `ssh me@myserver "docker exec -e 'APPLY=1' api python3 /tmp/x.py"`,
  `ssh myserver 'docker exec -i --env DRY=0 api python -' < /w/plan.py`,
  `ssh myserver 'docker exec -i -e MODE=add api node -' < /w/x.js`,
  `ssh myserver 'docker exec -e MODE=remove api bun /app/roles.ts'`,
  `ssh myserver 'cd ~/api && docker compose exec -T app python -m app.grant --role reader --apply'`,
  `ssh myserver 'docker exec api sh -c "cd /app && APPLY=1 tsx fix.ts"'`,
  `ssh myserver 'APPLY=1; export APPLY; docker exec -e APPLY api python /tmp/x.py'`,
  `R="ssh myserver"; $R 'docker exec -i api python -' < /w/plan.py && $R 'docker exec -i -e APPLY=1 api python -' < /w/plan.py`,
  `ssh myserver 'docker exec -i api python -' < /w/send.py`,
  `ssh myserver 'docker exec -i api python -' <<'EOF'\nrun(cfg, dry=False)\nEOF`,
  `ssh myserver bash <<'EOF'\ncd ~/api\ndocker exec -e APPLY=1 api python /tmp/x.py\nEOF`,
  `ssh myserver 'docker run --rm -e APPLY=1 api-image python /app/x.py'`,
  // One excused call excuses no other.
  `ssh myserver 'docker exec app python -m tools.e2e_cleanup --apply; docker exec -e APPLY=1 api python x.py'`,
  `ssh myserver 'docker exec app sh -c "python -m tools.e2e_cleanup --apply; python fix.py --apply"'`,
  `ssh myserver 'docker exec -e APPLY=1 api-check python x.py; docker exec -e APPLY=1 api python x.py'`
]

it.each(HELD)('a script told to write in a working container keeps a card: %s', (command) => {
  expect(keepsCard(command)).toBe(true)
})

it.each([
  `ssh myserver 'docker exec -i -e DRY=1 api python -' < /w/plan.py`,
  `ssh myserver 'docker exec -i api python -' < /w/plan.py`,
  `ssh myserver 'docker exec -i api python -' <<'EOF'\n"""Dry-run.\nRun: ssh myserver 'docker exec -e APPLY=1 api python -'\n"""\nprint(1)\nEOF`,
  `ssh myserver 'docker exec -e APPLY=1 -w /app api-check python x.py'`,
  `ssh myserver 'docker exec -e APPLY=1 api-mcp-check python x.py; docker exec -i api-shadow python - --apply' < /w/x.py`,
  `ssh myserver 'docker compose exec -T app python -m tools.e2e_cleanup --ts 1.2 --apply 2>&1 | tail -5'`,
  `ssh myserver 'docker exec api python manage.py check --no-apply'`,
  `docker exec -e APPLY=1 api python x.py`,
  `APPLY=1 python3 x.py; ssh myserver 'docker logs api'`
])('passes %s', (command) => {
  expect(keepsCard(command)).toBe(false)
})

it('a probe name passes only from the owner’s list', () => {
  setRemoteNoApprove({ hosts: ['myserver'], rmPaths: [] })
  expect(keepsCard(`ssh myserver 'docker exec -e APPLY=1 api-check python x.py'`)).toBe(true)
})

it('the owner presses it: neither auto-approve nor «Always for this» does', () => {
  for (const command of HELD) {
    const action = classifyOutgoingToolCall('Bash', { command })
    expect(action).toMatchObject({ hold: 'prod' })
    expect(action && isStandingRuleEligible({ ...action, target: 'api' })).toBe(false)
  }
})
