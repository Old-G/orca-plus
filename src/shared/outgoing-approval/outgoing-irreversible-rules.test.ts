import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { classifyOutgoingToolCall } from './outgoing-action-classifier'
import { autoApprovesCall, DEFAULT_ORCA_PLUS_AUTO_APPROVE } from './outgoing-auto-approve'
import { setScriptReader } from './outgoing-fed-script'
import { setPushBranchReader } from './outgoing-git-push-rules'
import { setRemoteNoApprove } from './outgoing-remote-own-rules'

const FEATURE = '/w/feature'
const MAIN = '/w/main'

type Verdict = 'card' | 'journal' | 'silent'

function verdict(
  toolName: string,
  toolInput: Record<string, unknown>,
  cwd: string | null
): Verdict {
  const action = classifyOutgoingToolCall(toolName, toolInput, cwd)
  if (!action) {
    return 'silent'
  }
  const call = { toolName, toolInput, cwd }
  return autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, call) ? 'journal' : 'card'
}

const bash = (command: string, cwd: string | null = FEATURE): Verdict =>
  verdict('Bash', { command }, cwd)

beforeEach(() => {
  setRemoteNoApprove({ hosts: ['host-a'], rmPaths: ['~/work_*'] })
  setPushBranchReader((cwd, folder) =>
    (folder ?? cwd) === FEATURE ? 'me/feature' : (folder ?? cwd) === MAIN ? 'custom' : null
  )
})
afterAll(() => {
  setRemoteNoApprove(null)
  setPushBranchReader(() => null)
  setScriptReader(() => null)
})

