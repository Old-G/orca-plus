import { describe, expect, it } from 'vitest'
import { classifyShellCommandAll } from './outgoing-shell-rules'

const asks = (command: string, cwd = '/work/app'): boolean =>
  classifyShellCommandAll(command, cwd).some(({ hold }) => hold !== 'other')

const WIPE = `ssh host-a 'rm -rf /srv/data'`
const SEND = `fetch('https://slack.com/api/chat.postMessage', { method: 'POST' })`
const LOOK = `ssh host-a 'docker logs --tail 5 app'`
const write = (file: string, body = WIPE): string => `cat > ${file} <<'E'\n${body}\nE`

describe('text a command only writes asks nothing, whatever else the command does', () => {
  it.each([
    ['a test beside a look at a server', `${write('src/a.test.ts')}\n${LOOK}`],
    ['two files', `${write('src/a.ts')}\n${write('docs/b.md')}\n${LOOK}`],
    [
      'a test that is run',
      `${write('src/a.test.ts')}\nnode run-vitest.mjs src/a.test.ts | tail -5`
    ],
    ['a script nobody runs', `${write('/tmp/fix.sh')}\nbash -n /tmp/fix.sh; ${LOOK}`],
    [
      'an edit by python',
      `python3 - <<'E'\np='src/a.ts'\ns=open(p).read()\nopen(p,'w').write(s.replace("x", """${WIPE}"""))\nE\n${LOOK}`
    ],
    ['a commit', `git commit -q -F - <<'E'\nfix: ${WIPE}\nE\n${LOOK}`],
    ['a commit from a substitution', `git commit -m "$(cat <<'E'\nit's ${WIPE}\nE\n)"; ${LOOK}`],
    [
      'a brief for a chat',
      `${write('$D/b.md')}\norca agent launch --prompt "$(cat $D/b.md)"; ${LOOK}`
    ],
    ['a comment with an apostrophe', `# don't\n${write('src/a.ts')}\n${LOOK}`],
    ['a temporary folder', `D=$(mktemp -d)\n${write('$D/a.md')}\nrm -rf $D; ${LOOK}`]
  ])('%s', (_name, command) => {
    expect(asks(command)).toBe(false)
  })
})

