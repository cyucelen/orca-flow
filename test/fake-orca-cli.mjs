// A fake `orca` binary for end-to-end runs of orca-flow commands (spawned with ORCA_CLI_BIN_DIR):
// it answers from a JSON state file and logs every call. Not a test file itself.
//
//   const orca = fakeOrcaCli({ terminals: [...], runs: [...], workers: { run_1: [...] }, tasks: { run_1: [...] } })
//   spawnSync(node, [cli, 'resume'], { env: { ...orca.env, ORCA_TERMINAL_HANDLE: 'term_new' } })
//   orca.calls()   // every command, as argv arrays (without --json)
//
// State: `terminals` (terminal list; a handle not listed makes `terminal show` fail, as a dead
// handle does after a restart), `shown` ({ handle: terminal record } for a closed terminal Orca still
// knows), `runs` (run-list, newest first), `workers` / `tasks` (per run id), `current` (run-current's
// runId; null by default), `failing` (["terminal show", ...]: commands that fail). `run-use --id <run>`
// binds the run and records it in `current`.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BIN = `#!/usr/bin/env node
const { readFileSync, writeFileSync, appendFileSync } = require('node:fs')
const file = process.env.FAKE_ORCA_STATE
const state = JSON.parse(readFileSync(file, 'utf8'))
const args = process.argv.slice(2).filter((a) => a !== '--json')
appendFileSync(file + '.calls', JSON.stringify(args) + '\\n')
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1] }
const ok = (result) => { process.stdout.write(JSON.stringify({ ok: true, result })); process.exit(0) }
const fail = (message, code = 'not_found') => { process.stdout.write(JSON.stringify({ ok: false, error: { code, message } })); process.exit(1) }
const verb = args.slice(0, 2).join(' ')
if ((state.failing ?? []).includes(verb)) fail(verb + ' failed', 'fake_failure')
switch (verb) {
  case 'terminal list': ok({ terminals: state.terminals ?? [] })
  case 'terminal show': {
    const h = flag('--terminal')
    const live = (state.terminals ?? []).find((t) => t.handle === h)
    if (live) ok({ terminal: live })
    if (state.shown?.[h]) ok({ terminal: state.shown[h] })
    fail('Terminal ' + h + ' not found', 'terminal_not_found')
  }
  case 'orchestration run-current': ok({ runId: state.current ?? null })
  case 'orchestration run-list': ok({ runs: state.runs ?? [] })
  case 'orchestration worker-list': ok({ workers: (state.workers ?? {})[flag('--run')] ?? [], page: { hasMore: false } })
  case 'orchestration task-list': ok({ tasks: (state.tasks ?? {})[flag('--run')] ?? [] })
  case 'orchestration run-use': { state.current = flag('--id'); writeFileSync(file, JSON.stringify(state)); ok({ runId: state.current }) }
  default: fail('unexpected orca ' + args.join(' '), 'unexpected')
}
`

export function fakeOrcaCli(state) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-orca-'))
  const file = join(dir, 'state.json')
  writeFileSync(file, JSON.stringify(state))
  writeFileSync(join(dir, 'orca'), BIN)
  chmodSync(join(dir, 'orca'), 0o755)
  return {
    dir,
    env: { ORCA_CLI_BIN_DIR: dir, FAKE_ORCA_STATE: file },
    state: () => JSON.parse(readFileSync(file, 'utf8')),
    calls: () => { try { return readFileSync(`${file}.calls`, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
  }
}