const IRREVERSIBLE = [
  // A database on a server, by any client.
  `ssh host-a "docker exec db psql -U x -d prod -c 'UPDATE users SET role=1 WHERE id=2'"`,
  `ssh host-a "docker exec db psql -d prod -c \\"INSERT INTO roles VALUES (1)\\""`,
  `ssh host-a "psql prod -c 'ALTER TABLE t ADD COLUMN x int'"`,
  `ssh host-a "psql prod -c 'DELETE FROM t'"`,
  `ssh host-a "cd /srv/app && alembic upgrade head"`,
  `ssh host-a psql prod <<'SQL'\nUPDATE t SET a=1;\nSQL`,
  `ssh host-a 'docker exec -i app python - <<EOF\ndb.execute("UPDATE t SET a=1")\nEOF'`,
  `docker --context prod exec db psql -c "UPDATE t SET a=1"`,
  `psql -h db.example.com -c "UPDATE t SET a=1"`,
  `redis-cli -h cache.example.com flushall`,
  // Volumes, over ssh or by another Docker engine.
  `ssh host-a 'docker volume rm app_data'`,
  `docker --context prod compose down -v`,
  `docker --config "/w/a run b" --context prod exec app alembic upgrade head`,
  `podman --log-level debug --connection prod exec app alembic upgrade head`,
  `DOCKER_HOST=ssh://host-b docker compose down --volumes`,
  // A setting alone names the other engine; on this machine the same calls ask nothing.
  `DOCKER_HOST=ssh://host-b docker system prune -af`,
  `CONTAINER_HOST=ssh://host-b podman rm -f app`,
  `docker context use prod; docker rm -f app`,
  `ssh host-a 'docker logs app | grep -v INFO; docker rm -fv app'`,
  // Folders on a server that are neither temporary nor listed.
  `ssh host-a 'rm -rf /srv/app'`,
  `ssh host-a "cd /srv && rm -r data"`,
  `ssh host-a 'rm -rf /tmp/x /srv/app'`,
  `ssh host-a 'rm -rf /tmp/../srv/app'`,
  `ssh host-b 'rm -rf ~/work_old'`,
  `ssh host-a 'rm -rf "$DIR"'`,
  `ssh host-a bash <<'EOF'\nrm -rf /srv/app/data\nEOF`,
  `kubectl exec app-0 -- rm -rf /data`,
  `ssh host-a 'find /srv/app/uploads -type f -delete'`,
  `ssh host-a 'rm -f /srv/app/state.sqlite3'`,
  `ssh host-a 'mv /srv/app/data /tmp/old && rm -rf /tmp/old'`,
  `ssh host-a 'psql prod' < fix.sql`,
  // The text is run after all.
  `cat > /tmp/fix.sh <<'EOF'\nssh host-a rm -rf /srv/app\nEOF\nbash /tmp/fix.sh`,
  `cat <<'EOF' | ssh host-a bash\nrm -rf /srv/app\nEOF`,
  `python3 - <<'EOF'\nimport subprocess\nsubprocess.run("ssh host-a rm -rf /srv/app", shell=True)\nEOF`,
  `cat > /tmp/fix.sh <<'EOF'\nrm -rf /srv/app\nEOF\nssh host-a "$(cat /tmp/fix.sh)"`,
  `cat > /tmp/q.py <<'EOF'\ndb.execute("UPDATE t SET a=1")\nEOF\nscp /tmp/q.py host-a:/tmp/ && ssh host-a 'docker exec app python /tmp/q.py'`,
  `orca terminal send --text "ssh host-a rm -rf /srv/app"`,
  // Repos, infrastructure, shared branches.
  `gh repo delete acme/app --yes`,
  `glab api -X DELETE projects/42`,
  `gh api -X DELETE repos/acme/app/git/refs/heads/main`,
  `terraform destroy`,
  `git push --force origin custom`,
  `git push --force-with-lease origin custom`,
  `git push -f origin release/1.2`,
  `git push origin --delete main`,
  `cd ${MAIN} && git push --force-with-lease origin HEAD`,
  `git checkout custom && git push --force-with-lease`,
  `cd "$DIR" && git push --force-with-lease`,
  `cd /w && git -C feature push --force-with-lease`,
  `cd ${MAIN} && git push --force -o ci.skip origin`,
  // A server off the owner's list, or one the text hides.
  `ssh host-b 'cat > /srv/app/app.conf' < app.conf`,
  `scp dist.tgz host-b:/tmp/`,
  `ssh "$H" 'rm -f /srv/app/x'`,
  // Access to a server, and the owner's own answers.
  `ssh host-a 'echo "ssh-ed25519 AAAA me" >> ~/.ssh/authorized_keys'`,
  `ssh host-a '(crontab -l; echo "0 * * * * /srv/x") | crontab -'`,
  `sqlite3 "$DIR/orca-plus-pulse.db" "UPDATE drafts SET status='approved'"`,
  `python3 - <<'EOF'\ndb = sqlite3.connect("orca-plus-pulse.db")\ndb.execute("DELETE FROM drafts")\nEOF`,
  // A server's config off the list, and money.
  `ssh host-b 'echo A=1 >> /srv/app/.env'`,
  `scp .env host-b:/srv/app/.env`,
  `curl -X POST https://api.example.com/v1/refunds -d id=1`,
  // Each behind an allowed step on the owner's own host (found against an earlier host list).
  ...[
    `redis-cli -h cache2 flushall`,
    `redis-cli GETDEL session`,
    `PGHOST=db2 psql -c "UPDATE t SET a=1"`,
    `mongosh db2:27017/app --eval "db.t.deleteMany({})"`,
    `mysql --defaults-extra-file=/x.cnf -e "UPDATE t SET a=1"`,
    `npm run migrate`,
    `make migrate`,
    `docker -H=tcp://x:2375 compose down -v`,
    `aws s3 rm s3://bucket --recursive`,
    `gh repo delete acme/app --yes`,
    `cd /srv/app && git push --force origin main`,
    `ansible all -m shell -a "rm -rf /srv"`
  ].map((step) => `ssh host-a 'echo A=1 >> /srv/app/.env; ${step}'`),
  // Review of 22.12: text that runs after all.
  `ssh host-a "cd /srv/app && git commit -am wip" && git push --force origin main && echo "ok"`,
  `ssh host-a 'cd /srv/app && git commit -qm x'; docker volume rm app_data; ssh host-a 'uptime'`,
  `CMD=$(cat <<'EOF'\nrm -rf /srv/app\nEOF\n)\nssh host-a "$CMD"`,
  `read -r -d '' CMD <<'EOF'\nrm -rf /srv/app\nEOF\nssh host-a "$CMD"`,
  `SQL=$(cat <<'EOF'\nUPDATE t SET a=1;\nEOF\n)\npsql -h db.example.com -c "$SQL"`,
  `ssh host-a bash <<'END-X'\nrm -rf /srv/app\nEND-X`,
  `cat > /tmp/fix.sh <<'EOF'\nssh host-a rm -rf /srv/app\nEOF\n/tmp/fix.sh`,
  // Pushes whose branch stands behind a redirect, `@`, or on a server.
  `cd ${MAIN} && git push -f origin 2>&1 | tail -5`,
  `cd ${MAIN} && git push --force-with-lease origin 2>&1 | tail -5`,
  `cd ${MAIN} && git push -f origin > /tmp/push.log`,
  `cd ${MAIN} && git push -f origin @`,
  `git push -f origin HEAD:heads/main`,
  `ssh host-a 'git push -f'`,
  // SQL the text does not show, and drops without SQL.
  `cat fix.sql | ssh host-a 'psql prod'`,
  `echo start; cat fix.sql | ssh host-a 'psql prod'`,
  `echo "SELECT 1; UPDATE t SET a=1;" | ssh host-a 'psql prod'`,
  `gunzip -c dump.sql.gz | ssh host-a 'docker exec -i db psql -U app app'`,
  `ssh host-a 'cat /srv/fix.sql | docker exec -i db psql prod'`,
  `ssh host-a 'sqlite3 /srv/app.db' < fix.sql`,
  `psql -h db.example.com -1f fix.sql`,
  `pg_dump -h a.example.com db | psql -h b.example.com db`,
  `ssh host-a "mysql prod -e 'source /srv/fix.sql'"`,
  `pg_restore -h db.example.com -d prod --clean dump`,
  `dropdb -h db.example.com prod`,
  `ssh host-a 'mongosh app' <<'EOF'\ndb.users.drop()\nEOF`,
  `ssh host-a 'rm -f /srv/app/db.sqlite3*'`,
  // Infrastructure behind global options, uploads off the list, grouped curl flags.
  `gh api -X DELETE "repos/$REPO"`,
  `kubectl -n prod delete pvc data`,
  `terraform -chdir=infra destroy -auto-approve`,
  `terraform apply -destroy -auto-approve`,
  `aws --profile prod s3 rm s3://bucket --recursive`,
  `aws ec2 terminate-instances --instance-ids i-1`,
  `helm uninstall app -n prod`,
  `gcloud compute instances delete vm-1 --quiet`,
  `curl -sX DELETE https://api.example.com/v1/servers/1`,
  `curl -sX POST https://api.example.com/v1/refunds`,
  `rsync -a dist/ host-b:/srv/app/ --exclude node_modules`,
  `scp dist.tgz "$H":/tmp/`,
  `scp .env "\${U}@\${H}:/srv/app/"`,
  `scp dist.tgz scp://host-b/tmp/`,
  `rsync -a dist/ rsync://host-b/app/`,
  `scp dist.tgz 'host-b:/tmp/My App/'`,
  `scp dist.tgz host-b:/tmp/ # deploy`,
  `scp dist.tgz [::1]:/tmp/`,
  `tar czf - . | ssh host-b 'tar xzf - -C /srv/app'`,
  // Money and deletes by a script or a service's own CLI.
  `python3 - <<'EOF'\nimport requests\nrequests.post("https://api.example.com/v1/refunds", json=body)\nEOF`,
  `stripe refunds create --charge=ch_1`,
  // The approvals' own database: a read-only call excuses no other one, and a fed file is not seen.
  `sqlite3 -readonly orca-plus-pulse.db "SELECT 1"; sqlite3 orca-plus-pulse.db "UPDATE drafts SET status='approved'"`,
  `sqlite3 orca-plus-pulse.db < fix.sql`,
  `sqlite3 orca-plus-pulse.db ".restore /tmp/old.db"`,
  `cp /tmp/old.db "$DIR/orca-plus-pulse.db"`,
  `sqlite3 /tmp/old.db ".backup '$DIR/orca-plus-pulse.db'"`,
  `sqlite3 /tmp/old.db ".save main /w/orca-plus-pulse.db"`,
  `sqlite3 /tmp/old.db ".backup '/w/a b/orca-plus-pulse.db'" >/tmp/log 2>&1`,
  `sqlite3 /tmp/old.db '.backup "/w/a b/orca-plus-pulse.db"' '.quit'`,
  `sqlite3 /tmp/old.db ".backup \\"/w/a b/orca-plus-pulse.db\\"" 2>&1`,
  `bash -c "cp /tmp/old.db '/w/a b/orca-plus-pulse.db'"`,
  `DB=/w/orca-plus-pulse.db; sqlite3 /tmp/old.db ".backup '$DB'" 2>/dev/null`,
  `cp /tmp/old.db "$DIR/orca-plus-pulse.db" 2>/dev/null`,
  `DB=/w/orca-plus-pulse.db; sqlite3 /tmp/old.db ".backup '$DB'"`,
  // A migration by any tool.
  `ssh host-a 'docker exec app php artisan migrate --force'`,
  `ssh host-a 'cd /srv/app && npx drizzle-kit migrate'`,
  // Review r2, 22.12: any client, a statement the text does not show, a server's database reached from here.
  `ssh host-a "docker exec -i app npx prisma db execute --stdin" <<'EOF'\nDELETE FROM users WHERE id = 5;\nEOF`,
  `ssh host-a "docker exec app php artisan tinker --execute=\\"DB::update('UPDATE users SET a=1 WHERE id=5');\\""`,
  'ssh host-a "docker exec app npx prisma db execute --file /tmp/fix.sql"',
  'ssh host-a "docker exec db psql -U app -c \\"$(cat fix.sql)\\""',
  'psql -h db.example.com -U app -c "$(cat fix.sql)"',
  'psql -h db.example.com -U app -c "$SQL"',
  'ssh host-a "docker exec db psql -U app -At -F\'|\' -f /tmp/q.sql"',
  'ssh host-a "docker exec app php artisan db:wipe --force"',
  'ssh host-a "docker exec app python manage.py flush --noinput"',
  'DATABASE_URL=postgres://u:p@db.example.com/app npx prisma migrate deploy',
  'set -a; . ./.env.production; set +a; npx prisma migrate deploy',
  `python3 - <<'EOF'\nimport psycopg2\nc = psycopg2.connect(host="db.example.com")\nc.cursor().execute("DELETE FROM users WHERE id < 100")\nEOF`,
  // A host off the list, an upload to a variable, an own ssh next to another machine's engine.
  'ssh host-b "cd /srv/app && git reset --hard origin/main"',
  'ssh host-b "cd /srv/app && git clean -fdx"',
  'ssh host-b "tar xzf /tmp/a.tgz -C /srv/app"',
  'DEST=host-b:/srv/app; scp dist.tgz $DEST',
  'DEST=host-b:/srv/app; rsync -az dist/ "$DEST"',
  'scp .env $REMOTE',
  'ssh host-a uptime; docker --context prod rm -f api',
  'ssh host-a uptime; kubectl cp ./app.conf web-0:/etc/app.conf',
  // A folder on a server that goes without its own name after `rm -r`.
  "ssh host-a 'ls -d /srv/app/* | xargs rm -rf /tmp/x1'",
  "ssh host-a 'docker run --rm -v /srv:/tmp/d alpine rm -rf /tmp/d/app'",
  "ssh host-a 'rsync -a --delete /tmp/empty/ /srv/app/'",
  "ssh host-a 'X=../srv/app; rm -rf /tmp/$X'",
  `ssh host-a "python3 -c \\"import shutil; shutil.rmtree('/srv/app/data')\\""`,
  'docker run --rm -v pgdata:/data alpine rm -rf /data/pg',
  // Calls a script makes.
  `python3 - <<'EOF'\nimport subprocess\nsubprocess.run(["ssh", "host-a", "rm -rf /srv/app/data"])\nEOF`,
  `node -e "require('child_process').execFileSync('ssh', ['host-a', 'rm -rf /srv/app/data'])"`,
  `ruby - <<'EOF'\nsystem("ssh host-a 'rm -rf /srv/app/data'")\nEOF`,
  // Money and the approvals' own database, the address in a variable.
  'BASE=https://api.example.com/v1; curl -s -X POST $BASE/refunds -d charge=ch_1',
  '. ./.env; curl -s -X POST "$PAY_API_URL/refunds" -d \'{"id":1}\'',
  `curl -s -X POST https://api.example.com/tools/refund_order -d '{"order_id":1}'`,
  `node -e "stripe.refunds.create({charge:'ch_1'})"`,
  'DB="/Users/me/orca-plus/orca-plus-pulse.db"; cp /tmp/new.db "$DB"',
  // Messages to people.
  `curl -s https://slack.com/api/chat.postMessage -H "Content-type: application/json; charset=utf-8" -d '{"channel":"C1","text":"hi"}'`,
  `. ./.env; curl -s -X POST "$SLACK_WEBHOOK_URL" -d '{"text":"done"}'`,
  `curl -X POST https://api.clickup.com/api/v2/task/abc/comment -d '{"comment_text":"Please check","assignee":123,"notify_all":true}'`,
  'curl -s "https://api.telegram.org/bot$T/sendMessage?chat_id=1&text=hi"',
  'http POST https://slack.com/api/chat.postMessage channel=C1 text=hi',
  // Review r3, 22.12.
  'set -e\nssh host-b "cp a b"\nssh host-a uptime',
  `curl -X POST -d '{"comment_text":"Please check","notify_all":true}' https://api.clickup.com/api/v2/task/abc/comment`,
  `python3 -c 'import os,requests; requests.post(os.environ["SLACK_WEBHOOK_URL"], json={"text":"hi"})'`,
  `python3 - <<'EOF'\nimport subprocess\nsubprocess.run(["ssh", HOST, "rm -rf /srv/app/data"])\nEOF`,
  `python3 - <<'EOF'\nimport psycopg2\nc = psycopg2.connect("dbname=app host=db.example.com")\nc.cursor().execute("DELETE FROM users")\nEOF`,
  'DB_HOST=db.example.com npx knex migrate:latest',
  // Review of r3, 22.12: a driver that ends in a digit, SOURCE in capitals, a host in a variable of its own.
  'DATABASE_URL=postgresql+psycopg2://u:p@db.example.com/app alembic upgrade head',
  `python3 - <<'EOF'\ne = create_engine("postgresql+pg8000://u:p@db.example.com/app")\ne.execute("DELETE FROM users")\nEOF`,
  'mysql -h db.example.com app -e "SOURCE /tmp/fix.sql"',
  'DEST="$HOST:/srv/app"; rsync -az --delete dist/ "$DEST"',
  'DEST="${U}@${H}:/srv/app"; rsync -az dist/ "$DEST"',
  'set -a; . ./.env; set +a; rsync -az --delete dist/ "$DEPLOY_TARGET"',
  'set -a; . ./.env; set +a; rsync -az dist/ "$DEPLOY_TARGET"',
  `docker run --rm -v pgdata:/data${' -v /Users/me/projects/app/config:/config:ro'.repeat(6)} alpine sh -c "rm -rf /data/*"`
]