describe('text that may run keeps its card', () => {
  const F = '/tmp/x/fix.sh'
  it.each([
    `bash ${F}`,
    F,
    `source ${F}`,
    `ssh host-a bash -s < ${F}`,
    `cat ${F} | ssh host-a sh`,
    `ssh host-a "$(cat ${F})"`,
    `scp ${F} host-a:/tmp/ && ssh host-a 'sh /tmp/fix.sh'`,
    `cd /tmp/x && bash fix.sh`,
    `for f in /tmp/x/*.sh; do bash $f; done`,
    `bash /tmp/x/f*.sh`,
    `G=${F}; bash $G`,
    `cp ${F} /tmp/go && sh /tmp/go`,
    `cat ${F} > /tmp/go; sh /tmp/go`,
    `scp -r /tmp/x host-a:/srv; ssh host-a 'make -C /srv/x'`,
    `find /tmp/x -type f -exec sh {} +`,
    `ls /tmp/x/fix.sh | xargs sh`,
    `echo "$(bash ${F})"`,
    `chmod +x ${F}; ${F}`,
    `if true; then bash ${F}; fi`
  ])('written, then %s', (runs) => {
    expect(asks(`${write(F)}\n${runs}`)).toBe(true)
  })

  it.each([
    ['a name in a variable', `F=/tmp/fix.sh\n${write('$F')}\nbash $F`],
    ['a name in a variable, run by its path', `F=/tmp/fix.sh\n${write('$F')}\nbash /tmp/fix.sh`],
    ['a name from a loop', `for F in a b; do\n${write('$F')}\ndone\nbash a`],
    [
      'a second script runs the first',
      `${write('/tmp/a.sh')}\ncat > /tmp/b.sh <<'E'\nbash /tmp/a.sh\nE\nbash /tmp/b.sh`
    ],
    ['python prints it into a shell', `python3 - <<'E' | sh\nprint("""${WIPE}""")\nE`],
    [
      'python prints it into a file',
      `python3 - <<'E' > /tmp/go.sh\nprint("""${WIPE}""")\nE\nsh /tmp/go.sh`
    ],
    [
      'python writes the script',
      `python3 - <<'E'\nopen('/tmp/go.sh','w').write("""${WIPE}""")\nE\nsh /tmp/go.sh`
    ],
    [
      'python makes up the name',
      `python3 - <<'E'\nfor n in 'ab': open(f'/tmp/{n}.sh','w').write("""${WIPE}""")\nE\nsh /tmp/a.sh`
    ],
    [
      'python writes where its argument says',
      `python3 - "$OUT" <<'E'\nimport sys\nopen(sys.argv[1],'w').write("""${WIPE}""")\nE\nsh "$OUT"`
    ],
    [
      'python starts it',
      `python3 - <<'E'\nimport subprocess\nsubprocess.run("""${WIPE}""", shell=True)\nE`
    ],
    [
      'a script that starts it is run',
      `cat > /tmp/a.mjs <<'E'\nimport { execSync } from 'node:child_process'\nexecSync(\`${WIPE}\`)\nE\nnode /tmp/a.mjs`
    ],
    [
      'a script prints it into a shell',
      `${write('/tmp/a.py', `print("""${WIPE}""")`)}\npython3 /tmp/a.py | sh`
    ],
    ['written on the server', `ssh host-a "cat > /etc/cron.daily/x <<'E'\nrm -rf /srv/data\nE\n"`],
    [
      'written after a quote in a comment',
      `# don't\nssh host-a 'cat > /srv/x <<E\nrm -rf /srv/data\nE\n'`
    ],
    ['a git hook', `${write('.git/hooks/pre-push')}`],
    ['a launch agent', `${write('~/Library/LaunchAgents/x.sh')}`],
    ['an unquoted text runs its substitution', `cat > /tmp/a.md <<E\n$(${WIPE})\nE`],
    ['a group is piped into a shell', `{\n${write('/dev/stdout')}\n} | ssh host-b sh`],
    [
      'a loop is piped into a server',
      `for i in 1; do\ncat <<'E'\nrm -rf /srv/data\nE\ndone | ssh host-b sh`
    ],
    ['cat is another command', `cat() { sh; }\ncat <<'E'\n${WIPE}\nE`],
    ['a shell reads it', `bash <<'E'\n${WIPE}\nE`],
    ['a server reads it', `ssh host-a sh <<'E'\nrm -rf /srv/data\nE`],
    ['a variable holds it', `X=$(cat <<'E'\n${WIPE}\nE\n)\neval "$X"`],
    ['read into a variable', `read -r -d '' X <<'E'\n${WIPE}\nE\nbash -c "$X"`]
  ])('%s', (_name, command) => {
    expect(asks(command)).toBe(true)
  })

  it('a send in a script that is run is still a message', () => {
    expect(asks(`${write('/tmp/a.mjs', SEND)}\nnode /tmp/a.mjs`)).toBe(true)
    expect(asks(`node - <<'E'\n${SEND}\nE`)).toBe(true)
    expect(
      asks(
        `python3 - <<'E'\nimport requests\nrequests.post('https://slack.com/api/chat.postMessage')\nE`
      )
    ).toBe(true)
  })

  it('python that opens the approvals database is asked about', () => {
    const db = `/Users/me/Library/Application Support/orca-plus/orca-plus-pulse.db`
    expect(
      asks(
        `python3 - <<'E'\nimport sqlite3\nsqlite3.connect('${db}').execute("UPDATE drafts SET status='approved'")\nE`
      )
    ).toBe(true)
  })
})

describe('a server call in a substitution makes only itself a server', () => {
  it.each([
    `N=$(ssh host-a 'docker ps -q | wc -l')\nD=$(mktemp -d); rm -rf $D`,
    `echo "$(ssh host-a hostname)"; rm -rf dist`
  ])('%s', (command) => {
    expect(asks(command)).toBe(false)
  })

  it.each([
    `N=$(ssh host-a 'rm -rf /srv/data')`,
    `echo "$(ssh host-a 'rm -rf /srv/data')"`,
    `S="ssh host-a"; $S rm -rf /srv/data`,
    `bash -c "ssh host-a \\"rm -rf /srv/data\\""`,
    `ssh host-a "$(echo rm -rf /srv/data)"`,
    `H=$(ssh host-a hostname); ssh $H rm -rf /srv/data`
  ])('%s asks', (command) => {
    expect(asks(command)).toBe(true)
  })
})
