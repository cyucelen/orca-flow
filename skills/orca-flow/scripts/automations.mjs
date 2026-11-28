// Orca automations, with their hosts and owners: the shared contract between `orca-flow automations`
// (the coordinator's commands) and the Flow pane (src/ imports this file, like hosts.mjs).
//
// Pure, except `readAutomations` and `automationsCommand`, which only run the `orca(args) => Promise<result>`
// runner they are given (dispatch.mjs's orcaRunner shape). Nothing here prints an endpoint or pairing data.
//
// Facts checked on Orca 1.4.263 and caca (1.4.232), read-only:
// - `orca automations list --json`: result.automations[] {id, name, prompt, agentId, enabled, rrule (RFC 5545
//   or a cron), timezone, nextRunAt, lastRunAt, runContext {projectId, path, repoId}, sourceContext {projectId}}.
// - `orca automations runs --json [--limit n]`: result.runs[] {id, automationId, runNumber, status, trigger
//   ('scheduled' | 'manual', a string on 1.4.263; `trigger.kind` is read too), error, createdAt, startedAt,
//   sessionKind, terminalPaneKey}. `terminalPaneKey` is the run session's pane key as `orca worktree ps` lists it
//   (agents[].paneKey): the one durable link from a run to its session. Only newer Orca fills it (caca: runs >= 187;
//   this Mac: 1 of 51); null on legacy runs. Titles, prompts and worktrees are never a link.
// - `orca project list --json`: result.projects[] {id: 'github:owner/repo' | 'repo:<id>', displayName}.
// - Every automations command takes `--environment <id>` for a paired host.
import { findHost, hostKey, LOCAL_HOST, pairedHosts, PROBE_TIMEOUT_MS, safeReason } from './hosts.mjs'

export const LOCAL = { id: LOCAL_HOST, name: 'this Mac' }
export const RUNS_LIMIT = 20
/**
 * How many of a host's newest runs one read asks for (`runs --limit`, one page, newest first, at most 100). It is
 * three times the 20 the card needs: a run session stays listed until it is closed, long after 20 newer runs
 * started, and its pane key must still be known to take the session out of the chat tree. The poller also keeps
 * the pane keys of earlier reads, so a run falling out of this window keeps its session attached.
 */
export const PANE_RUNS_LIMIT = 60
export const NEEDS_YES = "Removing or creating an automation needs the user's yes: ask them, then pass --user-said-yes."
export const HOSTS_OFF_NOTE = 'Paired hosts is off (Orca Flow Settings → Features): this Mac only.'

// ---------- ownership ----------