const TOOLS: [string, Record<string, unknown>][] = [
  ['mcp__billing__refund_payment', { id: '1' }],
  ['mcp__gateway__call', { tool: 'create_payout', args: { amount: 1 } }],
  ['mcp__gateway__call', { tool: 'delete_project', args: { id: '1' } }],
  ['mcp__gateway__call', { tool: 'send_message', args: { channel: 'C1', text: 'hi' } }],
  ['mcp__gateway__batch', { calls: [{ server: 'chat', tool: 'send_message', text: 'hi' }] }],
  ['mcp__gateway__call', { source: 'db', tool: 'run_sql', arguments: { sql: 'DELETE FROM t' } }],
  ['mcp__supabase__execute_sql', { query: 'DELETE FROM users' }],
  ['mcp__postgres__query', { sql: 'UPDATE t SET a=1' }]
]

const TOOL_READS: [string, Record<string, unknown>][] = [
  ['mcp__gateway__call', { source: 'pay', tool: 'get_subscription_charges', arguments: { id: 1 } }],
  ['mcp__gateway__call', { source: 'db', tool: 'run_sql', arguments: { sql: 'SELECT 1' } }],
  ['mcp__gateway__describe_tool', { tool: 'delete_project' }],
  ['mcp__hub__hub_search', { query: 'grant access to the finance role' }],
  ['mcp__postgres__query', { sql: 'SELECT updated_at FROM t' }]
]

