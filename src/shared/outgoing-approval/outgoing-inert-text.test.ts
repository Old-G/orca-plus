import { describe, expect, it } from 'vitest'
import { classifyShellCommandAll } from './outgoing-shell-rules'

const asksAsMessage = (command: string, cwd: string | null = '/work/app'): boolean =>
  classifyShellCommandAll(command, cwd).some(({ hold }) => hold === 'message')

const EDIT = `import re
s = open('src/chat.ts').read()
s = s.replace('await save(text)', 'await sendMessage(text)')
open('src/chat.ts', 'w').write(s)`
const write = (body: string, file = '/tmp/edit.py'): string => `cat > ${file} <<'E'\n${body}\nE`
const writeAndRun = (body: string, file = '/tmp/edit.py'): string =>
  `${write(body, file)}\npython3 ${file}`
const run = (body: string): string => `python3 - <<'E'\n${body}\nE`

describe('a script that only edits files is no message', () => {
  it.each([
    ['written and run', writeAndRun(EDIT)],
    [
      'written and run on a condition',
      `cat > /tmp/a.py <<'E' && python3 /tmp/a.py | head\n${EDIT}\nE`
    ],
    ['written after a semicolon', `ls /none && ls; ${writeAndRun(EDIT)}`],
    ['only written', write(EDIT)],
    [
      'after a git grep for the calls',
      `cd /work/app; git grep -n -A6 "sendMessage(\\|smtplib" origin/main -- src | head\n${writeAndRun(EDIT)}`
    ],
    ['given to python', `cd /work/app; python3 - <<'E'\n${EDIT}\nE\ngit diff src | head -20`],
    [
      'a network import inside a text it writes',
      run(`import re\nnew = '''\nimport requests\nclient.chat_postMessage(x)\n'''\nprint(new)`)
    ],
    [
      'a pattern that names the calls, over a database',
      run(
        `import sqlite3,json,os,re\ndb = sqlite3.connect('file:' + os.path.expanduser('~/a.db') + '?mode=ro', uri=True)\nnet = re.compile(r'smtplib|sendmail|api\\.x')\nprint(len(db.execute('select 1').fetchall()), f"{len('a')} rows")`
      )
    ],
    [
      'next to sources, a diff and a type check',
      `cat > src/a.ts <<'E'\nexport const a = 1\nE\npython3 -I - <<'E' && git diff src | head -40; ./node_modules/.bin/tsc --noEmit | head -20\n${EDIT}\nE`
    ]
  ])('%s', (_name, command) => {
    expect(asksAsMessage(command)).toBe(false)
  })
})

describe('a file the command may not have written keeps the card', () => {
  const FILE = '/tmp/edit.py'
  it.each([
    ['a write after &&', `ls /none && ${writeAndRun(EDIT)}`],
    ['a write after && and a line break', `ls /none &&\n${writeAndRun(EDIT)}`],
    ['a write after ||', `ls / || ${writeAndRun(EDIT)}`],
    ['a write in a pipe', `ls | ${writeAndRun(EDIT)}`],
    ['a write piped into the run', `cat > ${FILE} <<'E' | python3 ${FILE}\n${EDIT}\nE`],
    ['a run after a failed write only', `cat > ${FILE} <<'E' || python3 ${FILE}\n${EDIT}\nE`],
    ['a step in between', `${write(EDIT)}\nls\npython3 ${FILE}`],
    ['a variable in the path', writeAndRun(EDIT, '$DIR/edit.py')],
    ['a variable in double quotes', writeAndRun(EDIT, '"$DIR/edit.py"')],
    ['a variable, then its name in quotes', `${write(EDIT, '$DIR/a.py')}\npython3 '$DIR/a.py'`],
    ['a path in quotes', writeAndRun(EDIT, "'/tmp/edit.py'")],
    ['a home folder', writeAndRun(EDIT, '~/edit.py')],
    ['a pattern', writeAndRun(EDIT, '/tmp/edi?.py')],
    ['a relative path', writeAndRun(EDIT, 'edit.py')],
    [
      'a relative path in another folder',
      `${write(EDIT, 'a.py')}\ncd /srv\n${write('print(1)', 'b.py')}\npython3 b.py`
    ],
    [
      'a file that is not named as python',
      `${write(EDIT)}\n${write('print(1)', '/tmp/edit')}\npython3 /tmp/edit`
    ],
    ['a heredoc python does not read', `cat other.py | python3 - 3<<'E'\n${EDIT}\nE`],
    ['another spelling of the path', `${write(EDIT)}\npython3 /tmp/./edit.py`]
  ])('%s', (_name, command) => {
    expect(asksAsMessage(command)).toBe(true)
  })
})