const inside = (dir, path) => typeof dir === 'string' && typeof path === 'string' && dir !== '' && (path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`))

/** The project ids an automation names, most specific first. */
const projectIdsOf = (a) => [a?.runContext?.projectId, a?.sourceContext?.projectId, a?.projectId].filter((x) => typeof x === 'string' && x)

/**
 * Pure: the coordinator that owns an automation, by name; null when none does.
 *  1. A coordinator whose `repos` include the display name of the automation's project (`projects`
 *     maps `github:owner/repo` / `repo:<id>` to `displayName`; pass the host's own list first, then this
 *     Mac's: the same project has the same id on both).
 *  2. Else the coordinator whose folder (`dir`) contains runContext.path.
 * A coordinator with empty `repos` ("all projects") never claims by project, and a folder claim needs a
 * `dir`. When several match, the first by name wins (the order the sidebar lists them in).
 */
export function ownerOf(automation, coordinators, projects) {
  const byName = [...(coordinators ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const ids = projectIdsOf(automation)
  const names = (projects ?? []).filter((p) => ids.includes(p?.id) && typeof p.displayName === 'string').map((p) => p.displayName.toLowerCase())
  if (names.length) {
    const hit = byName.find((c) => (c.repos ?? []).some((r) => names.includes(String(r).toLowerCase())))
    if (hit) return hit.name
  }
  const path = automation?.runContext?.path
  return byName.find((c) => inside(c.dir, path))?.name ?? null
}

// ---------- schedule in words ----------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const RRULE_DAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }
const CRON_DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
const pad = (n) => String(n).padStart(2, '0')

/** "daily 9 · 15 · 21" for whole hours, "daily 09:30" for one time, with the days in front when not every day. */
function wordsFor({ days, hours, minutes }) {
  const every = days.length === 0 || days.length === 7
  const workdays = days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
  const dayWords = every ? 'daily' : workdays ? 'weekdays' : [...days].sort((a, b) => a - b).map((d) => DAYS[d]).join(' · ')
  const times = hours.flatMap((h) => minutes.map((m) => ({ h, m })))
  const clock =
    times.length > 1 && times.every((t) => t.m === 0)
      ? times.map((t) => t.h).join(' · ')
      : times.map((t) => `${pad(t.h)}:${pad(t.m)}`).join(' · ')
  // A weekly rule reads "Mon 03:00"; only "daily" needs its word in front of the whole-hour list.
  return `${dayWords} ${clock}`
}

const ints = (s, max) => {
  const out = String(s).split(',').map((x) => (/^\d+$/.test(x) ? Number(x) : NaN))
  return out.every((n) => Number.isInteger(n) && n >= 0 && n <= max) ? out : null
}

function fromRrule(rule) {
  const parts = Object.fromEntries(rule.replace(/^RRULE:/i, '').split(';').map((kv) => kv.split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k.toUpperCase(), v]))
  const interval = parts.INTERVAL === undefined ? 1 : Number(parts.INTERVAL)
  if (!Number.isInteger(interval) || interval < 1) return null
  if (parts.FREQ === 'HOURLY') return interval === 1 ? 'hourly' : `every ${interval} h`
  if (parts.FREQ === 'MINUTELY') return `every ${interval} min`
  const hours = parts.BYHOUR === undefined ? null : ints(parts.BYHOUR, 23)
  const minutes = parts.BYMINUTE === undefined ? [0] : ints(parts.BYMINUTE, 59)
  if (!hours || !minutes) return null
  if (parts.FREQ === 'DAILY' && interval === 1) return wordsFor({ days: [], hours, minutes })
  if (parts.FREQ === 'WEEKLY' && interval === 1 && parts.BYDAY) {
    const days = parts.BYDAY.split(',').map((d) => RRULE_DAYS[d.replace(/^[+-]?\d*/, '')])
    return days.every((d) => d !== undefined) ? wordsFor({ days, hours, minutes }) : null
  }
  return null
}

function fromCron(expr) {
  const f = expr.trim().split(/\s+/)
  if (f.length !== 5) return null
  const [min, hour, dom, mon, dow] = f
  if (dom !== '*' || mon !== '*') return null
  let m
  if ((m = /^\*\/(\d+)$/.exec(min)) && hour === '*' && dow === '*') return `every ${m[1]} min`
  if (min === '0' && (m = /^\*\/(\d+)$/.exec(hour)) && dow === '*') return `every ${m[1]} h`
  if (min === '0' && hour === '*' && dow === '*') return 'hourly'
  const minutes = ints(min, 59)
  const hours = ints(hour, 23)
  if (!minutes || !hours) return null
  let days = []
  if (dow !== '*') {
    days = dow.split(',').map((d) => (/^\d$/.test(d) ? Number(d) % 7 : CRON_DAYS[d.toLowerCase()]))
    if (days.some((d) => d === undefined)) return null
  }
  return wordsFor({ days, hours, minutes })
}

/** Pure: a schedule in a few words ("daily 9 · 15 · 21", "Mon 03:00", "every 6 h"); the raw string when not understood. */
export function scheduleInWords(rrule, timezone, localTz = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  if (typeof rrule !== 'string' || !rrule.trim()) return 'no schedule'
  const raw = rrule.trim()
  let words = null
  try {
    words = /^(RRULE:)?FREQ=/i.test(raw) ? fromRrule(raw) : fromCron(raw)
  } catch {}
  if (!words) return raw
  return timezone && localTz && timezone !== localTz ? `${words} (${timezone})` : words
}

// ---------- last run ----------

const triggerOf = (r) => (typeof r?.trigger === 'string' ? r.trigger : typeof r?.trigger?.kind === 'string' ? r.trigger.kind : null)
const timeOf = (r) => [r?.startedAt, r?.createdAt, r?.scheduledFor].find((t) => typeof t === 'number') ?? 0

/** Pure: the newest run of an automation as { status, trigger, at, runNumber, error }, or null when it never ran. */
export function lastRunOf(runs, automationId) {
  const mine = (Array.isArray(runs) ? runs : []).filter((r) => r?.automationId === automationId)
  if (!mine.length) return null
  const r = mine.reduce((a, b) => (timeOf(b) > timeOf(a) ? b : a))
  return { status: typeof r.status === 'string' ? r.status : 'unknown', trigger: triggerOf(r), at: timeOf(r) || null, runNumber: typeof r.runNumber === 'number' ? r.runNumber : null, error: r.error ? safeReason(r.error?.message ?? r.error) : null }
}

/** Statuses of a run that went well or is still going: every other status, or an error, is a failure. */
const FINE = ['completed', 'dispatched', 'running', 'queued', 'pending', 'starting']
/**
 * Pure: a last run that did not end well: a status other than completed, dispatched or running (or one still
 * queued), or an error. `skipped_precheck` is not a failure, error or not: a precheck that found nothing to do
 * is normal ("Precheck exited with code 1.").
 */
export const failedRun = (lastRun) => !!lastRun && lastRun.status !== 'skipped_precheck' && lastRun.status !== 'unknown' && lastRun.status !== 'unavailable' && (!FINE.includes(lastRun.status) || !!lastRun.error)

/** Pure: the newest `n` runs of an automation, newest first, each { runNumber, status, trigger, at, error, workspaceId }. */
export function recentRuns(runs, automationId, n = 3) {
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r?.automationId === automationId)
    .sort((a, b) => timeOf(b) - timeOf(a))
    .slice(0, n)
    .map((r) => ({ runNumber: typeof r.runNumber === 'number' ? r.runNumber : null, status: typeof r.status === 'string' ? r.status : 'unknown', trigger: triggerOf(r), at: timeOf(r) || null, error: r.error ? safeReason(r.error?.message ?? r.error) : null, workspaceId: typeof r.workspaceId === 'string' ? r.workspaceId : null }))
}

/**
 * Pure: the runs that name their session's pane, as { automationId, runNumber, status, paneKey, at }. A run
 * without `terminalPaneKey` (a legacy run) proves nothing about any session and is left out.
 */
export function paneRunsOf(runs) {
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => typeof r?.automationId === 'string' && r.automationId && typeof r?.terminalPaneKey === 'string' && r.terminalPaneKey)
    .map((r) => ({ automationId: r.automationId, runNumber: typeof r.runNumber === 'number' ? r.runNumber : null, status: typeof r.status === 'string' ? r.status : 'unknown', paneKey: r.terminalPaneKey, at: timeOf(r) || null }))
}

/** Pure: what happens to a missed run, in a few words ("a missed run catches up once within 12 h"). */
export function missedRunInWords(policy, graceMinutes) {
  const grace = typeof graceMinutes === 'number' && graceMinutes > 0 ? (graceMinutes % 60 === 0 ? `${graceMinutes / 60} h` : `${graceMinutes} min`) : null
  if (policy === 'run_once_within_grace') return grace ? `a missed run catches up once within ${grace}` : 'a missed run catches up once'
  if (policy === 'run_once') return 'a missed run catches up once'
  if (policy === 'skip' || policy === 'skip_missed') return 'a missed run is skipped'
  if (policy === 'run_all') return 'missed runs all catch up'
  return typeof policy === 'string' && policy ? `missed runs: ${policy.replace(/_/g, ' ')}` : ''
}

/** Pure: an automation's name without a leading "<project>: " that names its owner's project (one of its repos, or its name). */
export function displayName(name, owner) {
  const m = /^([^:]+):\s+(.+)$/.exec(String(name ?? ''))
  if (!m || !owner) return String(name ?? '')
  const prefix = m[1].trim().toLowerCase()
  return [...(owner.repos ?? []), owner.name].some((r) => String(r).toLowerCase() === prefix) ? m[2] : String(name)
}

// ---------- reading ----------

/** Runs `fn` over `items`, at most `n` at once. */
async function inPool(items, n, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }))
  return out
}

/** `run` with a timeout per call (PROBE_TIMEOUT_MS), so one slow host never holds the list. */
export function withTimeout(run, ms = PROBE_TIMEOUT_MS) {
  return (args) =>
    new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`no answer from orca ${args.slice(0, 2).join(' ')} within ${Math.round(ms / 100) / 10} s`)), ms)
      Promise.resolve().then(() => run(args)).then((v) => { clearTimeout(timer); res(v) }, (e) => { clearTimeout(timer); rej(e) })
    })
}

export const envArgs = (host) => (host.id === LOCAL_HOST ? [] : ['--environment', host.environmentId])

async function readHost(host, run) {
  const env = envArgs(host)
  try {
    const listed = await run(['automations', 'list', ...env])
    const automations = Array.isArray(listed?.automations) ? listed.automations : []
    // Runs and projects only add detail: without them the list still reads, with the last run unknown.
    const [runs, projects] = await Promise.all([
      run(['automations', 'runs', '--limit', String(PANE_RUNS_LIMIT), ...env]).then((r) => (Array.isArray(r?.runs) ? r.runs : []), () => null),
      run(['project', 'list', ...env]).then((r) => (Array.isArray(r?.projects) ? r.projects : []), () => [])
    ])
    const items = automations.filter((a) => typeof a?.id === 'string').map((a) => ({
      key: hostKey(host.id, a.id),
      id: a.id,
      host: { id: host.id, name: host.name },
      environmentId: host.environmentId ?? null,
      name: typeof a.name === 'string' ? a.name : a.id,
      enabled: a.enabled === true,
      rrule: typeof a.rrule === 'string' ? a.rrule : null,
      timezone: typeof a.timezone === 'string' ? a.timezone : null,
      agentId: typeof a.agentId === 'string' ? a.agentId : null,
      model: typeof a.model === 'string' ? a.model : null,
      promptStart: typeof a.prompt === 'string' ? a.prompt.replace(/\s+/g, ' ').slice(0, 80) : '',
      nextRunAt: typeof a.nextRunAt === 'number' ? a.nextRunAt : null,
      lastRunAt: typeof a.lastRunAt === 'number' ? a.lastRunAt : null,
      lastRun: runs ? lastRunOf(runs, a.id) : null,
      lastRunKnown: runs !== null,
      runs: runs ? recentRuns(runs, a.id, 3) : [],
      missedRunPolicy: typeof a.missedRunPolicy === 'string' ? a.missedRunPolicy : null,
      missedRunGraceMinutes: typeof a.missedRunGraceMinutes === 'number' ? a.missedRunGraceMinutes : null,
      projectId: projectIdsOf(a)[0] ?? null,
      path: a.runContext?.path ?? null,
      runContext: { projectId: a.runContext?.projectId, path: a.runContext?.path },
      sourceContext: a.sourceContext?.projectId ? { projectId: a.sourceContext.projectId } : null,
      owner: null
    }))
    return { host: { id: host.id, name: host.name }, ok: true, items, projects, paneRuns: runs ? paneRunsOf(runs) : null }
  } catch (e) {
    return { host: { id: host.id, name: host.name }, ok: false, error: safeReason(e), items: [], projects: [] }
  }
}

/**
 * Reads the automations of this Mac and of each paired host in `hosts` (pairedHosts() rows), read-only:
 * per host the list plus its last 20 runs and its projects, each call bounded by PROBE_TIMEOUT_MS, at most 2
 * hosts at once. A failing host is an entry with `ok: false` and a `error` line, never a throw. Pass
 * `hosts: []` for this Mac only, and `local: false` to leave this Mac out (one paired host at once). Returns { hosts: [{host, ok, error?, items, projects}], items } where each
 * item is keyed `hostKey(hostId, id)` and carries `host` {id, name}.
 */
export async function readAutomations({ run, hosts = [], timeoutMs = PROBE_TIMEOUT_MS, local = true }) {
  const bounded = withTimeout(run, timeoutMs)
  const perHost = await inPool([...(local ? [{ id: LOCAL_HOST, name: LOCAL.name }] : []), ...hosts], 2, (h) => readHost(h, bounded))
  return { hosts: perHost, items: perHost.flatMap((h) => h.items) }
}

/** Pure: sets each item's `owner` (a coordinator's name or null), looking projects up in its host's list first, then this Mac's. */
export function withOwners(read, coordinators) {
  const local = read.hosts.find((h) => h.host.id === LOCAL_HOST)?.projects ?? []
  const byHost = new Map(read.hosts.map((h) => [h.host.id, h.projects]))
  return read.items.map((it) => ({ ...it, owner: ownerOf(it, coordinators, [...(byHost.get(it.host.id) ?? []), ...local]) }))
}

// ---------- finding one ----------

const stripProject = (name) => name.replace(/^[^:]+:\s+/, '')

/** Pure: the items a typed name or id points at: the id; else the exact name (any case); else the name without its "<project>: " prefix. */
export function matchAutomations(items, query) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return []
  const byId = items.filter((i) => i.id.toLowerCase() === q)
  if (byId.length) return byId
  const exact = items.filter((i) => i.name.toLowerCase() === q)
  if (exact.length) return exact
  return items.filter((i) => stripProject(i.name).toLowerCase() === q)
}

// ---------- formatting ----------

const unit = (ms) => {
  const m = Math.round(Math.abs(ms) / 60_000)
  if (m < 60) return `${Math.max(m, 1)} min`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`
}
export const ago = (t, now) => (t == null ? 'never' : `${unit(now - t)} ago`)
export const inTime = (t, now) => (t == null ? '—' : t <= now ? 'due' : `in ${unit(t - now)}`)