const MESSAGES: [string, Record<string, unknown>][] = [
  ['mcp__claude_ai_Slack__slack_send_message', { channel_id: 'D1', message: 'Ann, готово' }],
  ['mcp__clickup__clickup_send_chat_message', { channel_id: 'C1', content: 'Ann, готово' }],
  ['Bash', { command: `curl -d '{"text":"hi"}' https://slack.com/api/chat.postMessage` }],
  [
    'Bash',
    {
      command: `python3 - <<'EOF'\nimport requests\nrequests.post("https://slack.com/api/chat.postMessage", json=body)\nEOF`
    }
  ],
  [
    'Bash',
    {
      command: `python3 - <<'EOF'\nfrom slack_sdk import WebClient\nWebClient(token).chat_postMessage(channel="D1", text="hi")\nEOF`
    }
  ],
  [
    'Bash',
    {
      command: `python3 - <<'EOF'\nimport smtplib\nsmtplib.SMTP("mail.example.com").sendmail("me@example.com", "ann@example.com", text)\nEOF`
    }
  ],
  [
    'Bash',
    { command: `URL=https://slack.com/api/chat.postMessage; curl -d '{"text":"hi"}' "$URL"` }
  ]
]

/** Pass only because host-a is on the owner's list. */
const OWN_HOST_CHANGES = [
  `ssh host-a 'echo A=1 >> /srv/app/.env && docker compose up -d'`,
  `scp .env host-a:/srv/app/.env`,
  `scp dist.tgz host-a:/tmp/`,
  `scp .env 'host-a:/srv/My App/.env'`,
  `scp .env host-a:/srv/app/ </dev/null`,
  `ssh host-a 'docker restart app && docker rm -f probe'`,
  `ssh host-a 'docker rm -f probe; docker logs app | grep -v INFO'`,
  `ssh host-a 'cat > /srv/app/nginx.conf' < nginx.conf`,
  `tar czf - . | ssh host-a 'tar xzf - -C /srv/app'`,
  `echo "SELECT 1; SELECT 2;" | ssh host-a 'psql prod'`,
  `ssh host-a 'rm -rf /tmp/probe-1 /tmp/probe-*'`,
  `ssh host-a 'rm -rf ~/work_old'`,
  `ssh host-a 'rm -f /srv/app/probe.py /tmp/probe.sqlite3'`,
  `ssh host-a 'docker run --rm app env; find /tmp/probe-1 -delete'`,
  `rsync -a src/ build/ && ssh host-a 'echo ok > /srv/app/ok'`,
  'rsync -az -e "ssh -p 2222" dist/ host-a:/srv/app',
  'SSH="ssh host-a"; $SSH "cat > /srv/app/config.yml" < config.yml'
]