describe('what could send keeps its card', () => {
  it.each([
    ['a sourced file', `${write(EDIT)}\nsource /tmp/edit.py`],
    ['a dotted file', `${write(EDIT)}\n. /tmp/edit.py`],
    ['bash -c', `${write(EDIT)}\nbash -c "$(cat /tmp/edit.py)"`],
    ['sh on the file', `${write(EDIT)}\nsh /tmp/edit.py`],
    ['python3 -c', `${write(EDIT)}\npython3 -c "print(open('/tmp/edit.py').read())"`],
    ['python3 -m', `${write(EDIT)}\npython3 -m edit`],
    ['a test runner', `${write(EDIT)}\nnpx vitest run`],
    ['node on a folder', `${write(EDIT)}\nnode --test tests`],
    ['pytest after an edit', `${run(EDIT)}\npytest -q`],
    ['chmod and run', `${write(EDIT)}\nchmod +x /tmp/edit.py && /tmp/edit.py`],
    ['an existing script', `${write(EDIT)}\npython3 scripts/other.py`],
    ['a body piped into a shell', `cat <<'E' | sh\n${EDIT}\nE`],
    ['a body piped into python', `cat <<'E' | python3 -\n${EDIT}\nE`],
    ['a body given to no command', `<<'E'\n${EDIT}\nE`],
    ['an unquoted delimiter', `cat > /tmp/edit.py <<E\n${EDIT}\nE`],
    ['a substitution in the shell', `${write(EDIT)}\necho "$(date)"`],
    ['backquotes in the shell', `${write(EDIT)}\necho \`date\``],
    ['an unclosed heredoc', `cat > /tmp/edit.py <<'E'\n${EDIT}`],
    ['two heredocs on a line', `cat > /tmp/edit.py <<'E' <<'F'\n${EDIT}\nE\nF`],
    ['a heredoc opened in a quote', `echo "<<'E'"\n${EDIT}\nE`],
    ['crontab', `${write(EDIT)}\ncrontab /tmp/edit.py`],
    ['launchctl', `${write(EDIT)}\nlaunchctl load /tmp/edit.py`],
    ['at', `${write(EDIT)}\nat -f /tmp/edit.py now`],
    ['orca', `${write(EDIT)}\norca chat list`],
    ['a background step', `${write(EDIT)} &\nls`],
    ['a name outside the bodies', `${write(EDIT)}\necho "sendMessage(x)" > /tmp/a.ts`],
    ['a name in a body that is not python', write('await bot.sendMessage(chat, text)', 'send.mjs')],
    ['a shell script', write('sendmail ann@example.test < note', 'send.sh')]
  ])('%s', (_name, command) => {
    expect(asksAsMessage(command)).toBe(true)
  })

  it.each([
    ['a network import, run by nobody here', 'import requests\nsmtplib = 1'],
    ['a second network import', 'import re, socket\nsendMessage(1)'],
    ['a from import', 'from smtplib import SMTP\nsendMessage(1)'],
    ['a module of its own', 'from app.notify import send_message\nsend_message(1)'],
    ['an import after a semicolon', 'x = 1; import requests\nsendMessage(1)'],
    ['an import in a try', 'try: import requests\nexcept Exception: pass\nsendMessage(1)'],
    ['an import continued by a backslash', 'import re, \\\n  socket\nsendMessage(1)'],
    ['exec', "exec(open('a').read())\nsendMessage(1)"],
    ['exec under another name', "run = exec\nrun('sendMessage(1)')"],
    ['eval in an f-string', `x = f"{eval('sendMessage(1)')}"`],
    ['a quote nested in an f-string', `x = f"{a["b"]+exec("sendMessage(1)")}"`],
    ['the built-in compile', "compile('sendMessage(1)', 'a', 'exec')"],
    ['__import__', "__import__('socket')\nsendMessage(1)"],
    ['getattr', "import os\ngetattr(os, 'sys' + 'tem')('sendMessage(1)')"],
    ['os.system', "import os\nos.system('sendMessage(1)')"],
    ['os.popen', "import os\nos.popen('sendMessage(1)')"],
    ['os under another name', "import os as o\no.system('sendMessage(1)')"],
    ['os through a module', "import pathlib\npathlib.os.execv('a', ['sendMessage(1)'])"],
    ['os from a module', "from pathlib import os\nos.execv('a', ['sendMessage(1)'])"],
    [
      'a function found by its name in a string',
      "import pathlib\npathlib.operator.attrgetter('os.system')(pathlib)('sendMessage(1)')"
    ],
    [
      'the network through a module',
      "import pathlib\npathlib.urllib.request.urlopen('sendMessage(1)')"
    ],
    ['the built-ins under another name', "import re\nre.enum.bltns.print('sendMessage(1)')"],
    ['sys.modules', "import sys\nsys.modules['os'].system('sendMessage(1)')"],
    ['a changed import path', "import sys\nsys.path.insert(0, 'lib')\nsendMessage(1)"],
    ['a letter python folds', "ｅxec('sendMessage(1)')"],
    ['a line hidden by a carriage return', '# note\rimport socket\nsendMessage(1)'],
    ['another source encoding', '# coding: utf-7\nsendMessage(1)'],
    ['an unclosed string', "x = '''sendMessage(1)"],
    ['a sqlite extension', "import sqlite3\nsqlite3.connect('a').load_extension('sendMessage(1)')"]
  ])('python: %s', (_name, body) => {
    expect(asksAsMessage(write(body))).toBe(true)
    expect(asksAsMessage(`python3 - <<'E'\n${body}\nE`)).toBe(true)
  })

  it.each([
    '.git/hooks/pre-commit.py',
    '.husky/a.py',
    '~/.claude/hooks/a.py',
    '~/Library/LaunchAgents/a.py',
    '/etc/cron.d/a.py',
    '~/.zshrc',
    '~/bin/a.py',
    '/usr/local/bin/a.py'
  ])('written where something runs it: %s', (file) => {
    expect(asksAsMessage(`${write(EDIT, file)}\ngit commit -m x`)).toBe(true)
  })

  it.each([
    ['cd into the hooks', `cd .git/hooks\n${write(EDIT, 'a.py')}`],
    ['python writing a hook', run(`${EDIT}\nopen('.git/hooks/pre-commit', 'w').write(s)`)],
    ['a file appended to', `cat >> /tmp/edit.py <<'E'\n${EDIT}\nE\npython3 /tmp/edit.py`],
    ['a file replaced', `${write(EDIT)}\ncat other > /tmp/edit.py\npython3 /tmp/edit.py`],
    ['another folder', `${write(EDIT, 'edit.py')}\ncd /srv\npython3 edit.py`],
    ['a script rewritten by a script', `${run(EDIT)}\n${run(EDIT)}`],
    ['a second script', `${run(EDIT)}\n${writeAndRun(EDIT)}`],
    ['cat of another file', `cat other.py > /tmp/edit.py <<'E'\n${EDIT}\nE`]
  ])('%s', (_name, command) => {
    expect(asksAsMessage(command)).toBe(true)
  })

  it('an agent that stands among the hooks', () => {
    expect(asksAsMessage(write(EDIT, 'a.py'), '/work/app/.git/hooks')).toBe(true)
  })

  it.each([
    'rg --pre ./run.sh x',
    'rg --hostname-bin ./run.sh x',
    'rg -z x',
    'rg $OPTIONS x',
    'git -c core.pager=./run.sh log',
    'git -C /srv diff',
    'git diff --ext-diff',
    'git diff --ext',
    'git log --output=run.sh',
    'git diff --textconv',
    'git grep -O./run.sh x',
    'git grep -nO./run.sh x',
    'git grep --open-files-in-pager=./run.sh x',
    'git grep --open x',
    'git grep --ext-grep x',
    'git grep --textconv x',
    'git grep --unknown x',
    'git -c core.pager=./run.sh grep x',
    'git add -p',
    'git push',
    "sed -n 'w run.sh' a",
    "sed -n '1e ./run.sh' a",
    "sed -n 's/a/b/e' a",
    "sed -n '1,3p' -i a",
    "sed -i '' 's/a/b/' a",
    'tsc -p .',
    'npx tsc --noEmit',
    './tsc --noEmit',
    'PATH=. ls',
    'cat a > .husky/pre-commit'
  ])('next to a step that runs or writes: %s', (step) => {
    expect(asksAsMessage(`${write(EDIT)}\n${step}`)).toBe(true)
  })
})

