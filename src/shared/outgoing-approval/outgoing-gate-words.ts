// Custom build (GA2): the words of a command the hook asks the server about. The hook greps them on every
// agent command and the rules that hold a card read the same list, so a rule whose word is missing here
// fails its own test instead of silently holding nothing.

// Why one string for `grep -E` and RegExp: both must read it alike; no `\s`, `\b` or lookarounds.
// Why `[ \\]` after a short name: in the hook's JSON a tab or a line break after it is a backslash.
export const OUTGOING_GATE_WORDS = [
  // Code hosts and calls over HTTP.
  'git|gh[ \\\\]|glab|curl|wget|xh[ \\\\]|http|POST|PUT|PATCH|DELETE|\\.(post|put|patch|delete)|method|urlopen',
  // Servers, containers, clouds.
  'ssh|scp|rsync|docker|podman|nerdctl|kubectl|helm|terraform|tofu|pulumi|fly(ctl)?[ \\\\]|aws[ \\\\]|az[ \\\\]|gcloud|doctl|hcloud|heroku|vercel|netlify|wrangler|publish',
  // Databases: clients, an address with a host, the owner's own answers.
  'psql|mysql|mariadb|mongo|redis-cli|pg_restore|dropdb|dropuser|sequelize|://[^ ]*@|host *=|\\.env\\.prod|pulse\\.db',
  // Money, messages, deletes.
  'stripe|paypal|(refund|payout|transfer|charge)s?\\.create|mail|smtp|slack|telegram|send_?message|chat_?post|rm[ \\\\]|rmdir|unlink'
].join('|')

const WORDS = new RegExp(OUTGOING_GATE_WORDS, 'i')

/** The hook sends this command to the server; it reads the call as JSON. */
export function reachesOutgoingGate(command: string): boolean {
  return WORDS.test(JSON.stringify(command))
}