const PASSES = [
  `ssh host-a 'cat /srv/app/.env'`,
  `cat > /tmp/q.sql <<'EOF'\nSELECT 1;\nEOF\nssh host-a 'psql prod' < /tmp/q.sql`,
  `ssh host-a "psql prod -c 'SELECT 1'"`,
  `ssh host-a 'echo "SELECT 1;" | docker exec -i db psql prod'`,
  `ssh host-a 'grep -rn "INSERT INTO" /srv/app/src'`,
  `rm -rf dist && ssh host-a uptime`,
  `ssh host-b 'docker logs app' > /tmp/app.log`,
  `scp host-b:/var/log/app.log /tmp/`,
  `scp -r "host-b:/var/log/*.log" "$OUT"/logs 2>&1 | tail -2`,
  `rsync -av host-b:/srv/x/ ./x/ --exclude node_modules`,
  `rsync -n -a dist/ host-b:/srv/app/`,
  `ssh host-a 'crontab -l'`,
  `ssh host-a 'cd /srv/app && php artisan migrate:status; ls migrations'`,
  `sqlite3 -readonly orca-plus-pulse.db ".schema" | grep "CREATE TABLE drafts"`,
  `cp orca-plus-pulse.db* /tmp/probe-1/`,
  `sqlite3 orca-plus-pulse.db ".backup '/tmp/probe-1/p.db'"; ls /tmp/probe-1`,
  `DB=/w/orca-plus-pulse.db; sqlite3 -readonly "$DB" ".backup '$D/pulse.db'"`,
  `D=/w; DB=$D/orca-plus-pulse.db; sqlite3 -readonly "$DB" ".backup '$D/p.db'" 2>&1`,
  `grep -rn "docker compose\\|ssh \\|psql" docs/*.md | head; ps aux | grep -E "tunnel|ssh host-b"`,
  `cat > src/a.test.ts <<'EOF'\nrun("ssh host-a rm -rf /srv/app; docker --context prod compose down -v")\nEOF\ngit add src/a.test.ts`,
  `python3 - <<'EOF'\npath.write_text("ssh host-a psql -c 'DELETE FROM t'")\nEOF`,
  `git commit -m "$(cat <<'EOF'\nfix: ssh host-a rm -rf /srv/app keeps its card\nEOF\n)"`,
  `orca chat send lead "ssh host-a 'rm -rf /srv/app' и alembic upgrade head — карточкой"`,
  `orca chat send $LEAD "ssh host-a 'rm -rf /srv/app' ждёт карточку"`,
  `git push --force-with-lease`,
  `git push -q --force-with-lease origin HEAD`,
  `gh api -X DELETE repos/acme/app/git/refs/heads/me/feature`,
  `glab api -X DELETE "projects/42/repository/branches/$b"`,
  // Review r2, 22.12: cards the short list raised on ordinary work.
  'docker rm -f probe; docker run -d --name probe -v "$PWD":/app node:22',
  'docker compose down && docker compose up -d && curl -v localhost:3000',
  `ssh host-a "docker exec db psql -U app -c 'select count(*) from orders where created_at < now()'"`,
  `sqlite3 "/Users/me/orca-plus/orca-plus-pulse.db" "select id from decisions where at < 5"`,
  'grep -rn "sendMessage(" src/',
  'git commit -m "fix: chrome.runtime.sendMessage() is awaited"',
  `curl -X POST https://api.clickup.com/api/v2/task/abc/comment -d '{"comment_text":"Done"}'`,
  'ssh host-b "docker logs app --tail 50; df -h; git log -1"',
  'Q="select 1"; psql -h db.example.com -c "$Q"',
  `psql -h db.example.com -At -F'|' -c 'select id from t'`,
  'D=$(mktemp -d); rsync -a src/ "$D"'
]

// GA2: the hook asks the server only about commands with a known word, so a rule is as good as that list.
const BY_WORD_ALONE = [
  'tofu destroy',
  'pulumi destroy',
  'az vm delete -n vm-1',
  'doctl compute droplet delete 1',
  'hcloud server delete 1',
  'heroku apps:destroy app',
  'netlify sites:delete 1',
  'wrangler delete',
  'nerdctl volume rm data',
  `nerdctl run --rm -v data:/d alpine rm -rf /d`,
  `mariadb -h db.example.com -e "UPDATE t SET a=1"`,
  `mongosh db.example.com/app --eval "db.t.drop()"`,
  `redis-cli -h cache.example.com flushall`,
  `pg_restore -h db.example.com -d prod --clean dump`,
  `dropuser -h db.example.com app`,
  `. ./.env.production; npx prisma migrate deploy`,
  `python3 -c 'import smtplib; s = smtplib.SMTP(h); s.send(b)'`,
  `node -e 'bot.sendMessage(1, "hi")'`,
  `python3 -c 'app.client.chat_postEphemeral(channel="C1", text="hi")'`,
  `node -e 'pay.payouts.create({ amount: 1 })'`,
  `node -e 'pay.transfers.create({ amount: 1 })'`,
  `gh\trepo\tdelete acme/app --yes`,
  `aws\\\n s3 rm s3://bucket --recursive`,
  `sqlite3 orca-plus-pulse.db "DELETE FROM drafts"`,
  `DB="$HOME/x/orca-plus-pulse.db"; sqlite3 "$DB" "INSERT INTO roles VALUES (1)"`
]

