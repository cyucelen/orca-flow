// Browser-only fixture for the automations in the actual panel code: no plugin load, worker, Orca or host.
// `orca` is a stub whose sidebar.list answers with a fixture snapshot in today's shape (reputation: 3 on and 3 off
// on caca, 4 old copies on This Mac; firstview: its 2 off); every request is recorded in window.previewCalls.
//   node scripts/automations-preview.mjs                 serve; open the printed URL (?state=folded|open|card|copies|failed|stale)
//   node scripts/automations-preview.mjs --shots <dir>   capture each state as <dir>/automations-<state>.png, then exit
// The build goes to a temporary folder and the shots to <dir>: nothing is written into the plugin folder.
import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const build = mkdtempSync(join(tmpdir(), 'orca-flow-automations-preview-'))
execFileSync('npx', ['-y', 'esbuild', 'src/panel/app.ts', '--bundle', '--format=esm', '--tsconfig-raw={}', '--log-level=warning', `--outfile=${join(build, 'app.js')}`], { cwd: root, stdio: 'inherit' })

const now = Date.now()
const MIN = 60_000
const at = (dayOffset, h, m = 0) => { const d = new Date(now); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.getTime() }
const agent = (paneKey, title, over = {}) => ({
  paneKey, title, agentType: 'claude', live: true, state: 'working', workingMode: null, coordinator: 'you', leadPane: null, parentPane: null,
  orcaSession: null, dispatch: null, terminal: `term-${paneKey}`, question: null, summary: null, model: { source: 'seen', name: 'Opus 5.5' }, ...over
})
const thisMac = { id: 'local', name: 'This Mac', kind: 'local', state: 'reachable', stale: false, checkedAt: now, seenAt: now, version: '1.4.263', reason: null, memory: { totalGB: 16, availableGB: 7.5, at: now }, agents: ['claude', 'codex'], remoteWorkers: null }
const caca = { id: 'runtime:env-caca', name: 'caca', kind: 'paired', state: 'reachable', stale: false, checkedAt: now - 20_000, seenAt: now - 20_000, version: '1.4.232', reason: null,
  memory: { totalGB: 15.5, availableGB: 10.6, at: now }, agents: ['claude', 'codex'], remoteWorkers: true, nextCheckAt: now + 40_000, limits: [] }
