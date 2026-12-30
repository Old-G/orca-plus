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
  '/w/maintain.sh': 'cd /srv/api\ndocker exec -e APPLY=1 api python fix.py',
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

// Why: options longer than the scan for the verb looks through.
const LONG = Array.from({ length: 40 }, (_, i) => `--label note${i}=value${i}`).join(' ')

const LONG_OPTION = `--config ${'/very/long/path'.repeat(30)}`

const HELD = [
  // Where the call ends is not sure: quotes escaped for the local shell, or joined to other quotes.
  `ssh myserver "docker compose --project-directory \\"/srv/a&b\\" exec app python x.py --apply"`,
  `ssh myserver "docker exec -e NOTE=\\"a;b\\" -e APPLY=1 api python x.py"`,
  `ssh myserver 'docker compose --project-directory '\\''/srv/a&b'\\'' exec app python x.py --apply'`,
  `ssh myserver 'docker compose --project-directory '"'"'/srv/a&b'"'"' exec app python x.py --apply'`,
  `ssh myserver 'docker compose -p '"$P"' exec app python x.py --apply'`,
  `ssh myserver "docker compose --label \\"{\\\\\\"a\\\\\\":\\\\\\"x&y\\\\\\"}\\" exec app python x.py --apply"`,
  `ssh myserver 'docker compose -p create exec app python x.py --apply'`,
  `ssh myserver "docker exec api" python x.py --apply`,
  `ssh myserver 'docker compose -p '$(id -u)' exec app python x.py --apply'`,
  `ssh myserver 'docker compose -p '"$(cat "p q")"' exec app python x.py --apply'`,
  `ssh myserver 'docker exec -e NOTE='"$P"' -e APPLY=1 api python x.py'`,
  `ssh myserver 'docker compose ${LONG} --project-directory "/srv/a&b" run app python x.py --apply'`,
  `ssh myserver 'docker compose --project-directory "/srv/a&b" exec app python x.py --apply'`,
  `ssh myserver 'docker --label "a;b|c" exec -e APPLY=1 api python x.py'`,
  `ssh myserver 'docker compose \\\n  -f prod.yml \\\n  exec app python x.py --apply'`,
  `ssh myserver 'docker ${LONG} exec -e APPLY=1 api python /tmp/x.py'`,
  `ssh myserver 'docker compose ${LONG} run app python x.py --apply'`,
  `ssh myserver 'docker ${LONG} exec -i api python -' < /w/send.py`,
  `podman ${LONG} --connection prod exec -e APPLY=1 api python /tmp/x.py`,
  `ssh myserver 'docker ${LONG} ps; docker exec -e APPLY=1 api python x.py'`,
  `ssh myserver 'docker ${LONG} exec -e APPLY=1 api-check python x.py; docker ${LONG} exec -e APPLY=1 api python x.py'`,
  // More options before the verb than the scan reads.
  `ssh myserver 'docker ${LONG_OPTION} exec -e APPLY=1 api python x.py'`,
  `ssh myserver 'docker ${LONG_OPTION} run --rm -e APPLY=1 api-image python x.py'`,
  `docker ${LONG_OPTION} --context prod exec -e APPLY=1 api python x.py`,
  `ssh myserver 'docker compose \\\n  -f a.yml \\\n  exec -T -e APPLY=1 app python x.py'`,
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
  `ssh myserver 'docker exec -eAPPLY=1 api python /tmp/x.py'`,
  `ssh myserver "docker exec -ie'DRY=0' api python /tmp/x.py"`,
  `ssh myserver 'APPLY=1; export APPLY; docker exec -eAPPLY api python /tmp/x.py'`,
  `podman --connection prod exec -e APPLY=1 api python /tmp/x.py`,
  `podman --url ssh://me@myserver/run/podman.sock exec -e APPLY=1 api python /tmp/x.py`,
  `CONTAINER_HOST=ssh://me@myserver podman exec -e APPLY=1 api python /tmp/x.py`,
  `docker --config /w/cfg --context prod exec -e APPLY=1 api python /tmp/x.py`,
  `ssh myserver 'docker run --rm -e APPLY=1 api-image python /app/x.py --name api-check'`,
  `ssh myserver 'docker exec -unode api python x-check --apply'`,
  `ssh myserver 'docker run --rm --name api-check --name api -e APPLY=1 api-image python x.py'`,
  `ssh myserver 'docker compose exec -T api-check python x.py --apply'`,
  `docker --config "/w/my cfg" --context prod exec -e APPLY=1 api python /tmp/x.py`,
  // A verb inside an option's value starts nothing.
  ...[
    `--config "/w/my run x"`,
    `--config '/w/my exec x'`,
    `--config /w/my\\ run\\ x`,
    `--config exec`,
    `--config=" run "`,
    `--config "a\\" exec b"`
  ].map((option) => `podman ${option} --connection prod exec -e APPLY=1 api python x.py`),
  `bash -c 'docker --config "/w/my run x" --context prod exec -e APPLY=1 api python x.py'`,
  `bash -c "docker --config \\"/w/my run x\\" --context prod exec -e APPLY=1 api python x.py"`,
  `bash -c 'docker --config '\\''/w/my run x'\\'' --context prod exec -e APPLY=1 api python x.py'`,
  `ssh myserver 'docker -D run evil sh exec api-check python x.py --apply'`,
  `docker -Hssh://me@myserver exec -e APPLY=1 api python /tmp/x.py`,
  `ssh myserver 'docker exec api /app/fix.py --apply'`,
  `ssh myserver 'docker exec -i api python -' <<'EOF'\nrun("see #12", dry=False)\nEOF`,
  ...[
    'env --chdir /w',
    'sudo --user app',
    'timeout 60',
    'timeout -k 5 60s',
    'env A=1',
    'sudo -u app env',
    'nohup',
    'if ! ',
    'X=1'
  ].map(
    (wrapper) =>
      `ssh myserver bash <<'EOF'\ncd ~/api\n${wrapper} docker exec -e APPLY=1 api python /tmp/x.py\nEOF`
  ),
  `ssh myserver 'python3 --version; bash -s' <<'EOF'\ndocker exec -e APPLY=1 api python x.py\nEOF`,
  `ssh myserver < /w/maintain.sh; ssh myserver 'docker exec api python check.py'`,
  `ssh myserver 'NOTE="ticket #123"; docker exec -e APPLY=1 api python x.py'`,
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
  `ssh myserver 'docker create -e APPLY=1 api python x.py'`,
  `docker ${LONG_OPTION} exec -e APPLY=1 api python x.py`,
  `ssh myserver 'docker ${LONG_OPTION} logs api'; APPLY=1 python x.py`,
  `podman exec -e APPLY=1 api python x.py`,
  `ssh myserver 'docker exec -unode api-check python x.py --apply'`,
  `docker --config /w/cfg run -c 512 -e APPLY=1 api python x.py`,
  `docker --config "/w/my run x" exec -e APPLY=1 api python x.py`,
  `docker -D run --rm -e APPLY=1 api python x.py -c 1`,
  `ssh myserver 'docker exec -i api python -' <<'EOF'\n# e.g. timeout 60 docker exec -e APPLY=1 api python x.py\nprint(1)\nEOF`,
  `ssh myserver 'docker --label "a;b" exec -e APPLY=1 api-check python x.py'`,
  `ssh myserver 'docker ps; python3 report.py --apply'`,
  `ssh myserver "docker logs \\"api\\"; python3 report.py --apply"`,
  `ssh myserver "docker exec -e NOTE=\\"a;b\\" -e APPLY=1 api-check python x.py"`,
  `ssh myserver 'docker exec api python x.py'; python3 report.py --apply`,
  `ssh myserver 'docker exec api python x.py' 2>&1 | tail; python3 report.py --apply`,
  `ssh myserver 'docker exec api python x.py'>out.txt; python3 report.py --apply`,
  `bash -c "ssh myserver 'docker exec api python x.py'" && python3 report.py --apply`,
  `APPLY=1 python3 x.py; ssh myserver 'docker logs api'`,
  `ssh myserver 'docker ${LONG} exec -e APPLY=1 api-check python x.py'`,
  `ssh myserver 'docker ${LONG} exec -e DRY=1 api python x.py'`,
  `docker ${LONG} exec -e APPLY=1 api python x.py`,
  `ssh myserver 'docker ${LONG} logs api | python3 report.py --apply'`,
  `ssh myserver 'docker ${LONG} logs python.py --apply'`,
  `ssh myserver 'docker ${LONG} logs python.py --apply'; exec x`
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