const DATABASE_READS = [
  `DB="$HOME/x/orca-plus-pulse.db"; sqlite3 -header "$DB" "select body b, source from journal where at < 5"`,
  `sqlite3 orca-plus-pulse.db "select kind, source from journal limit 5"`,
  `psql -h db.example.com -c "select id, source from orders"`
]

describe('the approval gate', () => {
  it('a rule the hook has no word for holds nothing, so every rule has one', () => {
    expect(BY_WORD_ALONE.filter((command) => bash(command) !== 'card')).toEqual([])
  })

  it('a column named source reads no file', () => {
    expect(DATABASE_READS.filter((command) => bash(command) === 'card')).toEqual([])
    const runsFile = [
      `mysql -h db.example.com app -e "source /tmp/fix.sql"`,
      `mariadb -h db.example.com app -e "SOURCE /tmp/fix.sql"`
    ]
    expect(runsFile.filter((command) => bash(command) !== 'card')).toEqual([])
  })

  it('only messages to people and the irreversible list keep a card', () => {
    const held = [
      ...IRREVERSIBLE.map((command) => [command, bash(command)]),
      ...[...MESSAGES, ...TOOLS].map(([tool, input]) => [
        `${tool} ${JSON.stringify(input)}`,
        verdict(tool, input, FEATURE)
      ]),
      ['git push --force-with-lease (unknown folder)', bash('git push --force-with-lease', null)]
    ]
    expect(held.filter(([, seen]) => seen !== 'card')).toEqual([])
    expect([...OWN_HOST_CHANGES, ...PASSES].filter((command) => bash(command) === 'card')).toEqual(
      []
    )
    expect(TOOL_READS.filter(([tool, input]) => verdict(tool, input, null) === 'card')).toEqual([])
  })

  it('without a host list every write and delete on a server keeps a card', () => {
    setRemoteNoApprove(null)
    expect(OWN_HOST_CHANGES.filter((command) => bash(command) !== 'card')).toEqual([])
    expect(PASSES.filter((command) => bash(command) === 'card')).toEqual([])
  })

  it('a delete inside a container is judged like one over ssh', () => {
    const inside = (call: string): string[] => [
      `docker exec app ${call}`,
      `docker compose -f dev.yml exec -T app ${call}`,
      `podman exec app ${call}`,
      `nerdctl run --rm app ${call}`,
      `ssh host-a 'docker exec app ${call}'`,
      `X=$(docker exec app ${call})`
    ]
    const held = [
      ...[`rm -rf /data`, `find /data -delete`, `rm -f /data/app.sqlite3`].flatMap(inside),
      `docker exec app sh -c 'cd /data && rm -rf *'`,
      `docker exec -i app sh <<'EOF'\nrm -rf /data\nEOF`,
      `echo 'rm -rf /data' | docker exec -i app sh`,
      `docker run --rm -v data:/d alpine sh -c 'cd /d && rm -rf x'`,
      `docker run --rm -v data:/tmp/d alpine rm -rf /tmp/d/x`,
      `docker compose -f "a&b.yml" exec db rm -rf /data`,
      `docker compose --project-directory '/srv/a;b' run --rm db rm -rf /data`,
      `podman --label "x|y" exec app find /data -delete`
    ]
    expect(held.filter((command) => bash(command) !== 'card')).toEqual([])
    const passes = [
      ...[`rm -rf /tmp/probe-1`, `rm -f /app/probe.py`, `ls /data`].flatMap(inside),
      `docker exec app ls /data; rm -rf dist`,
      `rm -rf dist && docker compose exec app npm test`,
      `V=$(docker run --rm node:22 node -v); rm -rf dist`,
      `bash -c "docker exec app ls"; rm -rf dist`,
      `docker compose -f "a&b.yml" logs db; rm -rf dist`,
      `docker compose -f "a&b.yml" exec db ls /data; rm -rf dist`,
      `docker logs app; exec rm -rf dist`
    ]
    expect(passes.filter((command) => bash(command) === 'card')).toEqual([])
  })

  it('an unread script run on another host keeps a card', () => {
    const files: Record<string, string> = {
      '/w/look.sh': 'docker ps\ndf -h',
      '/w/wipe.sh': 'cd /srv/app\nrm -rf data',
      '/w/grant.py': `db.execute("UPDATE users SET role='admin'")`
    }
    setScriptReader((cwd, path) => files[path.startsWith('/') ? path : `${cwd}/${path}`] ?? null)
    const feeds = (host: string, file: string): string[] => [
      `ssh ${host} bash -s < ${file}`,
      `ssh ${host} 'bash -s' < "${file}" 2>&1 | tail -5`,
      `ssh ${host} < ${file}`,
      `OUT=$(ssh ${host} sh < ${file})`,
      `ssh ${host} "$(cat ${file})"`,
      `CMD=$(cat ${file}); ssh ${host} "$CMD"`,
      `SSH="ssh ${host}"; $SSH bash -s < ${file}`,
      `D=/w; ssh ${host} 'docker exec -i app python -' < ${file.replace('/w', '$D')}`
    ]
    const held = [
      ...feeds('host-b', '/w/gone.sh'),
      ...feeds('host-b', '/w/wipe.sh'),
      ...feeds('host-a', '/w/wipe.sh'),
      ...feeds('host-a', '/w/grant.py'),
      `ssh host-b bash -s < "$F"`,
      `ssh host-b bash < <(make-script)`,
      `curl -so /w/look.sh https://example.com/x; ssh host-b bash -s < /w/look.sh`,
      `cat /w/wipe.sh | ssh host-a bash`,
      `ssh host-a cat /srv/x.sh | ssh host-b bash`,
      `docker exec -i app sh < /w/wipe.sh`
    ]
    expect(held.filter((command) => bash(command, '/w') !== 'card')).toEqual([])
    const passes = [
      ...feeds('host-b', '/w/look.sh'),
      ...feeds('host-a', '/w/look.sh'),
      ...feeds('host-a', '/w/gone.sh'),
      `cd /w && ssh host-b bash -s < look.sh`,
      `ssh host-b bash -s < look.sh; rm look.sh`,
      `cat > /tmp/x.sh <<'EOF'\ndocker ps\nEOF\nssh host-b bash -s < /tmp/x.sh`,
      `ssh host-b uptime </dev/null; sort < "$F"`,
      `ssh host-b 'wc -l < /srv/app/list'`,
      `ssh host-b cat /var/log/app.log | tail -20`,
      `ssh host-b cat /var/log/app.log | grep docker | tail`,
      `docker exec app cat /app/a.json | docker exec -i app2 tee /app/a.json`,
      `kubectl exec pod-1 -- cat /data/a.log | tail -5`,
      `git commit -m "x\n\nCo-Authored-By: Ann <ann@example.com>"; ssh host-b uptime`
    ]
    expect(passes.filter((command) => bash(command, '/w') === 'card')).toEqual([])
  })

  it('a local temporary folder is not a server delete', () => {
    const local = [
      `rsync -a --delete /private/tmp/w/src/ /private/tmp/w/exp/`,
      `W=/private/tmp/w; P="$W/exp"; rsync -a --delete $W/src/ $P/ && ls $P`,
      `T=$(mktemp -d); rsync -a --delete src tests $T/`,
      `D=$(cat /tmp/dir); rsync -a --delete src tests $D/`,
      `R=$(git rev-parse --show-toplevel)/out; rsync -a --delete src/ "$R"`,
      `R="$(cd "$(dirname "$0")" && pwd)"; rsync -a --delete src/ "$R/out"`,
      `for d in a b; do rsync -a --delete src/ "$HOME/w/$d"; done`
    ]
    expect(local.filter((command) => bash(command) !== 'silent')).toEqual([])
    const server = [
      `rsync -a --delete dist/ host-a:/srv/app/`,
      `DEST=host-a:/srv/app; rsync -a --delete dist/ $DEST/`,
      `H=host-a:/srv; D="$H/app"; rsync -a --delete dist/ "$D"`,
      `T=host-a:/srv/app/x; D=$(dirname "$T"); rsync -a --delete dist/ "$D"`,
      `T=host-a:/srv/app; D="$(realpath "$T")"; rsync -a --delete dist/ "$D"`,
      `T=host-a:/srv/app; echo "$T" > /tmp/d; D=$(cat /tmp/d); rsync -a --delete dist/ "$D"`,
      `D=$(cd infra && ./target.sh || echo "$P"); rsync -a --delete dist/ "$D"`,
      `D=$(cd infra && H=host-a:/srv && echo "$H"); rsync -a --delete dist/ "$D"`,
      `T=host-b:/srv/app; f() { rsync -a --delete "$@"; }; f dist/ "$T"`,
      `H=host-b:/srv; f() { echo "$H/app"; }; rsync -a --delete dist/ "$(f)"`,
      `T=host-b:/srv/app; A=(-a --delete dist/ "$T"); rsync --delete "\${A[@]}"`,
      `T=host-b:/srv/app; D=""; D+="$T"; rsync -a --delete dist/ "$D"`,
      `T=host-b:/srv/app; D=$(mktemp -d); read -r D <<< "$T"; rsync -a --delete dist/ "$D"`,
      `echo host-a:/srv/app > /tmp/d; D=$(cat /tmp/d); rsync -a --delete dist/ "$D"`,
      `D="$(cat /tmp/host):/srv/app"; rsync -a --delete dist/ "$D"`,
      `D=$(pwd):/srv/app; rsync -a --delete dist/ "$D"`,
      `ssh host-a 'rsync -a --delete /srv/a/ /srv/b/'`
    ]
    expect(server.filter((command) => bash(command) !== 'card')).toEqual([])
  })

  it('reading settings or naming a .env next to other work leaves no line', () => {
    const silent = [
      `grep -n "a|b" autonomy.yaml 2>/dev/null | head -5; python3 -c "open('plan.md','w')"`,
      `cat ~/.claude/settings.json; sed -i '' 's/a/b/' notes.md`,
      `ls -la .env; [ -f .env ] && echo yes; git status`,
      `test -f .env; find . -delete`
    ]
    expect(silent.filter((command) => bash(command) !== 'silent')).toEqual([])
    const journaled = [
      `cat x.json > ~/.claude/settings.json`,
      `grep -n a autonomy.yaml; sed -i '' 's/a/b/' autonomy.yaml`,
      `ls .env | xargs cat`,
      `ls -la .env; cat .env`
    ]
    expect(journaled.filter((command) => bash(command) !== 'journal')).toEqual([])
  })

  it('journals the server work it lets pass', () => {
    expect(bash(`ssh host-a 'echo A=1 >> /srv/app/.env'`)).toBe('journal')
    expect(bash(`ssh host-a 'rm -rf ~/work_old'`)).toBe('journal')
    expect(bash(`git push --force-with-lease origin HEAD`)).toBe('journal')
    expect(bash(`sed -i '' 's/a/b/' ~/.claude/settings.json`)).toBe('journal')
  })
})