const coordinators = [
  { key: 'reputation', name: 'reputation', repos: ['reputation'], workspaceId: 'ws-rep', look: { color: '#4cb782', shape: 'hex' }, session: agent('rep', 'reputation', { coordinator: 'reputation', state: 'done' }) },
  { key: 'firstview', name: 'firstview', repos: [], workspaceId: 'ws-fv', look: { color: '#e0457b', shape: 'pentagon' }, session: null }
]
const CACA = { id: 'runtime:env-caca', name: 'caca' }
const MAC = { id: 'local', name: 'This Mac' }
const run = (runNumber, status, trigger, when, error = null) => ({ runNumber, status, trigger, at: when, error, workspaceId: 'r::/home/cacaking/reputation' })
const auto = (key, name, over = {}) => ({
  key, id: key, owner: 'reputation', ownerKey: 'reputation', host: CACA, name, agent: 'claude', enabled: true, schedule: 'daily 9 · 15 · 21', nextRunAt: at(1, 9),
  path: '/home/cacaking/reputation', missedRun: 'a missed run catches up once within 12 h', runs: [], failed: false, stale: false, seenAt: now - 2 * MIN, ...over
})
const today = () => [
  auto('runtime:env-caca|xb', 'x batch', { runs: [run(118, 'completed', 'scheduled', at(0, 21) > now ? at(-1, 21) : at(0, 21)), run(117, 'skipped_precheck', 'scheduled', at(0, 15) > now ? at(-1, 15) : at(0, 15), 'Precheck exited with code 1.'), run(116, 'completed', 'manual', at(-1, 9))] }),
  auto('runtime:env-caca|cv', 'conversations', { schedule: 'daily 12:00', nextRunAt: at(1, 12), runs: [run(61, 'completed', 'scheduled', at(-1, 12))] }),
  auto('runtime:env-caca|wd', 'weekly digest', { schedule: 'Mon 03:00', nextRunAt: at(3, 3), runs: [run(9, 'completed', 'scheduled', at(-4, 3))] }),
  auto('runtime:env-caca|rr', 'reach report', { enabled: false, schedule: 'daily 21:00', runs: [run(14, 'completed', 'manual', at(-1, 21, 3))] }),
  auto('runtime:env-caca|ms', 'mentions', { enabled: false, schedule: 'every 6 h', runs: [] }),
  auto('runtime:env-caca|os', 'old scrape', { enabled: false, schedule: 'Wed 20:00', runs: [run(3, 'completed', 'scheduled', at(-20, 20))] }),
  ...['x batch', 'conversations', 'weekly digest', 'reach report'].map((name, i) => auto(`mac-${i}`, name, { host: MAC, enabled: false, path: '/Users/me/projects/reputation', runs: [run(30 + i, 'completed', 'scheduled', at(-30, 9))] })),
  auto('fv-bal', 'Firstview provider low-balance alerts', { owner: 'firstview', ownerKey: 'firstview', host: MAC, enabled: false, agent: 'codex', schedule: 'every 6 h', path: '/Users/me/orca/coordinators/firstview', missedRun: 'a missed run catches up once within 6 h', runs: [run(4, 'completed', 'scheduled', at(-2, 13))] }),
  auto('fv-inv', 'Firstview invoices', { owner: 'firstview', ownerKey: 'firstview', host: MAC, enabled: false, agent: 'codex', schedule: 'Mon 03:00', path: '/Users/me/orca/coordinators/firstview', runs: [] })
]
function snapshot(automations) {
  return {
    source: 'cli', ready: true, focusedPanes: [], coordinators: structuredClone(coordinators), rows: [],
    capacity: { verdict: 'ok', freeGB: 6.8, marginGB: 2, diskFreeGB: 40.7, agentGB: 1.5, envGB: 2, pressure: 'normal', finishedOpen: 0, measuring: false },
    features: { linear: false, tokenSpeed: false, goals: false, hosts: true, automations: true }, hosts: [thisMac, caca], automations
  }
}
const failed = today()
failed[0] = { ...failed[0], failed: true, runs: [run(119, 'failed', 'scheduled', now - 40 * MIN, 'Agent exited with code 1 before the batch finished.'), ...failed[0].runs.slice(0, 2)] }
const stale = today().map((a) => (a.host.id === CACA.id ? { ...a, stale: true, seenAt: now - 12 * MIN } : a))
const fixtures = { folded: snapshot(today()), open: snapshot(today()), card: snapshot(today()), copies: snapshot(today()), failed: snapshot(failed), stale: snapshot(stale) }
// sessions-before / sessions-after: caca's real worktree (4 run sessions, one of them waiting on you, and the manual "(handover)"
// chat) with the automations' pane keys known (after) or not (before: what the sidebar did until runs named their panes).
const PANES = { c189: 'b8734a4b-8263-4886-b066-4222e7291e90:3875d7da-f1ab-4b5d-9fe8-7b7c96b214fe', c188: '3e1748d1-4017-42db-a1db-b66b5a0bc6b9:7c6574be-d86d-4ec0-955d-7f0fa7051613', c187: '719a1a19-51da-40be-90b5-000f92ab15ec:5d54a5f3-bde7-405a-944b-447e9004a554', x118: 'fa079f3d-f2dd-42b5-a9cc-80d5fb8a7f3b:dbe3ae9f-8a95-49a4-8502-19abbd151700', handover: 'a6f6de46-aeca-4268-bcb4-4d3abb57dc0d:35c6b4ac-72f6-4362-9736-13d7b557017b' }
const cacaPane = (k) => `${CACA.id}|${PANES[k]}`
const cacaRow = () => ({
  id: `remote:${CACA.id}|repo1::/home/cacaking/reputation`, name: 'cyucelen/reputation', branch: 'cyucelen/reputation', repo: 'reputation', path: '/home/cacaking/reputation', main: true, state: 'waiting', priority: null, card: null, parentId: null,
  liveTerminals: 5, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: now - MIN, createdAt: 0, pr: null, host: { id: CACA.id, name: 'caca', stale: false },
  agents: [
    agent(cacaPane('handover'), 'Orca mail check', { state: 'waiting', question: 'Which inbox item first?', terminal: null }),
    agent(cacaPane('c187'), 'reputation: conversations run 187', { state: 'done', terminal: null }),
    agent(cacaPane('x118'), 'reputation: x batch run 118', { state: 'done', terminal: null }),
    agent(cacaPane('c188'), 'reputation: conversations run 188', { state: 'done', terminal: null }),
    agent(cacaPane('c189'), 'reputation: conversations run 189', { state: 'waiting', question: 'Post this reply to xbridge?', terminal: null })
  ]
})
const withPanes = (list, on) => list.map((a) => (a.key === 'runtime:env-caca|cv' ? { ...a, panes: on ? [{ runNumber: 189, status: 'completed', paneKey: PANES.c189 }, { runNumber: 188, status: 'completed', paneKey: PANES.c188 }, { runNumber: 187, status: 'completed', paneKey: PANES.c187 }] : [] } : a.key === 'runtime:env-caca|xb' ? { ...a, panes: on ? [{ runNumber: 118, status: 'completed', paneKey: PANES.x118 }] : [] } : a))
const sessions = (on) => ({ ...snapshot(withPanes(today(), on)), rows: [cacaRow()] })
fixtures['sessions-before'] = sessions(false)
fixtures['sessions-after'] = sessions(true)
/** What each state clicks after the first draw (CSS selectors, in order). */
const clicks = {
  open: ['[data-auto-fold="automations:reputation"]', '[data-auto-fold="automations:firstview"]'],
  card: ['[data-auto-fold="automations:reputation"]', '[data-auto="runtime:env-caca|xb"]'],
  copies: ['[data-auto-fold="automations:reputation"]', '[data-auto-fold="copies:reputation:local"]'],
  failed: ['[data-auto-fold="automations:reputation"]'],
  stale: ['[data-auto-fold="automations:reputation"]'],
  'sessions-before': ['[data-auto-fold="automations:reputation"]'],
  'sessions-after': ['[data-auto-fold="automations:reputation"]']
}

