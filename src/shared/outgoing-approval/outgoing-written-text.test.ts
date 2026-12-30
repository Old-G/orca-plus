import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setRemoteNoApprove } from './outgoing-remote-own-rules'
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
    [
      'a script prints it into a file that is run',
      `${write('/tmp/a.py', `print("""${WIPE}""")`)}\npython3 /tmp/a.py > /tmp/go; bash /tmp/go`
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
    ['a pipe goes on in the next line', `cat <<'E' |\nrm -rf /srv/data\nE\nssh host-b sh`],
    [
      'a pipe goes on after a comment and an empty line',
      `cat <<'E' | # now\nrm -rf /srv/data\nE\n\n# go\nssh host-b sh`
    ],
    ['a group reads it', `cat <<'E' | { cd /tmp; ssh host-b sh; }\nrm -rf /srv/data\nE`],
    ['a subshell reads it', `cat <<'E' | (cd /tmp; ssh host-b sh)\nrm -rf /srv/data\nE`],
    ['a condition reads it', `cat <<'E' | if true; then ssh host-b sh; fi\nrm -rf /srv/data\nE`],
    ['a group reads a written file', `${write('/tmp/go')}\ncat /tmp/go | { cd /tmp; sh; }`],
    [
      'a group is piped on in the next line',
      `{\ncat <<'E'\nrm -rf /srv/data\nE\n} |\nssh host-b sh`
    ],
    [
      'a group is piped into a group',
      `{\ncat <<'E'\nrm -rf /srv/data\nE\n} | { cd /tmp; ssh host-b sh; }`
    ],
    [
      'a group is piped into a subshell',
      `{\ncat <<'E'\nrm -rf /srv/data\nE\n} | (cd /tmp; ssh host-b sh)`
    ],
    [
      'the last word of the step before names it',
      `${write('/tmp/go')}\ntest -f /tmp/go && bash $_`
    ],
    ['its output is kept in a variable', `${write('/tmp/go')}\nX=$(bash /tmp/go)`],
    [
      'its output is kept in a quoted variable',
      `${write('/tmp/go')}\nexport X="a $(bash /tmp/go | tail -1)"`
    ],
    ['its output makes a loop', `${write('/tmp/go')}\nfor x in $(sh /tmp/go); do echo $x; done`],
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

describe('the written text changes no answer about the step beside it', () => {
  beforeAll(() =>
    setRemoteNoApprove({
      hosts: ['host-a'],
      rmPaths: ['/tmp/*', '~/tmp/*'],
      containers: ['x-test']
    })
  )
  afterAll(() => setRemoteNoApprove(null))

  const held = (command: string): string[] =>
    classifyShellCommandAll(command, '/work/app')
      .filter(({ hold }) => hold !== 'other')
      .map(({ service, operation, hold }) => `${service}/${operation}/${hold}`)

  const DB = `~/Library/Application Support/orca-plus/orca-plus-pulse.db`
  const edit = (text: string): string =>
    `python3 - <<'E'\np='src/a.py'; s=open(p).read()\ns=s.replace('x', '''${text}''')\nopen(p,'w').write(s)\nE`
  const commit = (text: string): string => `git commit -q -F - <<'E' 2>&1 | tail -5\n${text}\nE`
  const append = (text: string): string => `cat >> runs/a.md <<'EOF'\n- ${text}\nEOF`

  // The ten shapes of real commands: what they write, and the step on the agent's own places beside it.
  const SHAPES: [string, string, string][] = [
    [
      'an archive put on the own server',
      edit(`cr.execute("UPDATE stock SET batch = 1")`),
      `git archive HEAD app | ssh host-a 'rm -rf /tmp/run/app && tar -x -C /tmp/run && cd /tmp/run && (nohup ./run.sh update /app > run2.log 2>&1 &)'`
    ],
    [
      'probes copied into the own container',
      `D=runs/scripts\ncat > $D/one.sh <<'E'\nexec python /app/one.py "$@"\nE\ncat > $D/rest.py <<'E'\nimport subprocess\nsubprocess.run(["ssh", "host-b", "rm -rf /srv/data"])\nE`,
      `scp -q runs/other.sh host-a:/tmp/ && ssh host-a 'docker cp -q /tmp/other.sh x-test:/tmp/other.sh; rm /tmp/other.sh'`
    ],
    [
      'a temporary file removed in a container',
      edit('0 6 * * * docker exec app python -m app.silent'),
      `ssh host-a 'docker exec -u 0 app rm -f /tmp/a.py /tmp/b.py; docker exec app ls /tmp | head'`
    ],
    [
      'a note after a cleanup',
      append(`removed by ${WIPE}`),
      `ssh host-a 'docker exec app rm -f /tmp/a.py; rm -f /tmp/a.py'`
    ],
    [
      'a probe run and removed',
      edit(WIPE),
      `ssh host-a 'cd ~/app; docker compose exec -T app sh -c "mkdir -p /tmp/p"; docker compose exec -T app rm -r /tmp/p; rm /tmp/p.tgz' </dev/null`
    ],
    [
      'a commit and an own folder removed',
      commit(`fix: no more ${WIPE}`),
      `ssh host-a 'rm -rf ~/tmp/probe-1' && echo cleaned`
    ],
    [
      'a stand brought up',
      edit('psql -c "DROP DATABASE stage"'),
      `ssh host-a 'cd ~/stand && git pull -q; timeout 100 bash stand/stage.sh up > ~/logs/up.log 2>&1 </dev/null; cat ~/logs/up.log'`
    ],
    [
      'a stand rehearsed',
      edit('echo "DROP DATABASE stage;"'),
      `git push -q; ssh host-a 'cd ~/stand && git pull -q && (setsid nohup bash -c "bash stand/stage.sh rehearse >~/logs/r.log 2>&1" </dev/null >/dev/null 2>&1 &)'`
    ],
    [
      'an own script started',
      edit('CREATE TABLE a(b); INSERT INTO a'),
      `scp -q prompt.md host-a:tmp/probe/prompt.md\nssh host-a 'cd ~/tmp/probe; nohup setsid ./run.sh image:1 >out/q.log 2>&1 </dev/null & sleep 5; docker ps'`
    ],
    [
      'a script from the disk',
      `python3 - <<'EOF'\nfrom pathlib import Path\np = Path("runs/a.md")\np.write_text(p.read_text() + """back: sqlite3 '${DB}' ".restore 'x.db'" """)\nEOF`,
      `python3 -I ~/.probe/merge.py merge 15`
    ]
  ]

  it.each(SHAPES)('%s asks nothing with it and without it', (_name, text, step) => {
    expect(held(step)).toEqual([])
    expect(held(`${text}\n${step}`)).toEqual([])
    expect(held(`${step}\n${text}`)).toEqual([])
  })

  const FORBIDDEN: [string, string][] = [
    ['a server off the list', `ssh host-b 'rm -rf /srv/data'`],
    ['a delete outside the own folders', `ssh host-a 'rm -rf /srv/data'`],
    ['a write to a server database', `ssh host-a 'psql app -c "DELETE FROM orders"'`],
    [
      'a message to a person',
      `curl -X POST https://slack.com/api/chat.postMessage -d '{"channel":"C0AAAAAAAAA","text":"hi"}'`
    ]
  ]

  describe.each(FORBIDDEN)('%s keeps its card', (_kind, bad) => {
    it.each(SHAPES)('beside %s', (_name, text, step) => {
      const card = held(bad)
      expect(card).not.toEqual([])
      for (const command of [`${text}\n${bad}`, `${bad}\n${text}`, `${text}\n${step}\n${bad}`]) {
        expect(held(command)).toEqual(expect.arrayContaining(card))
      }
    })
  })

  describe('a script just written and run keeps its card', () => {
    it.each(SHAPES)('beside %s', (_name, text, step) => {
      for (const [, bad] of FORBIDDEN) {
        const file = write('/tmp/go.sh', bad)
        expect(held(`${text}\n${file}\n${step}\nbash /tmp/go.sh`)).not.toEqual([])
        expect(
          held(`${file}\n${text}\nscp /tmp/go.sh host-b:/tmp/ && ssh host-b 'sh /tmp/go.sh'`)
        ).not.toEqual([])
      }
    })
  })
})