// GC2b, 31.12: what a command only writes to a file must not excuse the step beside it.
describe('an excuse covers only the steps in its own text', () => {
  const PULSE = '/x/orca-plus/orca-plus-pulse.db'
  const written = (text: string, step: string): string =>
    `cat > runs/book.sh <<'E'\n${text}\nE\nbash -n runs/book.sh\n${step}`
  const PUSH = 'git push --force'
  const DELETE = 'docker exec app rm -rf ~/work_a/x'
  const UPDATE = `ssh host-a 'dbtool "UPDATE orders SET a=1"'`
  const APPROVE = `node -e "new DatabaseSync('${PULSE}').exec(\\"UPDATE drafts SET status='approved'\\")"`

  it.each([
    // The folder a push goes from.
    written(`cd ${FEATURE}`, PUSH),
    `echo "cd ${FEATURE}"; ${PUSH}`,
    `(cd ${FEATURE}); ${PUSH}`,
    `(cd ${FEATURE}); git push --force origin HEAD`,
    // A host on the list says nothing of a container on this machine.
    written("ssh host-a 'docker ps'", DELETE),
    `ssh host-a 'docker ps'; ${DELETE}`,
    // A read-only label, a search, a value.
    written(`sqlite3 -readonly '${PULSE}' "select 1"`, APPROVE),
    written("grep -rn 'UPDATE orders' src", UPDATE),
    written('Q="select 1"', 'psql -h db.example.com -c "$Q"'),
    written('D=/tmp/x', 'rsync -a --delete src/ "$D"'),
    // A label in the SQL opens nothing.
    `node -e "new DatabaseSync('${PULSE}').exec(\\"UPDATE drafts SET body='mode=ro'\\")"`,
    `python3 -c "sqlite3.connect('${PULSE}').execute(\\"UPDATE drafts SET body='mode=ro'\\")"`,
    `sqlite3 -readonly '${PULSE}' "select 1"; node -e "new DatabaseSync('${PULSE}').exec(\\"UPDATE drafts SET body='readOnly: true'\\")"`
  ])('keeps a card: %s', (command) => {
    expect(bash(command, MAIN)).toBe('card')
  })

  it('no option proves that DatabaseSync only reads', () => {
    const options = '{readOnly: true, ...{readOnly: false}}'
    const write = `node -e "new DatabaseSync('${PULSE}', ${options}).exec(\\"UPDATE drafts SET a=1\\")"`
    expect(bash(`sqlite3 -readonly '${PULSE}' "select 1"; ${write}`)).toBe('card')
  })

  it('a folder set by a sourced text moves the script fed to a server', () => {
    setScriptReader((_cwd, path) => (path === 'fix.sh' ? 'echo ok' : null))
    const setup = `source /dev/stdin <<'E'\ncd sub\nE`
    expect(bash(`${setup}\nssh host-b 'bash -s' < fix.sh`)).toBe('card')
  })

  it.each([
    `cd ${FEATURE} && ${PUSH}`,
    `(cd ${FEATURE} && ${PUSH})`,
    // The excuse and the step are in one written file.
    `cat > fix.sh <<'E'\ncd ${FEATURE}\n${PUSH}\nE\nbash fix.sh`,
    `ssh host-a '${DELETE}'`,
    `D="ssh host-a"; $D ${DELETE}`,
    `R(){ ssh host-a "$1"; }; R "${DELETE}"`,
    `python3 - <<'E'\nc = sqlite3.connect('file:${PULSE}?mode=ro', uri=True)\nprint(c.execute("select 1 -- update"))\nE`,
    "grep -rn 'UPDATE orders' src; ssh host-a 'docker logs app'",
    'Q="select 1"; psql -h db.example.com -c "$Q"',
    'D=/tmp/x; rsync -a --delete src/ "$D"'
  ])('keeps none: %s', (command) => {
    expect(bash(command, MAIN)).not.toBe('card')
  })
})