const bridge = `<script>
const q = new URLSearchParams(location.search);
const state = q.get('state') || 'folded';
const fixture = ${JSON.stringify(fixtures).replaceAll('<', '\\u003c')}[state];
window.previewCalls = [];
const listeners = new Map();
window.orca = { plugin: {
  request: async (name, data) => { previewCalls.push({ name, data }); if (name === 'sidebar.list') return structuredClone(fixture); if (name === 'sidebar.focus') return { changed: false }; return { ok: true } },
  on: (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }
}, storage: { get: async () => null, set: async () => {} }, shell: { openExternal: async () => {} } };
const clicks = ${JSON.stringify(clicks)}[state] || [];
clicks.forEach((sel, i) => setTimeout(() => document.querySelector(sel)?.click(), 600 + i * 300));
</script>`
const html = readFileSync(join(root, 'src/panel/index.html'), 'utf8')
  .replace('<head>', '<head><title>Automations fixture · Orca Flow</title>')
  .replace('<script type="module" src="./app.js"></script>', `${bridge}<script type="module" src="./app.js"></script>`)
const assets = new Map([
  ['/', ['text/html', html]],
  ['/panel.css', ['text/css', readFileSync(join(root, 'src/panel/panel.css'))]],
  ['/app.js', ['text/javascript', readFileSync(join(build, 'app.js'))]]
])
rmSync(build, { recursive: true, force: true })
// Chrome will not size a window under ~500 px: the panel renders in an iframe of the sidebar's size.
const frame = (q) => `<!doctype html><body style="margin:0;background:#888;display:flex;justify-content:center;align-items:center;min-height:100vh"><iframe src="/?${q}" style="border:0;display:block;flex:none;width:${new URLSearchParams(q).get('w')}px;height:${new URLSearchParams(q).get('h')}px"></iframe></body>`
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/frame') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(frame(url.searchParams.toString())); return }
  const asset = assets.get(url.pathname)
  if (!asset) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'Content-Type': asset[0] }); res.end(asset[1])
})

const shots = process.argv.indexOf('--shots')
server.listen(0, '127.0.0.1', () => {
  const base = `http://127.0.0.1:${server.address().port}/`
  if (shots < 0) return console.log(`Automations fixture: ${base}?state=folded`)
  const out = process.argv[shots + 1]
  if (!out) { console.error('--shots needs a folder outside the plugin'); process.exit(1) }
  mkdirSync(out, { recursive: true })
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const profile = mkdtempSync(join(tmpdir(), 'orca-flow-chrome-'))
  const [width, height] = [420, 820]
  const run = async () => {
    for (const state of Object.keys(fixtures)) {
      const file = join(out, `automations-${state}.png`)
      await new Promise((resolve, reject) => {
        const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${profile}`, `--window-size=${Math.max(600, width + 100)},${height + 100}`, '--virtual-time-budget=4000', `--screenshot=${file}`,
          `${base}frame?state=${state}&w=${width}&h=${height}`]
        execFile(chrome, args, { timeout: 60_000 }, (e, _out, stderr) => {
          if (e && !/bytes written to file/.test(String(stderr))) return reject(e)
          execFileSync('sips', ['--cropToHeightWidth', String(height), String(width), file], { stdio: 'ignore' })
          resolve()
        })
      })
      console.log(file)
    }
  }
  run().catch((e) => { console.error(e.message); process.exitCode = 1 }).finally(() => { server.close(); rmSync(profile, { recursive: true, force: true }) })
})
