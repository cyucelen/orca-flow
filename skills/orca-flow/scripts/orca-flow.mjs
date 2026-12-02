#!/usr/bin/env node
// orca-flow: the coordinator skill's script. Workstream cards, the queue, capacity checks and
// resuming runs, from the same data and code as the Orca Flow sidebar.
//
//   orca-flow queue [--json] [--all]         What needs the user, in order (scoped to your coordinator)
//   orca-flow capacity [--repo <name>] [--json]   Does another agent or a new worktree fit in memory?
//   orca-flow capacity --on <host> [--repo <name>] [--json]   The same verdict, on a paired host
//   orca-flow hosts [--json]                  This machine and each paired host: reachable or not, Orca
//                                             version, RAM, agents, remote workers, worktree count
//   orca-flow automations [--coordinator <name>] [--host <host>] [--json]   The user's Orca automations, grouped by
//                                             owning coordinator: host, on/off, schedule, last run, next run
//   orca-flow automations run|on|off <name|id> [--host <host>]   Run now / turn on / turn off, on its own host
//   orca-flow automations edit <name|id> [--host <host>] -- <orca automations edit flags>
//   orca-flow automations remove <name|id> --user-said-yes | create --user-said-yes [--host <host>] -- <orca
//       automations create flags>             Only after the user's yes; refused (exit 1) without the flag
//   orca-flow set --worktree <sel> [...]      Write a workstream card (coordinator, at spawn)
//   orca-flow get [--worktree <sel>]          Print a card (default: current worktree)
//   orca-flow resume                          Coordinator, after waking or an Orca restart: take back the
//                                             run its saved sessions coordinated while it has open work
//                                             (workers or ready/blocked/dispatched tasks), name what to do
//                                             about each interrupted lead, and say why when nothing qualifies
//   orca-flow summarize-run --pane <key> [--force]   Re-summarize an agent's latest turn now
//   orca-flow bots [--repo <name>] [--json]   Orca bots you can hand work to, with the command for each
//   orca-flow role lead|clear                 Record (or clear) that the user made this session a lead
//   orca-flow skills-reloaded [--request <id>]   After re-reading the skill files a "Reload skills"
//                                             note asked for: records this session and the files' hash
// Goals is a Settings → Features switch, off by default: while off every goal command prints one line and changes nothing.
//   orca-flow goal add "<title>" [--note ..] [--next ..] [--done-when ..] [--step ..]... [--linear ID]...
//       [--worktree <sel>]                    A goal: what the user needs to get done (title only is fine)
//   orca-flow goal list [--worktree <sel>] [--all] [--json]   Open and proposed goals (--all: done too);
//                                             --worktree current: goals linked to this worktree
//   orca-flow goal show <id> [--json]         One goal with its steps, links and who changed it last
//   orca-flow goal set <id> [--title ..] [--note ..] [--next ..] [--done-when ..]
//   orca-flow goal step <id> add "<text>" | tick <n|text> | untick <n|text>   (n counts from 1)
//                                             After add, step add and set --done-when it prints "hint:" lines
//                                             (a bundled step, a goal that ends at the merge or has no release step);
//                                             hints are advice, the goal is saved as written
//   orca-flow goal link|unlink <id> --worktree <sel> | --linear <ID>
//   orca-flow goal propose-done <id>          Agents: say the goal looks done; the user confirms
//   orca-flow goal done <id> | reopen <id>    Only on the user's word
//                                             Every goal command takes --by <name>; default is your
//                                             role or worktree name, else "an agent"
//   orca-flow types [--json]                  The user's task types (Settings → Models): id, name,
//                                             description, model. None: every task goes by difficulty
//   orca-flow route --role worker|lead|coordinator [--type <id>] [--kind simple|normal|hard] [--risk high]
//       [--context large] [--attempt n] [--agent a] [--model m] [--effort e] [--json] [--explain]
//                                             Which model a start would use, and why. Launches nothing.
//                                             --type: that type's row; kind, risk and context then do not count
//   orca-flow dispatch --role worker|lead [routing flags] [worker-start flags: --worktree --task
//       --task-title --spec --spec-file --keep-open --repo --name --base-branch --display-name
//       --comment --setup --deps --parent --run --retry-of --retry-request] [--attempt n, only with
//       --retry-of] [--arm baseline|variant --pair <id>] [--on <host>] [--umbrella <lead>, leads only]
//       [--restart] [--dry-run] [--json]
//                                             Capacity gate, route, then `orca orchestration worker-start`
//                                             on the routed model. Exit 2: capacity said no; 3: no model;
//                                             4: start outcome unknown. The same command asks Orca first:
//                                             running, nothing starts; unknown, it replays the request,
//                                             or with no request id refuses (exit 4) until --restart.
//                                             --task: one agent per task. A task Orca says runs already
//                                             starts nothing (exit 0); a lead the sidebar restored as
//                                             another dispatch refuses (exit 3) until --restart; a
//                                             --retry-of a task that is ready again starts it via --task
//                                             --arm/--pair label one arm of a comparison (routes.jsonl)
//                                             --on <host>: start a lead (--role lead only) there, by
//                                             a coordinator for the user's choice; checked against its status, agents and memory;
//                                             exit 3 for an unknown host or a failed check, 2 when its
//                                             memory has no room or cannot be read
//                                             --umbrella: the lead that asked for this lead's worktree;
//                                             the new lead is linked under it once the start is confirmed
//                                             --keep-open is on by default for --role lead (added once)
//   orca-flow umbrella link <lead> --under <lead> | unlink <lead> | show [<lead>] [--json]
//       | notify --subject "<text>" --body "<text>"
//                                             Leads linked under another lead (its umbrella). A lead is
//                                             its dispatch id, task id, terminal handle, pane:<key>,
//                                             session:<id> or current. notify: a build lead's progress
//                                             note to its umbrella's dispatch (umbrella.mjs)
//   orca-flow plan check|start|next|status <plan.json> [--worktree <sel>] [--run <id>] [--dry-run]
//       [--restart <id>]                      A lead's parallel plan: checked file ownership and deps,
//                                             one Orca task each, started in waves, each behind the memory check
//   orca-flow sweep [--coordinator <name>] [--json]   Read-only: this coordinator's worktrees as finished
//                                             (removal candidates), interrupted (a dead lead's open work),
//                                             unclear (a fact is missing) and skipped, decided from facts,
//                                             plus one named batch to ask about (scripts/sweep.mjs)
//   orca-flow sweep asked|declined --batch <id>   Record that the batch was offered / the user said no
//   orca-flow sweep resumed --dispatch <id>   Record a resumed interrupted lead (if it dies again: ask the user)
//   orca-flow sweep remove --batch <id>       Only after the user's yes to that exact batch: rechecks each
//                                             item, then `orca worktree rm --run-hooks` one at a time
//   route, dispatch and plan cache model discovery for 10 minutes (models-cache.json);
//   --refresh-models looks again.
//
// Data lives in ~/.orca-flow (ORCA_FLOW_DIR overrides): cards/<worktree>.json written by
// coordinators, agents/<pane>.json written by the summarizer (the plugin worker), config.json for
// limits and `routing` (Settings → Models), roles.json for leads the user named (roles.mjs),
// goals/<id>.json (goals.mjs, one file per goal), routes.jsonl (one line per routed start), plans/<slug>-<path hash>.json (plan state),
// pending-starts.json (dispatches whose outcome is unknown), models-cache.json, sweep/<coordinator>.json
// (when a sweep batch was offered, what the user kept, which leads were resumed), umbrellas.json (leads
// linked under an umbrella lead, src/umbrella.ts; read with the sidebar's leads.json). The Orca plugin
// reads them too. No dependencies.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = process.env.ORCA_FLOW_DIR || join(homedir(), '.orca-flow')
const CARDS = join(DIR, 'cards')
const AGENTS = join(DIR, 'agents')
const ORCA_BIN = [
  process.env.ORCA_CLI_BIN_DIR && join(process.env.ORCA_CLI_BIN_DIR, 'orca'),
  '/Applications/Orca.app/Contents/Resources/bin/orca'
].find((p) => p && existsSync(p)) ?? 'orca'