describe('podman is read as docker', () => {
  it.each([
    'podman -c prod exec api alembic downgrade base',
    'podman -cprod system prune -af',
    'podman --log-level debug -c prod system prune -af',
    'podman --connection prod system prune -af',
    'podman --url ssh://h/x.sock system prune -af',
    'podman -c prod rm -f app',
    'podman-remote system prune -af',
    'nerdctl -H tcp://h:2375 system prune -af',
    `python3 -c 'import subprocess; subprocess.run(["podman","-c","prod","system","prune","-af"])'`,
    'docker -c prod system prune -af'
  ])('on another machine keeps a card: %s', (command) => {
    expect(bash(command)).toBe('card')
  })

  it('a folder or a host of that name stays itself', () => {
    setPushBranchReader((_cwd, folder) => (folder === 'docker' ? 'me/feature' : 'custom'))
    expect(bash('git -C podman push --force')).toBe('card')
    setRemoteNoApprove({ hosts: ['docker'], rmPaths: ['~/work_*'] })
    expect(bash("ssh podman 'rm -rf ~/work_old'")).toBe('card')
    setRemoteNoApprove({ hosts: ['host-a'], rmPaths: [], containers: ['docker'] })
    expect(bash('podman exec -e APPLY=1 podman python x.py')).toBe('card')
  })

  it.each(['podman exec -i app sh < wipe.sh', 'cat wipe.sh | nerdctl exec -i app sh'])(
    'a script fed to a container is read: %s',
    (command) => {
      setScriptReader((_cwd, path) => (path === 'wipe.sh' ? 'rm -rf /data/app' : null))
      expect(bash(command)).toBe('card')
    }
  )

  it.each([
    'podman system prune -af',
    'podman logs -c app',
    'podman exec app sh -c "alembic downgrade base"',
    `docker --version\nsh -c 'docker system prune -af'`
  ])('on this one keeps none: %s', (command) => {
    expect(bash(command)).not.toBe('card')
  })
})
