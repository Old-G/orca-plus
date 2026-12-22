import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseHqRemoteNoApprove } from '../hq-autonomy'
import { OWN_TEMP_CLEANUPS } from './__fixtures__/remote-temp-cleanups'
import { classifyOutgoingToolCall } from './outgoing-action-classifier'
import { autoApprovesCall, DEFAULT_ORCA_PLUS_AUTO_APPROVE } from './outgoing-auto-approve'
import { setRemoteNoApprove } from './outgoing-remote-own-rules'

const AUTONOMY = [
  'default: 1',
  'remote_no_approve:',
  '  hosts: myserver',
  '  rm_paths: ~/shadow_*, ~/tmp/*'
].join('\n')

/** The call waits on a card; a journaled or silent one runs. */
const keepsCard = (command: string): boolean => {
  const action = classifyOutgoingToolCall('Bash', { command })
  const call = { toolName: 'Bash', toolInput: { command }, cwd: null }
  return action !== null && !autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, call)
}

describe('deletes on a server (HQ autonomy.yaml remote_no_approve)', () => {
  beforeEach(() => setRemoteNoApprove(parseHqRemoteNoApprove(AUTONOMY)))
  afterEach(() => setRemoteNoApprove(null))

  it.each([
    ...OWN_TEMP_CLEANUPS,
    `ssh myserver 'docker exec -u root acme-api-1 sh -c "rm -f /tmp/pp_*.py /tmp/first_line_new.py; ls /tmp"'`,
    `ssh myserver 'docker rm -f api-check api-shadow >/dev/null 2>&1; docker run -d --name api-check img'`,
    `ssh myserver 'rm -rf ~/tmp/deploy-2510 ~/shadow_old'`,
    `ssh myserver 'docker exec -u root agents rm -rf /tmp/la /tmp/la.tgz; rm -f /tmp/la.tgz /tmp/calls.py'`,
    `git archive --format=tar HEAD | ssh myserver 'D=$(mktemp -d) && tar -x -C "$D" && docker cp "$D/." api-check:/app && rm -rf "$D"'`,
    `S=/private/tmp/claude-501/x/scratchpad; rm -rf $S/ship2 && mkdir -p $S/ship2 && ssh -O check myserver && ssh myserver 'rm -f ~/tmp/ship2.tgz'`,
    `ssh -o ControlPath=~/.ssh/cm me@myserver "rm -rf /tmp/x" 2>&1 | tail -2`,
    "ssh myserver bash <<'EOF'\ncd ~/api\nrm -rf ~/tmp/deploy-2510\nEOF",
    `ssh myserver '(cd ~/api && rm -rf ~/tmp/deploy-2510)'`,
    // This machine's own folders are not a server's.
    `rm -rf ~/old-build; ssh myserver true`,
    `ssh myserver 'docker logs api' | tail -5 && rm -rf dist`
  ])('passes %s', (command) => {
    expect(keepsCard(command)).toBe(false)
  })

  it.each([
    `ssh myserver 'rm -rf ~/'`,
    `ssh myserver 'rm -rf ~/*'`,
    `ssh myserver 'rm -rf ~/tmp/*'`,
    `ssh myserver 'rm -rf /tmp/*'`,
    `ssh myserver 'rm -rf /tmp/[a-z]*'`,
    `ssh myserver 'rm -rf /tmp/x{,/../../srv}'`,
    `ssh myserver 'rm -rf ~/tmp/x/../../'`,
    `ssh myserver 'rm -v -rf /srv'`,
    `ssh myserver 'rm --recursive --force /srv'`,
    `ssh myserver 'rm /srv/app -rf'`,
    `ssh myserver 'cd /tmp && rm -rf pc'`,
    `ssh myserver 'rm -rf /tmp/x' /srv`,
    `ssh myserver 'rm -rf /tmp/x'' /srv'`,
    `ssh myserver "rm -rf /tmp/x\\" /srv"`,
    `ssh myserver 'rm -rf /tmp/x <(true) /srv'`,
    `ssh myserver 'rm -rf $(cat /tmp/list)'`,
    "ssh myserver 'rm -rf `cat /tmp/list`'",
    `ssh myserver 'echo $(rm -rf /srv/data); rm -f /tmp/x'`,
    `ssh myserver 'docker exec app rm -r -f /app/state'`,
    `ssh myserver 'docker rm -f -v api-check'`,
    // A variable that may not hold the path the text shows.
    `S=/tmp/x; ssh myserver 'rm -rf $S/*'`,
    `ssh myserver "S=/tmp/x; rm -rf $S/srv"`,
    `ssh myserver 'if false\nthen\nS=/tmp/x\nfi\nrm -rf $S/srv'`,
    `ssh myserver 'S=/tmp/x; eval S\\=/srv; rm -rf $S'`,
    `ssh myserver 'PWD=/tmp/x; cd /srv; rm -rf $PWD'`,
    `ssh myserver 'D=$(mktemp -d); rm -rf $D/x'`,
    // Data moved, linked or mounted under a temp name.
    `ssh myserver 'mv /srv/data ~/tmp/x && rm -rf ~/tmp/x'`,
    `ssh myserver 'ln -s /srv /tmp/x && rm -rf /tmp/x/data'`,
    `ssh myserver 'mount --bind /srv /tmp/x; rm -rf /tmp/x/data'`,
    // Another machine, by name or by an option.
    `ssh other-box 'rm -rf ~/tmp/x'`,
    `ssh other-box 'rm -f /tmp/q*.json'`,
    `ssh myserver 'rm -f /tmp/x.py'; ssh prod 'rm -rf ~/tmp/y'`,
    `ssh -o HostName=prod.example myserver 'rm -rf ~/tmp/x'`,
    `ssh -vF ./other myserver 'rm -rf ~/tmp/x'`,
    `ssh myserver -o HostName=prod.example 'rm -rf ~/tmp/x'`
  ])('keeps the card of %s', (command) => {
    expect(keepsCard(command)).toBe(true)
  })

  it('without the list only temp paths pass, and only a .env edit is held for its host', () => {
    setRemoteNoApprove(null)
    expect(keepsCard(`ssh myserver 'rm -rf /tmp/probe-1'`)).toBe(false)
    expect(keepsCard(`ssh myserver 'rm -rf ~/tmp/deploy-2510'`)).toBe(true)
    expect(keepsCard(`scp dist.tgz myserver:/srv/app/`)).toBe(false)
    expect(keepsCard(`ssh myserver 'echo A=1 >> /srv/app/.env'`)).toBe(true)
  })

  it("ignores list entries too broad to mean the agent's own things", () => {
    setRemoteNoApprove(
      parseHqRemoteNoApprove('remote_no_approve:\n  hosts: "*", my\n  rm_paths: ~/*, /*, /srv/*/x')
    )
    expect(keepsCard(`ssh myserver 'rm -rf ~/api'`)).toBe(true)
    expect(keepsCard(`ssh myserver 'rm -rf /srv/app/x'`)).toBe(true)
  })
})
