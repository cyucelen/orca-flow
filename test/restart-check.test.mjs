// node --test test/*.test.mjs
// An Orca restart replayed on an isolated fixture HOME with a fake Orca CLI (scripts/restart-check.mjs):
// the worker's own snapshot() across cold, empty, partial, settled and restored inventory.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('across an Orca restart, interrupted leads stay visible under their coordinator and nothing saved is overwritten', () => {
  const script = fileURLToPath(new URL('../scripts/restart-check.mjs', import.meta.url))
  const out = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60_000 })
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.match(out.stdout, /restart check: 6 checks passed/)
})