// A coordinator's scope file (same name as in src/coordinators.ts).
const COORDINATOR_FILE = 'coordinator.json'
const LEVELS = { P0: 'now', P1: 'today', P2: 'soon', P3: 'someday' }

// ---------- small helpers ----------

// Flags that may repeat (goal add --step a --step b): their value is an array.
const REPEATABLE = new Set(['step', 'linear'])

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) out._.push(a)
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) out[a.slice(2)] = true
    else if (REPEATABLE.has(a.slice(2))) out[a.slice(2)] = [...(out[a.slice(2)] ?? []), argv[++i]]
    else out[a.slice(2)] = argv[++i]
  }
  return out
}

function readJson(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

/** Write via a temp file and rename, so the plugin never reads half a file. */
function writeJson(path, value) {
  mkdirSync(join(path, '..'), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, path)
}

const fileKey = (key) => key.replace(/[^A-Za-z0-9._-]/g, '_')

function log(message) {
  try {
    mkdirSync(DIR, { recursive: true })
    appendFileSync(join(DIR, 'log.txt'), `${new Date().toISOString()} ${message}\n`)
  } catch {}
}

function orca(args) {
  const out = execFileSync(ORCA_BIN, [...args, '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20_000 })
  const parsed = JSON.parse(out)
  if (!parsed.ok) throw new Error(parsed.error?.message ?? `orca ${args.join(' ')} failed`)
  return parsed.result
}

export function normalizePriority(value) {
  if (!value) return undefined
  const v = String(value).trim().toLowerCase()
  const byWord = Object.entries(LEVELS).find(([, word]) => word === v)
  if (byWord) return byWord[0]
  if (/^p[0-3]$/.test(v)) return v.toUpperCase()
  throw new Error(`unknown priority "${value}"; use P0-P3 or now/today/soon/someday`)
}

function resolveWorktree(selector) {
  const w = orca(['worktree', 'show', '--worktree', selector || 'current'])
  const wt = w.worktree ?? w
  return { key: wt.identity?.key, worktreeId: wt.id, name: wt.displayName, path: wt.path }
}

// ---------- capacity ----------

function pressureLevel() {
  try {
    const level = Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8' }).trim())
    return level >= 4 ? 'critical' : level >= 2 ? 'warn' : 'normal'
  } catch {
    return 'unknown'
  }
}

/**
 * Swap in use, shown for information only: the verdict never reads it. macOS keeps old pages in swap
 * until a process touches them, so swap stays near full long after a pressure peak while RAM is free.
 */
function swap() {
  try {
    const s = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' })
    const num = (name) => Number(new RegExp(`${name} = ([\\d.]+)M`).exec(s)?.[1] ?? 0) / 1024
    return { usedGB: +num('used').toFixed(1), totalGB: +num('total').toFixed(1) }
  } catch {
    return null
  }
}

/** The decision lives in src/capacity.ts, shared with the plugin; Node strips its types. */
const { costsOf, decide, envCost, envSamples, readEnvMemory, typicalEnv, updateEnvCosts, DEFAULT_CONFIG } = await import(new URL('../../../src/capacity.ts', import.meta.url).href)
/** Shared with the plugin: coordinator homes are no code checkouts. */
const { isCoordinatorHome } = await import(new URL('../../../src/coordinators.ts', import.meta.url).href)
/** Shared with the plugin: what agents started outside their sessions (dev servers). */
const { readProcs, readFootprint, startedGroups } = await import(new URL('../../../src/started.ts', import.meta.url).href)
export { decide }

/**
 * One memory budget: Orca's available memory minus the margin, against what a start costs here.
 * With --repo, prices a new worktree of that project; without, the typical project environment.
 */
async function capacity(args = {}) {
  const config = { ...DEFAULT_CONFIG, ...readJson(join(DIR, 'config.json'), {}) }
  const { fromPs, readStore } = await import(new URL('../../../src/worker.ts', import.meta.url).href)
  // The same lineage the sidebar uses: who started whom, and which dispatches have reported.
  const { assignCoordinators, loadLineage, orcaRunner, readCoordinators } = await import(new URL('../../../src/coordinators.ts', import.meta.url).href)
  const lineage = await loadLineage(orcaRunner(ORCA_BIN)).catch(() => ({ dispatcherOf: new Map(), paneOf: new Map() }))
  const rows = assignCoordinators(fromPs(orca(['worktree', 'ps']).worktrees ?? [], readStore()), readCoordinators(), lineage)
  const mem = orca(['diagnostics', 'memory'])
  const sessions = (mem.worktrees ?? []).flatMap((w) => w.sessions ?? [])
  const gb = (b) => Math.round((b / 1024 ** 3) * 10) / 10
  const [procs, footprint] = await Promise.all([readProcs(), readFootprint()])
  const groups = startedGroups(procs, footprint, sessions.map((x) => x.pid).filter(Number.isFinite), rows)

  const agentPanes = new Set(rows.flatMap((r) => r.agents.map((a) => a.paneKey)))
  // Per checkout: what its panes started, priced by what they keep hot in RAM (footprint minus
  // compressed pages), with each pane's group kept as a part so the total is not one process's.
  const perWorktree = new Map()
  for (const g of groups) {
    const w = perWorktree.get(g.path) ?? { repo: g.repo, name: g.worktreeName, path: g.path, gb: 0, footprintGB: 0, parts: [] }
    w.gb += g.hotMB / 1024
    w.footprintGB += g.memMB / 1024
    w.parts.push({ process: g.name, gb: g.hotMB / 1024 })
    perWorktree.set(g.path, w)
  }
  // Every checkout where agents work is a sample, 0 when it started nothing; the plugin keeps the same memory.
  const atWork = rows.filter((r) => r.path && r.agents.length > 0 && !isCoordinatorHome(r.path)).map((r) => ({ path: r.path, repo: r.repo }))
  const costs = {
    agentGB: costsOf(sessions.filter((x) => agentPanes.has(x.paneKey)).map((x) => x.memory / 1024 ** 3), []).agentGB,
    envGB: updateEnvCosts(DIR, envSamples([...perWorktree.values()].map(({ path, repo, gb }) => ({ path, repo, gb })), atWork))
  }
  const envGB = args.repo ? envCost(costs.envGB, args.repo) : typicalEnv(costs.envGB)
  const pressure = pressureLevel()
  const { verdict, freeGB } = decide({ availableGB: mem.host?.availableMemory ? mem.host.availableMemory / 1024 ** 3 : null, pressure, config, agentGB: costs.agentGB, envGB })

  // What would free the most: environments where no agent is working, then finished sessions.
  const working = new Set(rows.filter((r) => r.agents.some((a) => a.state === 'working')).map((r) => r.path))
  const idleEnvironments = [...perWorktree.values()]
    .filter((w) => !working.has(w.path) && w.gb >= 0.1)
    .sort((x, y) => y.gb - x.gb)
    .map((w) => {
      // Parts under 0.05 GB are left out, unless all are (many small ones can add up to 0.1 GB).
      const all = w.parts.map((p) => ({ process: p.process, gb: gb(p.gb * 1024 ** 3) })).sort((x, y) => y.gb - x.gb)
      const parts = all.some((p) => p.gb > 0) ? all.filter((p) => p.gb > 0) : all
      const process = parts.length === 1 ? parts[0].process : `${parts.length} process groups: ${parts.map((p) => p.process).join(', ')}`
      // gb: hot in RAM (what the gate prices); footprintGB adds compressed pages (what the sidebar shows).
      return { worktree: `${w.repo}/${w.name}`, process, gb: gb(w.gb * 1024 ** 3), footprintGB: gb(w.footprintGB * 1024 ** 3), parts }
    })
  const memByPane = Object.fromEntries(sessions.map((x) => [x.paneKey, x.memory]))
  // The sessions the sidebar lists as finished: an open PR's owner, a lead with open workers or one
  // that has not reported worker_done, is still at work.
  const { finishedAgents } = await import(new URL('../../../src/view.ts', import.meta.url).href)
  const checkouts = rows.filter((r) => !isCoordinatorHome(r.path))
  const done = new Set(finishedAgents(checkouts).map((a) => a.paneKey))
  const finishedSessions = checkouts
    .flatMap((r) => r.agents.filter((a) => done.has(a.paneKey)).map((a) => ({ worktree: `${r.repo}/${r.name}`, title: a.title, gb: gb(memByPane[a.paneKey] ?? 0) })))
    .filter((x) => x.gb > 0)
  return {
    verdict,
    freeGB,
    marginGB: config.marginGB,
    pressure,
    // Not part of the decision: an agent must not hold back work or warn the user because of it.
    info: { swap: swap(), note: 'Information only: the verdict ignores swap. macOS keeps old pages in swap long after RAM is free again.' },
    costs: { agentGB: costs.agentGB, envGB: costs.envGB, priced: args.repo ? { repo: args.repo, envGB, samples: pricedFrom(args.repo) } : { typicalEnvGB: envGB } },
    reclaimable: { idleEnvironments, finishedSessions }
  }
}

/** The remembered checkouts a project's price is the median of (see envPrices in src/capacity.ts), newest first. */
function pricedFrom(repo) {
  return readEnvMemory(DIR).samples.filter((s) => s.repo === repo && s.gb > 0).map((s) => ({ worktree: `${repo}/${basename(s.path)}`, gb: Math.round(s.gb * 10) / 10, at: s.at }))
}

export function formatCapacity(c) {
  const env = c.costs.priced.repo ? `a new ${c.costs.priced.repo} worktree ~${Math.round((c.costs.agentGB + c.costs.priced.envGB) * 10) / 10} GB` : `a new workstream ~${Math.round((c.costs.agentGB + c.costs.priced.typicalEnvGB) * 10) / 10} GB`
  const lines = [
    `verdict: ${c.verdict}`,
    `free: ${c.freeGB ?? '?'} GB (after a ${c.marginGB} GB margin)  memory pressure: ${c.pressure}${c.info?.swap?.usedGB ? `  swap: ${c.info.swap.usedGB} GB (information only)` : ''}`,
    `costs here: an agent ~${c.costs.agentGB} GB, ${env}`
  ]
  const from = c.costs.priced.samples
  if (from?.length) lines.push(`  ${c.costs.priced.repo}'s environment: the median of ${from.length} recent checkout${from.length === 1 ? '' : 's'} (hot in RAM): ${from.map((s) => `${s.worktree.split('/').pop()} ${s.gb} GB`).join(', ')}`)
  const { idleEnvironments, finishedSessions } = c.reclaimable
  if (idleEnvironments.length) {
    lines.push('environments with no agent working:')
    for (const e of idleEnvironments) {
      lines.push(`  ${e.worktree}: ${e.gb} GB hot in RAM${e.footprintGB !== undefined ? ` (${e.footprintGB} GB footprint with compressed pages)` : ''}`)
      lines.push(...(e.parts ?? [{ process: e.process, gb: e.gb }]).map((p) => `    ${p.process} ${p.gb} GB`))
    }
  }
  if (finishedSessions.length) lines.push('finished but open:', ...finishedSessions.map((x) => `  ${x.worktree}: ${x.title} ${x.gb} GB`))
  return lines.join('\n')
}

function printCapacity(c) {
  console.log(formatCapacity(c))
}

// ---------- queue ----------

/**
 * Everything waiting on the user, ranked the way the sidebar panel ranks it. Reuses the plugin's
 * own TypeScript (Node strips the types), so the two can never disagree.
 */
/** The coordinator file in the working folder or a parent; its repos scope the queue (empty = all). */
function coordinatorScope() {
  let dir = process.cwd()
  while (dir !== '/') {
    const c = readJson(join(dir, COORDINATOR_FILE), null)
    if (c) return c.repos?.length ? c.repos : null
    dir = join(dir, '..')
  }
  return null
}

async function queue({ all = false } = {}) {
  const { fromPs, readStore } = await import(new URL('../../../src/worker.ts', import.meta.url).href)
  const { needsYou, byUrgency, leadAgent } = await import(new URL('../../../src/rank.ts', import.meta.url).href)
  const scope = all ? null : coordinatorScope()
  const rows = fromPs(orca(['worktree', 'ps']).worktrees, readStore(DIR)).filter((r) => !scope || scope.includes(r.repo))
  const item = (row) => {
    const lead = leadAgent(row)
    const s = lead?.summary
    return {
      worktree: row.id,
      name: `${row.repo}/${row.name}`,
      priority: row.priority,
      state: lead?.state ?? row.state,
      title: lead?.title ?? row.name,
      needs: s && s.needs.type !== 'none' ? s.needs : null,
      // Whose ask it is: a lead's or worker's is answered in that agent's chat, not the coordinator's.
      asker: s?.role ?? null,
      effort: s?.effort ?? null,
      since: s?.since ?? null,
      goal: row.card?.goal ?? s?.goal ?? null
    }
  }
  return {
    scope: scope ?? 'all',
    waiting: rows.filter(needsYou).sort(byUrgency).map(item),
    working: rows.filter((r) => r.state === 'working').map(item)
  }
}

const NEED_WORD = { decision: 'pick', approval: 'approval', review: 'review', info: 'answer', action: 'action' }

/** The queue as text; a lead's or worker's ask is attributed to it and answered in its own chat. */
export function formatQueue(q) {
  const word = (p) => (p ? `${p} ${LEVELS[p]}` : 'unrated')
  const lines = [q.waiting.length ? `Waiting on you (${q.waiting.length}), in order:` : 'Nothing is waiting on you.']
  q.waiting.forEach((w, i) => {
    lines.push(`${i + 1}. [${word(w.priority)}] ${w.name}: ${w.title}`)
    const effort = w.effort ? ` (${w.effort})` : ''
    // A lead's or worker's ask is answered in its own chat: name only who waits and on what kind
    // of need, never the question or its options, so a coordinator has nothing to restate.
    const relayed = w.asker === 'lead' || w.asker === 'worker'
    if (w.needs && relayed) lines.push(`   the ${w.asker} waits on your ${NEED_WORD[w.needs.type] ?? w.needs.type}${effort} · answer in its chat (or Up next)`)
    else if (w.needs) lines.push(`   ${w.needs.type}${effort}: ${w.needs.ask}`)
    if (!relayed && w.needs?.options.length) lines.push(`   options: ${w.needs.options.join(' | ')}`)
    else if (w.since) lines.push(`   since: ${w.since}`)
    lines.push(`   open: ${w.worktree}`)
  })
  if (q.working.length) lines.push('', `Working (${q.working.length}): ${q.working.map((w) => w.name).join(', ')}`)
  return lines.join('\n')
}

// ---------- cards ----------

function setCard(args) {
  const wt = resolveWorktree(args.worktree)
  if (!wt.key) throw new Error(`could not resolve worktree "${args.worktree}"`)
  const path = join(CARDS, `${fileKey(wt.key)}.json`)
  const card = readJson(path, {})
  const parent = args.parent ? resolveWorktree(args.parent).key : undefined
  const next = {
    ...card,
    worktree: wt.key,
    worktreeId: wt.worktreeId,
    name: wt.name,
    ...(args.priority && { priority: normalizePriority(args.priority) }),
    ...(args.role && { role: args.role }),
    ...(parent && { parent }),
    ...(args.goal && { goal: args.goal }),
    ...(args.fits && { fits: args.fits }),
    updatedAt: Date.now()
  }
  writeJson(path, next)
  return next
}

function getCard(args) {
  const wt = resolveWorktree(args.worktree)
  return readJson(join(CARDS, `${fileKey(wt.key)}.json`), null)
}

// ---------- resume ----------

/** Task statuses that are still open work: the run's coordinator must hold the run for them. */
export const OPEN_TASK_STATUSES = ['ready', 'blocked', 'dispatched', 'pending']

/** Pure: a run's workers Orca abandoned in a restart: their terminal was gone when it came back, and is still retained for them. */
export const lostWorkers = (workers) => workers.filter((w) => (w.state ?? w.workerState) === 'abandoned' && w.terminalState === 'retained')

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Pure: the open work a run still has: workers whose terminal is not released (live, or retained
 * for a Restore after a restart) and tasks that are not settled. `text` says it in words.
 */
export function openWorkOf(workers = [], tasks = []) {
  const kept = workers.filter((w) => w.terminal && w.terminalState !== 'released')
  const lost = lostWorkers(kept).length
  const byStatus = {}
  for (const t of tasks) if (OPEN_TASK_STATUSES.includes(t.status)) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1
  const taskCount = Object.values(byStatus).reduce((a, b) => a + b, 0)
  const parts = [
    ...(kept.length ? [`${plural(kept.length, 'worker')}${lost ? ` (${lost} closed by a restart)` : ''}`] : []),
    ...OPEN_TASK_STATUSES.filter((s) => byStatus[s]).map((s) => `${byStatus[s]} ${s} task${byStatus[s] === 1 ? '' : 's'}`)
  ]
  return { workers: kept.length, lost, tasks: byStatus, total: kept.length + taskCount, text: parts.join(', ') || 'no open work' }
}

/**
 * Pure: a `worker-list` row (concise or `--full`) as resume reads it. `lead`: started by its run's
 * coordinator and kept open (how leads are started), as the sidebar's lead ledger tells them apart.
 */
export const workerOf = (w) => ({
  dispatchId: w.dispatchId, taskId: w.taskId, terminal: w.terminal ?? w.agentTerminalHandle ?? null, terminalState: w.terminalState ?? null,
  state: w.state ?? w.workerState ?? null, lead: w.resource?.retainedReason === 'user_requested' && !w.projection?.parent?.taskId
})

/** Every terminal a coordinator's saved sessions ran in (coordinator.json `sessions.members[].terminals` and `bindings`). */
export const savedTerminals = (c) => new Set((c?.sessions?.members ?? []).flatMap((m) => [...(m.terminals ?? []), ...(m.bindings ?? []).map((b) => b.terminal)]).filter(Boolean))

/**
 * Pure: which of Orca's runs (newest first) this coordinator takes back, and why each other one is
 * not. A run is this coordinator's when its coordinator terminal is one of this coordinator's saved
 * session terminals (coordinator.json, read directly: the terminal is gone after a restart), or,
 * for a terminal no saved coordinator session lists, when Orca's record of that closed terminal
 * (`shown`, called only then) says it ran in this folder. A run another coordinator's sessions ran
 * is never taken. It is taken back while it has open work (openWorkOf: live or retained workers, or
 * ready, blocked, dispatched or pending tasks), not only live workers: a lead that exited leaves a
 * ready task. `here` is this coordinator's folder; `coordinators` carry real folder paths.
 *
 * Returns `take` (the newest qualifying run, or null), `others` (more qualifying runs) and `skipped`
 * ({ run, why, mine }: `mine` when it is this coordinator's run all the same).
 */
export function resumePlan({ runs, me, here, live, coordinators, shown, openWork }) {
  const self = coordinators.find((c) => c.dir === here)
  const mine = savedTerminals(self)
  const ownerOf = (h) => coordinators.find((c) => c !== self && savedTerminals(c).has(h))
  const rows = runs.map((run) => {
    const h = run.coordinator_handle
    if (!h) return { run, why: 'no coordinator terminal' }
    if (h === me) return { run, why: 'already bound to this terminal', mine: true }
    if (live.has(h)) return { run, why: `held by the live terminal ${h}${mine.has(h) ? ' (another session of this coordinator): run `orca orchestration run-use` there, or close it first' : ''}`, mine: mine.has(h) }
    const other = ownerOf(h)
    let from
    if (mine.has(h)) {
      if (other) return { run, why: `its terminal ${h} is listed by both this coordinator and ${other.name ?? other.key}: not taken` }
      from = `${h}, a saved session of this coordinator`
    } else {
      if (other) return { run, why: `${other.name ?? other.key}'s (its saved session ran ${h})` }
      const dir = shown(h)
      if (!dir) return { run, why: `coordinated from ${h}, which no saved coordinator session lists and Orca no longer knows` }
      if (dir !== here) return { run, why: `coordinated from ${h} in ${dir}` }
      from = `${h}, which ran in this folder`
    }
    const work = openWork(run.id)
    if (!work.total) return { run, why: `this coordinator's (from ${from}), but it has no open work`, mine: true }
    return { run, take: true, from, work }
  })
  const taken = rows.filter((r) => r.take)
  return { take: taken[0] ?? null, others: taken.slice(1), skipped: rows.filter((r) => !r.take) }
}

/**
 * Pure: the "Nothing to resume" text: why no run qualified. Runs of this coordinator are named one by
 * one; the rest are counted by reason.
 */
export function nothingToResume(plan, total) {
  if (!total) return 'Nothing to resume: Orca lists no runs. Right after Orca starts its run list may still be loading: run `orca-flow resume` again in a minute.'
  const named = plan.skipped.filter((s) => s.mine)
  const rest = plan.skipped.filter((s) => !s.mine)
  const counts = new Map()
  for (const s of rest) {
    const key = s.why.startsWith('no coordinator') ? 'have no coordinator terminal'
      : s.why.startsWith('held by') ? 'are held by another live terminal'
      : s.why.includes('no saved coordinator session lists') ? "come from terminals no saved coordinator session lists and Orca no longer knows"
      : 'belong to other coordinators'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [
    `Nothing to resume: none of the ${plural(total, 'run')} Orca lists is this coordinator's with open work.`,
    ...named.map((s) => `  ${s.run.id}  ${s.run.objective ?? ''}: ${s.why}`),
    ...(counts.size ? [`Other runs: ${[...counts].map(([k, n]) => `${n} ${k}`).join('; ')}.`] : []),
    ...(named.length ? [] : ["If this coordinator's run is not named above, check that coordinator.json lists its old terminal under sessions.members[].terminals, or bind it by hand: orca orchestration run-use --id <run>"])
  ].join('\n')
}

/**
 * Pure: what to do about each piece of the taken run's interrupted work, from its workers, tasks and
 * the lead ledger (leads.json): a lead closed by a restart whose conversation is known continues it
 * (Restore); one whose conversation is not recorded may start fresh, so its task is named too; a
 * ready task nothing runs is started again with `--task` (never a second time while it runs).
 */
export function recoveryLines({ workers = [], tasks = [], ledger = {} }) {
  const lines = []
  const leadOf = (taskId) => Object.values(ledger).find((e) => e?.taskId === taskId && !e.restoredAs && !e.dismissedAt)
  const lost = lostWorkers(workers)
  for (const w of lost) {
    const lead = ledger[w.dispatchId] ?? leadOf(w.taskId)
    const name = lead?.title ? `${lead.title} (${w.dispatchId})` : w.dispatchId
    if (lead?.conversation) lines.push(`  ${name}: closed by the restart; its conversation is known, so Restore continues it. Click it under this coordinator in the Orca Flow sidebar (or Restore all).`)
    else lines.push(`  ${name}: closed by the restart; its conversation was not recorded, so Restore asks Orca to reopen it and Orca may start it fresh with a summary. To start it from its task instead: orca-flow dispatch --role ${lead || w.lead ? 'lead' : 'worker'} --task ${w.taskId}`)
  }
  const running = new Set(workers.filter((w) => w.terminal && w.terminalState !== 'released').map((w) => w.taskId))
  for (const t of tasks.filter((t) => t.status === 'ready' && !running.has(t.id))) {
    const lead = leadOf(t.id)
    const ranAsLead = lead || workers.some((w) => w.taskId === t.id && w.lead)
    lines.push(`  ${t.title ? `${t.title} (${t.id})` : t.id}: ready, and nothing runs it${lead ? ` (its lead ${lead.dispatchId} exited)` : ''}. Start it once: orca-flow dispatch --role ${ranAsLead ? 'lead' : 'worker'} --task ${t.id}`)
  }
  return lines
}

/** Takes back the run this coordinator's earlier sessions coordinated (Orca only lets a terminal claim a run itself). */
function resume() {
  const me = process.env.ORCA_TERMINAL_HANDLE
  if (!me) throw new Error('run this from your coordinator session in Orca')
  // run-use releases every other run held here, including a run just transferred by hand.
  const alreadyBound = () => {
    const current = orca(['orchestration', 'run-current'])
    if (current?.runId === null) return false
    if (typeof current?.runId !== 'string' || !current.runId) throw new Error('Orca could not verify this coordinator terminal has no bound run.')
    console.log(`Already coordinating ${current.runId}.`)
    return true
  }
  if (alreadyBound()) return
  const real = (dir) => (dir && existsSync(dir) ? realpathSync(dir) : dir)
  const here = realpathSync(process.cwd())
  const tryOrca = (args) => {
    try {
      return orca(args)
    } catch {
      return null
    }
  }
  const live = new Set((orca(['terminal', 'list']).terminals ?? []).map((t) => t.handle))
  const cache = new Map()
  const read = (key, args, field) => {
    if (!cache.has(key)) cache.set(key, tryOrca(args)?.[field] ?? [])
    return cache.get(key)
  }
  const workersOf = (run) => read(`w:${run}`, ['orchestration', 'worker-list', '--run', run, '--full'], 'workers').map(workerOf)
  const tasksOf = (run) => read(`t:${run}`, ['orchestration', 'task-list', '--run', run], 'tasks')
  const coordinators = readCoordinators().map((c) => ({ ...c, dir: real(c.dir) }))
  const runs = orca(['orchestration', 'run-list', '--limit', '30', '--full']).runs ?? []
  // run-list is newest first. `run-use` keeps only the run it names, so a terminal takes back one:
  // the newest with open work. Any others are listed so you can take them in another terminal.
  const plan = resumePlan({
    runs, me, here, live, coordinators,
    // Orca's record of a closed terminal, only for one no saved coordinator session lists.
    shown: (h) => { const t = tryOrca(['terminal', 'show', '--terminal', h])?.terminal; return real(t?.worktreePath || t?.worktreeId?.split('::')[1] || null) },
    openWork: (run) => openWorkOf(workersOf(run), tasksOf(run))
  })
  if (!plan.take) return console.log(nothingToResume(plan, runs.length))
  if (alreadyBound()) return
  orca(['orchestration', 'run-use', '--id', plan.take.run.id])
  const line = (r) => `  ${r.run.id}  ${r.run.objective ?? ''} (${r.work.text})`
  console.log(`Resumed coordinating (its coordinator terminal was ${plan.take.from}):\n${line(plan.take)}`)
  const recovery = recoveryLines({ workers: workersOf(plan.take.run.id), tasks: tasksOf(plan.take.run.id), ledger: readJson(join(DIR, 'leads.json'), {}) ?? {} })
  if (recovery.length) console.log(`Interrupted work in it:\n${recovery.join('\n')}`)
  if (plan.others.length) console.log(`For each additional run, use a separate unbound coordinator terminal and run \`orca orchestration run-use --id <id>\` there:\n${plan.others.map(line).join('\n')}`)
}

// ---------- summarizer ----------

// The plugin worker summarizes every finished turn; this is the same code, for a manual re-run.
const summarize = await import(new URL('../../../src/summarize.ts', import.meta.url).href)
export const { briefOf, digest, roleOf } = summarize

async function summarizeRun(args) {
  const pane = args.pane
  if (!pane) throw new Error('summarize-run needs --pane <paneKey>')
  const live = args.transcript ? null : orca(['worktree', 'ps']).worktrees.flatMap((w) => w.agents ?? []).find((a) => a.paneKey === pane)
  const found = args.transcript ? { path: args.transcript } : summarize.findTranscript(pane, undefined, { orcaSession: live?.orcaSessionId, provider: live?.agentType })
  if (!found.path) throw new Error(`no transcript known for ${pane}: ${found.why}`)
  const transcript = found.path
  const worktreeId = args.worktreeId || ''
  const card = Object.values(readCardsByWorktreeId()).find((c) => c.worktreeId === worktreeId)
  const started = Date.now()
  const result = await summarize.summarizePane({ pane, transcript, transcriptSource: found.source, worktreeId, goal: card?.goal, force: !!args.force, dir: AGENTS })
  console.log(`${pane}: ${result} in ${Date.now() - started}ms (summarizer v${summarize.SUMMARIZER_VERSION})`)
}

function readCardsByWorktreeId() {
  if (!existsSync(CARDS)) return {}
  return Object.fromEntries(readdirSync(CARDS).filter((f) => f.endsWith('.json')).map((f) => [f, readJson(join(CARDS, f), {})]))
}

// ---------- bots ----------

// The sidebar's own grouping (src/bots.ts): `orca bot list` decides which bots exist, a
// coordinator.json `bots` adopts one (by name or folder, any case), the rest are Personal.
const { botDirectory, readBotFolders } = await import(new URL('../../../src/bots.ts', import.meta.url).href)
const { readCoordinators } = await import(new URL('../../../src/coordinators.ts', import.meta.url).href)
export { botDirectory }

function bots(args = {}) {
  const listed = orca(['bot', 'list']).bots ?? []
  const repo = typeof args.repo === 'string' ? args.repo : null
  return { repo, bots: botDirectory({ listed, folders: readBotFolders(), coordinators: readCoordinators(), repo }) }
}

/** The bots as text: one block per bot under its coordinator (or Personal), with its commands. */
export function formatBots({ repo, bots }) {
  if (!bots.length) return repo ? `No bots for ${repo}. Do the work yourself, or ask your coordinator.` : 'No bots on this computer.'
  const out = [repo ? `Bots for ${repo}:` : 'Bots:']
  let group
  for (const b of bots) {
    const g = b.coordinator ?? 'Personal (cross-project)'
    if (g !== group) out.push('', `${g}:`)
    group = g
    out.push(`  ${b.name}${b.paused ? ' (paused)' : ''}${b.purpose ? `: ${b.purpose}` : ''}`)
    out.push(`    delegate: ${b.delegate}`)
    out.push(`    ask:      ${b.ask}`)
  }
  return out.join('\n')
}

// ---------- role ----------

const { clearRole, currentSession, recordLead, recordedRole } = await import('./roles.mjs')

/**
 * `role lead` records that the user made this Claude session the lead of its workstream, so the
 * SessionStart hook gives the role back on every resume and compaction, and the Stop hook and the
 * sidebar treat it as a lead. `role clear` removes the record. The session is Claude Code's
 * (roles.mjs currentSession); a coordinator folder is always its coordinator, never recorded.
 */
export function role(args, { env = process.env, cwd = process.cwd(), home = homedir() } = {}) {
  const [, what] = args._
  if (what !== 'lead' && what !== 'clear') throw new Error('usage: orca-flow role lead|clear')
  const coordinators = join(home, 'orca', 'coordinators')
  if (what === 'lead' && (cwd === coordinators || cwd.startsWith(`${coordinators}/`))) {
    throw new Error(`${cwd} is a coordinator folder: the session here is its coordinator, not a lead; nothing recorded`)
  }
  const session = currentSession({ env, cwd, home })
  if (!session) throw new Error('no Claude Code session found (CLAUDE_CODE_SESSION_ID is not set): role records work in Claude Code only')
  if (what === 'lead') {
    recordLead(DIR, session.id, { by: 'user', cwd })
    return `Recorded session ${session.id} as the lead of this workstream (from ${session.from}). The lead instructions come back on every resume and compaction; \`orca-flow role clear\` removes it.`
  }
  return clearRole(DIR, session.id) ? `Cleared the lead record of session ${session.id}.` : `Session ${session.id} had no role record.`
}

// ---------- goals ----------

const goals = await import('./goals.mjs')
const { goalNext } = await import('./goal-next.mjs')

/** Who a goal change is recorded for: --by, else the recorded lead / coordinator folder / worktree name, else "an agent". */
function goalBy(args, { env = process.env, cwd = process.cwd(), home = homedir() } = {}) {
  if (typeof args.by === 'string' && args.by.trim()) return args.by.trim()
  const coordinators = join(home, 'orca', 'coordinators')
  if (cwd === coordinators || cwd.startsWith(`${coordinators}/`)) return `coordinator ${cwd.slice(coordinators.length + 1).split('/')[0]}`.trim()
  let name
  try {
    name = resolveWorktree('current').name
  } catch {}
  const session = currentSession({ env, cwd, home })
  const lead = session && recordedRole(DIR, session.id) === 'lead'
  return name ? `${lead ? 'lead' : 'agent'} ${name}` : lead ? 'lead' : 'an agent'
}

/** A worktree selector as the link a goal stores. */
function worktreeLink(selector) {
  const wt = resolveWorktree(selector)
  if (!wt.key && !wt.path) throw new Error(`could not resolve worktree "${selector}"`)
  return { key: wt.key, path: wt.path, name: wt.name, worktreeId: wt.worktreeId }
}

const many = (v) => (v === undefined ? [] : [].concat(v)).filter((x) => typeof x === 'string')
const WHEN = (at) => {
  const mins = Math.max(0, Math.round((Date.now() - at) / 60000))
  return mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 1440 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} d ago`
}

const ASSIGNED_STATE = { pending: 'sending', delivered: 'sent', unconfirmed: 'delivery unconfirmed' }
/** "next assigned to coordinator bounti (sent, 5 min ago)" while the assignment is for the current next step. */
function assignedText(g) {
  const a = goals.currentAssignment(g)
  return a ? `next assigned to coordinator ${a.name || a.coordinator} (${ASSIGNED_STATE[a.state]}, ${WHEN(a.deliveredAt ?? a.at)})` : ''
}

/** The goal's next step: its written next, else its first open todo marked "(first open todo)"; '' when neither (goal-next.mjs). */
function nextLine(g) {
  const n = goalNext(g)
  return n ? (n.fromStep ? `${n.text} (first open todo)` : n.text) : ''
}

/** One goal as plain text. */
export function formatGoal(g) {
  const done = g.steps.filter((s) => s.done).length
  const out = [`${g.id}  ${g.title}${g.status === 'open' ? '' : `  [${g.status}]`}${g.steps.length ? `  ${done}/${g.steps.length}` : ''}`]
  const next = nextLine(g)
  if (next) out.push(`  next: ${next}`)
  const assigned = assignedText(g)
  if (assigned) out.push(`  ${assigned}`)
  if (g.doneWhen) out.push(`  done when: ${g.doneWhen}`)
  g.steps.forEach((s, i) => out.push(`  ${i + 1}. [${s.done ? 'x' : ' '}] ${s.text}`))
  if (g.note) out.push(`  note: ${g.note}`)
  const links = [...g.links.linear, ...g.links.worktrees.map((w) => w.name || w.path || w.key)]
  if (links.length) out.push(`  linked: ${links.join(', ')}`)
  if (g.status === 'done' && g.doneBy) out.push(`  done by: ${g.doneBy}${g.proposedBy ? ` (proposed by ${g.proposedBy})` : ''}`)
  out.push(`  last change: ${g.lastChange.by}, ${g.lastChange.field}, ${WHEN(g.lastChange.at)}`)
  return out.join('\n')
}

/** The list: one line per goal, then its next step. */
export function formatGoals(list) {
  if (!list.length) return 'No goals.'
  return list
    .map((g) => {
      const done = g.steps.filter((s) => s.done).length
      return `${g.id}  ${g.title}${g.status === 'open' ? '' : `  [${g.status}]`}${g.steps.length ? `  ${done}/${g.steps.length}` : ''}${nextLine(g) ? `\n    next: ${nextLine(g)}` : ''}${assignedText(g) ? `\n    ${assignedText(g)}` : ''}`
    })
    .join('\n')
}

/** `orca-flow goal ...`: returns the text to print (or the JSON value with --json). */
export function goalCommand(args, ctx = {}) {
  const [, sub, id, ...rest] = args._
  const data = ctx.data ?? DIR
  // Off in Settings → Features: say so, and read and write nothing.
  if (!goals.goalsEnabled({ data })) return goals.GOALS_OFF
  const by = () => goalBy(args, ctx)
  const shown = (g) => (args.json ? g : formatGoal(g))
  // The goal, then hint lines for an agent writing steps or done-when. Advice only; --json stays plain JSON.
  const shownWithHints = (g) => (args.json ? g : [formatGoal(g), ...goals.goalHints(g).map((h) => `hint: ${h}`)].join('\n'))
  const id1 = () => {
    if (!id) throw new Error(`usage: orca-flow goal ${sub} <id> (orca-flow goal list shows the ids)`)
    return id
  }
  switch (sub) {
    case 'add': {
      const title = args._.slice(2).join(' ')
      const worktrees = args.worktree ? [worktreeLink(args.worktree)] : []
      const g = goals.add(title, { note: args.note, next: args.next, doneWhen: args['done-when'], steps: many(args.step), linear: many(args.linear), worktrees }, { data, by: by() })
      return args.json ? g : `Added.\n${shownWithHints(g)}`
    }
    case 'list': {
      let list = goals.list({ data })
      if (args.worktree) list = goals.forWorktree(worktreeLink(args.worktree), { data, all: !!args.all })
      else if (!args.all) list = list.filter((g) => g.status !== 'done')
      return args.json ? list : formatGoals(list)
    }
    case 'show': {
      const g = goals.get(id1(), { data })
      if (!g) throw new Error(`no goal "${id}"`)
      return shown(g)
    }
    case 'set': {
      const g = goals.update(id1(), { title: args.title, note: args.note, next: args.next, doneWhen: args['done-when'] }, by(), { data })
      return args['done-when'] === undefined ? shown(g) : shownWithHints(g)
    }
    case 'step': {
      const [action, ...words] = rest
      const text = words.join(' ')
      if (action === 'add') return shownWithHints(goals.addStep(id1(), text, by(), { data }))
      if (action === 'tick' || action === 'untick') return shown(goals.setStep(id1(), text, action === 'tick', by(), { data }))
      throw new Error('usage: orca-flow goal step <id> add "<text>" | tick <n|text> | untick <n|text>')
    }
    case 'link':
    case 'unlink': {
      const target = args.linear ? { linear: String([].concat(args.linear)[0]) } : args.worktree ? { worktree: worktreeLink(args.worktree) } : null
      if (!target) throw new Error(`usage: orca-flow goal ${sub} <id> --worktree <sel> | --linear <ID>`)
      return shown(goals[sub](id1(), target, by(), { data }))
    }
    case 'propose-done':
      return shown(goals.propose(id1(), by(), { data }))
    case 'done':
      return shown(goals.done(id1(), by(), { data }))
    case 'reopen':
      return shown(goals.reopen(id1(), by(), { data }))
    default:
      throw new Error('usage: orca-flow goal add|list|show|set|step|link|unlink|propose-done|done|reopen (see the header of scripts/orca-flow.mjs)')
  }
}

// ---------- skills-reloaded ----------

const reload = await import('./skill-reload.mjs')

/**
 * `skills-reloaded`: the agent re-read its skill files after the sidebar's note (skill-reload.mjs)
 * and records it, keyed by its Orca pane (else its Claude session), with the hash of the files as
 * they are now. The sidebar counts it as reloaded when that hash is the one the request asked for.
 */
export function skillsReloaded(args, { env = process.env, cwd = process.cwd(), home = homedir(), script = process.argv[1]?.endsWith('orca-flow.mjs') ? process.argv[1] : fileURLToPath(import.meta.url), now = Date.now() } = {}) {
  // The skill as the agent reached it (through the skill link, like the hooks' skillOf), not where the link points.
  // Orca gives Claude Code's shell ORCA_AGENT_PANE and Codex's ORCA_PANE_KEY (shell_environment_policy.set).
  const pane = env.ORCA_AGENT_PANE || env.ORCA_PANE_KEY || null
  // Claude Code's session, else the Codex thread this command runs in.
  const session = currentSession({ env, cwd, home })?.id ?? env.CODEX_THREAD_ID ?? null
  const skill = join(script, '..', '..')
  const data = env.ORCA_FLOW_DIR || join(home, '.orca-flow')
  try {
    return reload.confirmReload(data, { pane, session, skill, request: typeof args.request === 'string' ? args.request : null, now }).message
  } catch (e) {
    // A sandboxed shell (Codex workspace-write) cannot write ~/.orca-flow; the PostToolUse hook, which
    // runs outside the sandbox, records this command instead. Not an error for the agent to act on.
    if (['EPERM', 'EACCES', 'EROFS'].includes(e?.code) && pane) return `This shell cannot write ${data} (sandbox); Orca Flow's hook records the reload from this command. Nothing else to do.`
    throw e
  }
}

// ---------- route, dispatch, plan ----------

const flow = await import('./dispatch.mjs')
const { PROBE_TIMEOUT_MS } = await import('./hosts.mjs')
const umbrellas = await import('./umbrella.mjs')
const { discover } = await import(new URL('../../../src/model-discovery.ts', import.meta.url).href)

/** The real machine: Orca's CLI, model discovery and the memory gate. Tests pass fakes instead. */
function liveDeps(args = {}) {
  return {
    dir: DIR,
    cwd: process.cwd(),
    orcaBin: ORCA_BIN,
    orca: flow.orcaRunner(ORCA_BIN),
    // Host checks (--on, hosts, capacity --on): each command bounded, so a slow host never holds a start.
    probeOrca: flow.orcaRunner(ORCA_BIN, { timeoutMs: PROBE_TIMEOUT_MS }),
    // Codex lists models from the selected Codex account's home, as in Settings (src/worker.ts
    // discoverHere). Cached 10 minutes per home in models-cache.json; --refresh-models looks again.
    discover: flow.accountDiscovery(DIR, { orca: flow.orcaRunner(ORCA_BIN, { timeoutMs: 10_000 }), discover: (opts) => discover(flow.execCommand, { orcaBin: ORCA_BIN, ...opts }), refresh: !!args['refresh-models'] }),
    capacity,
    // Who is who for --umbrella and `umbrella`: Orca's lineage (pane → dispatch) and the worktree rows.
    lineage: async () => {
      const { loadLineage, orcaRunner } = await import(new URL('../../../src/coordinators.ts', import.meta.url).href)
      return loadLineage(orcaRunner(ORCA_BIN), Date.now(), true)
    },
    rows: async () => {
      const { fromPs, readStore } = await import(new URL('../../../src/worker.ts', import.meta.url).href)
      return fromPs(orca(['worktree', 'ps']).worktrees ?? [], readStore(DIR))
    },
    env: process.env,
    readStdin: () => readFileSync(0, 'utf8'),
    out: (s) => console.log(s),
    now: () => new Date()
  }
}

// ---------- main ----------

/** Runs one of dispatch.mjs's commands on the real machine; a refusal or usage error sets the exit code. */
async function runFlow(run, args) {
  try {
    process.exitCode = await run(args, liveDeps(args))
  } catch (e) {
    if (!(e instanceof flow.Refused || e instanceof flow.UsageError)) throw e
    console.error(e.message)
    process.exitCode = e instanceof flow.Refused ? e.code : 1
  }
}

export const HOSTS_OFF = 'Paired hosts is off (Orca Flow Settings → Features); nothing started.'
/** Settings → Features → Paired hosts: on only when config.json says features.hosts is exactly true (read like goalsEnabled). */
function hostsEnabled(env = process.env) {
  try {
    return JSON.parse(readFileSync(join(env.ORCA_FLOW_DIR || join(homedir(), '.orca-flow'), 'config.json'), 'utf8'))?.features?.hosts === true
  } catch {
    return false
  }
}

/** `orca-flow automations`: this Mac and (Paired hosts on) each paired host's automations, owned by coordinators. */
async function automationsMain(args) {
  const auto = await import('./automations.mjs')
  const deps = {
    orca: flow.orcaRunner(ORCA_BIN),
    probeOrca: flow.orcaRunner(ORCA_BIN, { timeoutMs: PROBE_TIMEOUT_MS }),
    out: (s) => console.log(s),
    err: (s) => console.error(s),
    now: () => new Date(),
    hostsEnabled: hostsEnabled(),
    coordinators: readCoordinators()
  }
  process.exitCode = await auto.automationsCommand(args, deps)
}

async function main() {
  // After a bare `--`, everything belongs to `orca automations edit|create` and is not parsed here.
  const argv = process.argv.slice(2)
  const cut = argv.indexOf('--')
  const args = parseArgs(cut === -1 ? argv : argv.slice(0, cut))
  if (cut !== -1) args.passthrough = argv.slice(cut + 1)
  const [command] = args._
  // Off: `hosts` and anything with --on refuse before a host is looked at. Local dispatch and capacity are unchanged.
  if ((command === 'hosts' || ((command === 'dispatch' || command === 'capacity') && args.on !== undefined)) && !hostsEnabled()) {
    console.error(HOSTS_OFF)
    process.exitCode = 1
    return
  }
  switch (command) {
    case 'queue': {
      const q = await queue({ all: !!args.all })
      console.log(args.json ? JSON.stringify(q, null, 2) : formatQueue(q))
      break
    }
    case 'capacity': {
      if (args.on !== undefined) {
        await runFlow(flow.capacityOnCommand, args)
        break
      }
      const c = await capacity(args)
      args.json ? console.log(JSON.stringify(c, null, 2)) : printCapacity(c)
      break
    }
    case 'hosts':
      await runFlow(flow.hostsCommand, args)
      break
    case 'automations':
      await automationsMain(args)
      break
    case 'set':
      console.log(JSON.stringify(setCard(args), null, 2))
      break
    case 'get':
      console.log(JSON.stringify(getCard(args), null, 2))
      break
    case 'summarize-run':
      await summarizeRun(args)
      break
    case 'resume':
      resume()
      break
    case 'role':
      console.log(role(args))
      break
    case 'goal': {
      const out = goalCommand(args)
      console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2))
      break
    }
    case 'skills-reloaded':
      console.log(skillsReloaded(args))
      break
    case 'bots': {
      const b = bots(args)
      console.log(args.json ? JSON.stringify(b, null, 2) : formatBots(b))
      break
    }
    case 'umbrella':
      try {
        process.exitCode = await umbrellas.umbrellaCommand(args, liveDeps(args))
      } catch (e) {
        if (!(e instanceof umbrellas.UmbrellaUsage)) throw e
        console.error(e.message)
        process.exitCode = 1
      }
      break
    case 'types':
    case 'route':
    case 'dispatch':
    case 'plan': {
      await runFlow({ types: flow.typesCommand, route: flow.routeCommand, dispatch: flow.dispatchCommand, plan: flow.planCommand }[command], args)
      break
    }
    case 'sweep': {
      const { sweepCommand, liveSweepDeps } = await import('./sweep.mjs')
      try {
        process.exitCode = await sweepCommand(args, liveSweepDeps({ dir: DIR, orcaBin: ORCA_BIN }))
      } catch (e) {
        if (!(e instanceof flow.UsageError)) throw e
        console.error(e.message)
        process.exitCode = 1
      }
      break
    }
    default:
      console.log('usage: orca-flow <queue|capacity|hosts|automations|set|get|goal|resume|summarize-run|bots|role|skills-reloaded|types|route|dispatch|plan|sweep|umbrella> [options]  (see the header of scripts/orca-flow.mjs)')
      process.exit(command ? 1 : 0)
  }
}

// Run only as a command (also through a symlink on PATH), not when a test imports this file.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch((e) => {
    console.error(`orca-flow: ${e.message}`)
    process.exit(1)
  })
}
