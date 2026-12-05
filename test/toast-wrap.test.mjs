// A panel toast carries a sentence (why a click did nothing, and where to go). The generic `.t` class is a single
// clipped line, which cut those sentences off; `.toast .t` must wrap, and a long toast must stay up long enough to read.
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const css = readFileSync(new URL('../src/panel/panel.css', import.meta.url), 'utf8')
const app = readFileSync(new URL('../src/panel/app.ts', import.meta.url), 'utf8')

test('toast text wraps instead of clipping, and is declared after the generic .t rule', () => {
  const rule = /\.toast \.t \{([^}]*)\}/.exec(css)
  assert.ok(rule, '.toast .t rule exists')
  assert.match(rule[1], /white-space:\s*normal/)
  assert.match(rule[1], /overflow:\s*visible/)
  assert.match(rule[1], /text-overflow:\s*clip/)
  assert.ok(css.indexOf('.toast .t {') > css.indexOf('.t { flex: 1; min-width: 0; white-space: nowrap'), 'wins over the generic .t')
})

test('goalToast keeps a long sentence up longer than a short one', () => {
  assert.match(app, /setTimeout\(hideToast, Math\.min\(15_000, Math\.max\(6000, text\.length \* 70\)\)\)/)
})