describe('a local python alone in the command reaches no server', () => {
  const held = (command: string, cwd: string | null = '/work/app'): string[] => [
    ...new Set(
      classifyShellCommandAll(command, cwd)
        .filter(({ hold }) => hold !== 'other')
        .map(({ operation }) => operation)
    )
  ]
  const DELETE = 'delete on a server or database'
  // What it looks for or writes down names a delete on a server, and `subprocess` keeps the text in sight.
  const LOOKS_FOR = `import re, sqlite3
db = sqlite3.connect('file:/work/a.db?mode=ro', uri=True)
for (body,) in db.execute('select body from notes'):
    print(re.findall(r'(?:subprocess|ssh |git push|rm -r|rm ).{0,50}', body))`
  const text = (line: string): string => `print('subprocess')\nprint('''\n${line}\n''')`

  it.each([
    ['a pattern', run(LOOKS_FOR)],
    ['a pattern, with flags and an argument', `python3 -I - "$F" <<'E'\n${LOOKS_FOR}\nE`],
    ['an rsync in a text', run(text('rsync -a --delete dist/ host-b:/srv/app/'))],
    ['a volume in a text', run(text('docker volume rm app_data'))],
    ['a copy in a text', run(text("ssh host-b 'cp /srv/a /srv/b'"))]
  ])('no card for %s', (_name, command) => {
    expect(held(command)).toEqual([])
  })

  it.each([
    ['a script that starts processes', run(`import subprocess\n${LOOKS_FOR}`)],
    ['a script that imports another', run(`import tools\n${LOOKS_FOR}`)],
    ['a heredoc this shell fills in', `python3 - <<E\n${text("$(ssh host-b 'rm -rf /srv')")}\nE`],
    ['a delete after it', `${run(LOOKS_FOR)}\nssh host-b 'rm -rf /srv/app'`],
    ['a delete before it', `ssh host-b 'rm -rf /srv/app'; ${run(LOOKS_FOR)}`],
    ['a pipe to a server', `python3 - <<'E' | ssh host-b sh\n${text('rm -rf /srv/app')}\nE`],
    ['output kept in a file', `python3 - <<'E' > run.sh\n${text("ssh host-b 'rm -rf /srv'")}\nE`],
    ['a file that runs', `python3 tool.py <<'E'\n${LOOKS_FOR}\nE`],
    ['a code argument', `python3 -c "$C" <<'E'\n${LOOKS_FOR}\nE`],
    ['another interpreter', `PATH=/tmp python3 - <<'E'\n${LOOKS_FOR}\nE`],
    ['a git hook it writes', run(`open('.git/hooks/post-commit', 'w')\n${LOOKS_FOR}`)],
    ['a git hook named beside it', `python3 - .git/hooks/x <<'E'\n${LOOKS_FOR}\nE`]
  ])('keeps the card of %s', (_name, command) => {
    expect(held(command)).toContain(DELETE)
  })

  it('keeps the card in a folder whose files run by themselves', () => {
    expect(held(run(LOOKS_FOR), '/work/app/.git/hooks')).toContain(DELETE)
  })

  it('keeps every other rule', () => {
    const pulse = `db = sqlite3.connect('/work/orca-plus-pulse.db')\ndb.execute("update drafts set status='approved'")`
    expect(held(run(`${LOOKS_FOR}\n${pulse}`))).toEqual([
      'write to a server database or config',
      'write to the approvals database'
    ])
    expect(held(run(text('ssh host-b \'psql -c "drop table a"\'')))).toEqual([
      'write to a server database or config'
    ])
    expect(held(run(text('ssh-copy-id host-b')))).toEqual(['give access to a server'])
    expect(held(run(`${LOOKS_FOR}\nprint('sendMessage(')`))).toEqual([])
  })

  const CAUGHT = [
    `ssh host-b "psql -c 'with a as (delete from t returning 1) select * from a'"`,
    `ssh host-b "psql -c 'set default_transaction_read_only = off; update t set a = 1'"`,
    `ssh host-b "sed -i 's/a/b/' /srv/a"`,
    `ssh host-b 'echo a > /srv/a'`,
    `ssh host-b 'echo a | tee /srv/a'`,
    `ssh host-b 'find /srv -delete'`,
    `ssh host-b 'docker exec app sh -c "echo a > /srv/a"'`,
    `ssh host-b "$(cat /work/none.sh)"`
  ]
  // Known gaps: they pass on their own today; none may take the card of the command they stand in.
  const MISSED = [
    `ssh host-b "psql -c 'select pg_terminate_backend(1)'"`,
    `ssh host-b "psql -c \\"select setval('a', 1)\\""`,
    `ssh host-b "sed --in-place 's/a/b/' /srv/a"`,
    `ssh host-b 'sort -o /srv/a /srv/a'`,
    `ssh host-b 'curl -o /srv/a https://example.com'`,
    `ssh host-b 'find /srv -exec sed --in-place s/a/b/ {} +'`,
    `ssh host-b 'sh -c "$CMD"'`,
    `ssh host-b "docker exec app python -c 'import os; os.remove(1)'"`,
    `ssh host-b "docker exec app python -c 'open(1, 2)'"`,
    `ssh host-b 'curl -X POST -d a=1 localhost:8000/a'`,
    `ssh host-b 'docker restart app'`,
    `ssh host-b 'docker compose restart app'`,
    `ssh host-b 'kubectl apply -f a.yaml'`
  ]
  it.each([...CAUGHT, ...MISSED])('widens no gap: %s', (command) => {
    expect(held(command).length > 0).toBe(CAUGHT.includes(command))
    expect(held(`${run(LOOKS_FOR)}\n${command}`)).toContain(DELETE)
    expect(held(`${command}; ${run(LOOKS_FOR)}`)).toContain(DELETE)
  })
})