/** Pure: one item as the row `orca-flow automations --json` prints (no prompt beyond 80 chars, no endpoint). */
export function automationRow(it, now) {
  const last = it.lastRun
  return {
    id: it.id,
    name: it.name,
    host: it.host.name,
    hostId: it.host.id,
    owner: it.owner,
    enabled: it.enabled,
    schedule: scheduleInWords(it.rrule, it.timezone),
    agent: it.agentId,
    lastRun: last ? { status: last.status, trigger: last.trigger, at: last.at, ago: ago(last.at, now), error: last.error } : it.lastRunAt != null ? { status: it.lastRunKnown ? 'unknown' : 'unavailable', trigger: null, at: it.lastRunAt, ago: ago(it.lastRunAt, now), error: null } : null,
    nextRunAt: it.nextRunAt,
    next: it.enabled ? inTime(it.nextRunAt, now) : 'off',
    promptStart: it.promptStart
  }
}

const lastWords = (r) => (r ? (['unknown', 'unavailable'].includes(r.status) ? `ran ${r.ago}` : `${r.status}${r.trigger === 'manual' ? ' (manual)' : ''} ${r.ago}`) : 'never ran')

/** Pure: the grouped text list. `owners` is the coordinators' names (empty groups are not shown); a coordinator-less group reads "unowned". */
export function formatAutomations(rows, { notes = [], failed = [] } = {}) {
  if (!rows.length && !failed.length) return ['No automations.', ...notes].join('\n')
  const lines = []
  const groups = new Map()
  for (const r of rows) groups.set(r.owner ?? '', [...(groups.get(r.owner ?? '') ?? []), r])
  const order = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a < b ? -1 : 1))
  for (const owner of order) {
    lines.push(`${owner || 'unowned'}:`)
    for (const r of groups.get(owner)) {
      const warn = failedRun(r.lastRun) ? '  ⚠' : ''
      lines.push(`  ${r.name}  [${r.host}]  ${r.enabled ? 'on' : 'off'}  ${r.schedule}  last: ${lastWords(r.lastRun)}  next: ${r.next}${warn}`)
    }
  }
  for (const f of failed) lines.push(`${f.name}: unavailable (${f.error})`)
  return [...lines, ...notes].join('\n')
}

// ---------- the command ----------

/** Flags that a pass-through `--` would never hold: ours, parsed before it. */
const HOST_WORDS = new Set(['local', 'this mac', 'mac'])

/**
 * `orca-flow automations ...`. `args` is parseArgs's output (`_` = ['automations', sub, name]) plus
 * `passthrough` (everything after `--`); `deps`: { orca, probeOrca?, out, err, now, hostsEnabled,
 * coordinators }. Returns the exit code (0, or 1 for a refusal: one line on err, nothing changed).
 */
export async function automationsCommand(args, deps) {
  const out = (s) => deps.out(s)
  const fail = (s) => {
    deps.err(s)
    return 1
  }
  // A boolean flag written before a word ("remove --user-said-yes name") swallowed it as its value: give it back (after the words before it).
  const positional = [...args._.slice(1)]
  const flag = (k) => {
    if (args[k] === undefined) return false
    if (typeof args[k] === 'string') positional.push(args[k])
    return true
  }
  const yes = flag('user-said-yes')
  const json = flag('json')
  const sub = positional[0] && !positional[0].startsWith('-') ? positional.shift() : 'list'
  const target = positional.shift()
  const pass = Array.isArray(args.passthrough) ? args.passthrough : []

  if (!['list', 'run', 'on', 'off', 'edit', 'remove', 'create'].includes(sub)) return fail('usage: orca-flow automations [list|run|on|off|edit|remove|create] [<name|id>] [--host <host>] [--coordinator <name>] [--json]')
  // Removing or creating: refused before anything is read, so nothing can change.
  if ((sub === 'remove' || sub === 'create') && !yes) return fail(NEEDS_YES)
  const needsTarget = ['run', 'on', 'off', 'edit', 'remove'].includes(sub)
  if (needsTarget && !target) return fail(`usage: orca-flow automations ${sub} <name|id> [--host <host>]${sub === 'edit' ? ' -- <orca automations edit flags>' : ''}`)
  if (sub === 'edit' && !pass.length) return fail('usage: orca-flow automations edit <name|id> [--host <host>] -- <orca automations edit flags>')
  if (sub === 'create' && !pass.length) return fail('usage: orca-flow automations create --user-said-yes [--host <host>] -- <orca automations create flags>')

  const run = withTimeout(deps.probeOrca ?? deps.orca)
  const enabled = deps.hostsEnabled === true
  const notes = []
  let paired = []
  if (enabled) {
    try {
      paired = pairedHosts(await run(['environment', 'list']))
    } catch (e) {
      notes.push(`Paired hosts: Orca could not list them (${safeReason(e)}); this Mac only.`)
    }
  } else if (args.host === undefined || args.host === true) {
    notes.push(HOSTS_OFF_NOTE)
  }

  // --host: this Mac, or a paired host by name or id.
  let only = null
  if (args.host !== undefined) {
    const q = args.host === true ? '' : String(args.host)
    if (HOST_WORDS.has(q.toLowerCase()) || q === LOCAL_HOST) only = LOCAL
    else if (!enabled) return fail(`Paired hosts is off (Orca Flow Settings → Features): cannot use --host ${q}; this Mac only.`)
    else {
      const h = findHost(paired, q)
      if (!h) return fail(`No paired host "${q}"${paired.length ? ` (known: ${paired.map((p) => p.name).join(', ')})` : ''}.`)
      only = h
    }
  }
  const readHosts = only ? paired.filter((h) => h.id === only.id) : paired

  if (sub === 'create') {
    const host = only ?? LOCAL
    const created = await (deps.orca ?? deps.probeOrca)(['automations', 'create', ...pass, ...envArgs(host)]).catch((e) => e)
    if (created instanceof Error) return fail(`create on ${host.name}: failed (${safeReason(created)})`)
    const name = created?.automation?.name ?? pass[pass.indexOf('--name') + 1] ?? 'automation'
    out(`${name} on ${host.name}: created`)
    return 0
  }

  const read = await readAutomations({ run: deps.probeOrca ?? deps.orca, hosts: only && only.id === LOCAL_HOST ? [] : readHosts })
  const items = withOwners(read, deps.coordinators ?? []).filter((i) => !only || i.host.id === only.id)
  const failed = read.hosts.filter((h) => !h.ok).map((h) => ({ name: h.host.name, error: h.error }))

  if (sub === 'list') {
    const coordinator = typeof args.coordinator === 'string' ? args.coordinator : null
    const now = deps.now().getTime()
    const rows = items.filter((i) => !coordinator || i.owner === coordinator).map((i) => automationRow(i, now))
    if (json) out(JSON.stringify({ pairedHosts: enabled ? 'on' : 'off', automations: rows, hosts: read.hosts.map((h) => ({ id: h.host.id, name: h.host.name, ok: h.ok, ...(h.ok ? {} : { error: h.error }) })) }, null, 2))
    else out(formatAutomations(rows, { notes, failed }))
    return 0
  }

  const hits = matchAutomations(items, target)
  if (!hits.length) {
    const reasons = failed.length ? ` (could not read: ${failed.map((f) => f.name).join(', ')})` : ''
    return fail(`No automation "${target}"${only ? ` on ${only.name}` : ''}${reasons}.`)
  }
  if (hits.length > 1) {
    const list = hits.map((h) => `  ${h.id}  ${h.name}  on ${h.host.name}`).join('\n')
    return fail(`"${target}" matches ${hits.length} automations; pass --host <host> or the id:\n${list}`)
  }
  const it = hits[0]
  const env = it.host.id === LOCAL_HOST ? [] : ['--environment', it.environmentId]
  const argv = {
    run: ['automations', 'run', it.id],
    on: ['automations', 'edit', it.id, '--enabled'],
    off: ['automations', 'edit', it.id, '--disabled'],
    edit: ['automations', 'edit', it.id, ...pass],
    remove: ['automations', 'remove', it.id]
  }[sub]
  // The change itself is not bounded by the probe timeout: Orca answers when it has applied it.
  try {
    await (deps.orca ?? deps.probeOrca)([...argv, ...env])
  } catch (e) {
    return fail(`${it.name} on ${it.host.name}: ${sub} failed (${safeReason(e)})`)
  }
  const done = { run: 'started a run', on: 'turned on', off: 'turned off', edit: `changed (${pass.filter((p) => p.startsWith('--')).join(' ')})`, remove: 'removed' }[sub]
  out(`${it.name} on ${it.host.name}: ${done}`)
  return 0
}
