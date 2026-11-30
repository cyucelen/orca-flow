// Umbrella leads: a lead linked under another lead, its umbrella.
//
// A lead that needs code changes asks its coordinator for worktrees; the coordinator starts a build
// lead in each and records the asking lead as its umbrella (`orca-flow dispatch --umbrella`). The user
// can also link a lead under another, or unlink it, from the sidebar. The sidebar draws a lead under
// its umbrella (AgentInfo.umbrellaPane), and a build lead sends its progress notes to its umbrella
// (`orca-flow umbrella notify`).
//
// Storage: UMBRELLAS_FILE (~/.orca-flow/umbrellas.json; the skill script uses ORCA_FLOW_DIR):
//
//   { "version": 1,
//     "links": {
//       "<child key>": {
//         "child":    { "dispatch": "ctx_…" | null, "session": "<Orca session>" | null },
//         "umbrella": { "dispatch": "ctx_…" | null, "session": "<Orca session>" | null },
//         "by": "dispatch" | "user" | "cli", "at": "<ISO time linked>", "seen": "<YYYY-MM-DD>" } } }
//
// A lead is named by its Orca dispatch id (every lead a coordinator started has one, also those
// started before umbrellas existed) and, as a fallback, by its Orca session id (a lead resumed in a
// new terminal, or one the user made without a dispatch). The child key is its dispatch id, else
// `session:<id>`. Restore gives a lead a new dispatch: the lead ledger (src/lost-leads.ts, leads.json)
// records the old one's `restoredAs`, and a dispatch is always read forward along that chain. While a
// lead is live, the sidebar rolls its link forward to its current dispatch and session (so a link
// outlives the ledger's 30 days) and dates `seen`.
//
// A link whose umbrella or child is not live resolves to no umbrella; links not seen with both ends
// live for FORGET_AFTER_DAYS are dropped. No lead is its own umbrella, and no chain of umbrellas
// loops: link() refuses both, and resolution drops the newer link of a loop written by hand.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeJsonFile } from './coordinators.ts'
import type { LeadLedger } from './lost-leads.ts'
import type { AgentState, WorkspaceRow } from './protocol.ts'

export const UMBRELLAS_FILE = join(homedir(), '.orca-flow', 'umbrellas.json')
/** The umbrellas file in an Orca Flow data folder (the skill script's ORCA_FLOW_DIR). */
export const umbrellasFile = (dir: string) => join(dir, 'umbrellas.json')
/** Links not seen with both leads live for this long are dropped. */
const FORGET_AFTER_DAYS = 30

/** A lead as the store names it: its Orca dispatch and session; at least one is set. */
export type LeadRef = { dispatch: string | null; session: string | null }
export type UmbrellaLink = { child: LeadRef; umbrella: LeadRef; by: string; at: string; seen: string }
export type Umbrellas = { version: 1; links: Record<string, UmbrellaLink> }

/** A refusal to link: the message is for the user. */
export class UmbrellaError extends Error {}

export const emptyUmbrellas = (): Umbrellas => ({ version: 1, links: {} })

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const refOf = (v: any): LeadRef | null => {
  const ref = { dispatch: str(v?.dispatch), session: str(v?.session) }
  return ref.dispatch || ref.session ? ref : null
}

/** The store, with malformed links left out; an unreadable file is an empty store. */
export function readUmbrellas(path = UMBRELLAS_FILE): Umbrellas {
  let data: any
  try { data = JSON.parse(readFileSync(path, 'utf8')) } catch { return emptyUmbrellas() }
  const links: Record<string, UmbrellaLink> = {}
  for (const [key, l] of Object.entries<any>(data?.links && typeof data.links === 'object' ? data.links : {})) {
    const child = refOf(l?.child)
    const umbrella = refOf(l?.umbrella)
    if (!child || !umbrella) continue
    const at = str(l.at) ?? ''
    links[key] = { child, umbrella, by: str(l.by) ?? 'user', at, seen: str(l.seen) ?? at.slice(0, 10) }
  }
  return { version: 1, links }
}

export function writeUmbrellas(store: Umbrellas, path = UMBRELLAS_FILE): void {
  writeJsonFile(path, store)
}

/**
 * Reads the store, changes it and writes it back in one synchronous step, so the sidebar and the
 * skill script never interleave inside a change. `change` returns null for no change. Returns the
 * store as it is afterwards.
 */
export function updateUmbrellas(path: string, change: (store: Umbrellas) => Umbrellas | null): Umbrellas {
  const before = readUmbrellas(path)
  const next = change(before)
  if (!next || JSON.stringify(next) === JSON.stringify(before)) return before
  writeUmbrellas(next, path)
  return next
}

// ---------- identity ----------

/** The dispatch a lead runs under now: `id` followed along the ledger's restoredAs chain. */
export function currentDispatch(id: string, ledger: LeadLedger): string {
  const seen = new Set<string>()
  let at = id
  while (ledger[at]?.restoredAs && !seen.has(at)) { seen.add(at); at = ledger[at].restoredAs! }
  return at
}

/** The ref with its dispatch moved forward to the current one. */
export const canonical = (ref: LeadRef, ledger: LeadLedger): LeadRef => ({ dispatch: ref.dispatch ? currentDispatch(ref.dispatch, ledger) : null, session: ref.session })

export const keyOf = (ref: LeadRef): string => ref.dispatch ?? `session:${ref.session}`

/** Whether two refs name the same lead: the same current dispatch, or the same Orca session. */
export function sameLead(a: LeadRef, b: LeadRef, ledger: LeadLedger): boolean {
  if (a.dispatch && b.dispatch && currentDispatch(a.dispatch, ledger) === currentDispatch(b.dispatch, ledger)) return true
  return Boolean(a.session && b.session && a.session === b.session)
}

/** The link that puts `child` under an umbrella, with its key; null when it has none. */
export function linkOf(store: Umbrellas, child: LeadRef, ledger: LeadLedger): [string, UmbrellaLink] | null {
  return Object.entries(store.links).find(([, l]) => sameLead(l.child, child, ledger)) ?? null
}

/** The links whose umbrella is `umbrella`: its builds, oldest first. */
export function buildsOf(store: Umbrellas, umbrella: LeadRef, ledger: LeadLedger): UmbrellaLink[] {
  return Object.values(store.links).filter((l) => sameLead(l.umbrella, umbrella, ledger)).sort((a, b) => a.at.localeCompare(b.at))
}

/** The umbrellas above `ref`, nearest first; stops at a loop. */
export function umbrellasAbove(store: Umbrellas, ref: LeadRef, ledger: LeadLedger): LeadRef[] {
  const out: LeadRef[] = []
  let at: LeadRef | undefined = ref
  for (let i = 0; at && i < 100; i++) {
    const up: LeadRef | undefined = linkOf(store, at, ledger)?.[1].umbrella
    if (!up || sameLead(up, ref, ledger) || out.some((r) => sameLead(r, up, ledger))) break
    out.push(up)
    at = up
  }
  return out
}

// ---------- link and unlink ----------

const named = (ref: LeadRef) => ref.dispatch ?? `session ${ref.session}`

/**
 * Pure: the store with `child` under `umbrella` (replacing the umbrella it had). Refuses a lead under
 * itself, and `child` under a lead that is already under `child` (directly or further down).
 */
export function link(store: Umbrellas, child: LeadRef, umbrella: LeadRef, ctx: { ledger: LeadLedger; by: string; now: Date }): Umbrellas {
  if (!child.dispatch && !child.session) throw new UmbrellaError('The lead to link has no dispatch or Orca session to remember it by.')
  if (!umbrella.dispatch && !umbrella.session) throw new UmbrellaError('The umbrella has no dispatch or Orca session to remember it by.')
  const c = canonical(child, ctx.ledger)
  const u = canonical(umbrella, ctx.ledger)
  if (sameLead(c, u, ctx.ledger)) throw new UmbrellaError('A lead cannot be its own umbrella.')
  if (umbrellasAbove(store, u, ctx.ledger).some((r) => sameLead(r, c, ctx.ledger))) {
    throw new UmbrellaError(`${named(u)} is already under ${named(c)}: linking ${named(c)} under it would make a loop. Unlink one first.`)
  }
  const links = Object.fromEntries(Object.entries(store.links).filter(([, l]) => !sameLead(l.child, c, ctx.ledger)))
  const at = ctx.now.toISOString()
  links[keyOf(c)] = { child: c, umbrella: u, by: ctx.by, at, seen: at.slice(0, 10) }
  return { version: 1, links }
}

/** Pure: the store without `child`'s link, and that link (null when it had none). */
export function unlink(store: Umbrellas, child: LeadRef, ledger: LeadLedger): { store: Umbrellas; removed: UmbrellaLink | null } {
  const hit = linkOf(store, child, ledger)
  if (!hit) return { store, removed: null }
  const links = { ...store.links }
  delete links[hit[0]]
  return { store: { version: 1, links }, removed: hit[1] }
}

// ---------- live leads ----------

/** A live agent as links are matched against it: its pane, its dispatch (lineage) and Orca session. */
export type LiveLead = { pane: string; dispatch: string | null; session: string | null }

/** Every live agent in the rows (a lead or not: the store says which are leads). */
export function liveLeadsOf(rows: WorkspaceRow[], dispatchIdOf: Map<string, string> | undefined): LiveLead[] {
  return rows.flatMap((r) => r.agents.filter((a) => a.live !== false).map((a) => ({ pane: a.paneKey, dispatch: dispatchIdOf?.get(a.paneKey) ?? null, session: a.orcaSession })))
}

/** The live agent `ref` names: by its current dispatch first, else by its Orca session; null when none is live. */
export function liveLeadOf(ref: LeadRef, live: LiveLead[], ledger: LeadLedger): LiveLead | null {
  if (ref.dispatch) {
    const cur = currentDispatch(ref.dispatch, ledger)
    const hit = live.find((l) => l.dispatch && currentDispatch(l.dispatch, ledger) === cur)
    if (hit) return hit
  }
  return (ref.session && live.find((l) => l.session === ref.session)) || null
}

/** A live agent's ref, by its pane; null when the pane is not live or has neither a dispatch nor a session. */
export function refOfPane(pane: string, rows: WorkspaceRow[], dispatchIdOf: Map<string, string> | undefined): LeadRef | null {
  const l = liveLeadsOf(rows, dispatchIdOf).find((x) => x.pane === pane)
  return l && (l.dispatch || l.session) ? { dispatch: l.dispatch, session: l.session } : null
}

/**
 * Pure: each live child's live umbrella, pane to pane. Links whose umbrella or child is not live are
 * left out; so is the newer link of a loop (only a hand-edited file holds one).
 */
export function umbrellaPanes(store: Umbrellas, live: LiveLead[], ledger: LeadLedger): Map<string, string> {
  const out = new Map<string, string>()
  const loops = (child: string, up: string) => {
    for (let at: string | undefined = up, i = 0; at && i < 100; at = out.get(at), i++) if (at === child) return true
    return false
  }
  for (const l of Object.values(store.links).sort((a, b) => a.at.localeCompare(b.at))) {
    const c = liveLeadOf(l.child, live, ledger)?.pane
    const u = liveLeadOf(l.umbrella, live, ledger)?.pane
    if (!c || !u || c === u || out.has(c) || loops(c, u)) continue
    out.set(c, u)
  }
  return out
}

/** Rows whose agents carry `umbrellaPane`, the pane of their live umbrella (absent when none). */
export function withUmbrellas(rows: WorkspaceRow[], store: Umbrellas, dispatchIdOf: Map<string, string> | undefined, ledger: LeadLedger): WorkspaceRow[] {
  if (!Object.keys(store.links).length) return rows
  const panes = umbrellaPanes(store, liveLeadsOf(rows, dispatchIdOf), ledger)
  if (!panes.size) return rows
  return rows.map((row) => row.agents.some((a) => panes.has(a.paneKey))
    ? { ...row, agents: row.agents.map((a) => (panes.has(a.paneKey) ? { ...a, umbrellaPane: panes.get(a.paneKey)! } : a)) }
    : row)
}

/**
 * Pure: the store after a sidebar refresh, or null when nothing changed. Each end moves to its live
 * agent's current dispatch and session (a Restore, or a follow-up its coordinator mailed it), else
 * forward along the ledger; `seen` is today when both ends are live; links not seen for
 * FORGET_AFTER_DAYS go. Call it only with a loaded lineage (`live` carries dispatches).
 */
export function refreshUmbrellas(store: Umbrellas, live: LiveLead[], ledger: LeadLedger, today = new Date().toISOString().slice(0, 10)): Umbrellas | null {
  const cutoff = new Date(Date.parse(today) - FORGET_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10)
  const forward = (ref: LeadRef): { ref: LeadRef; live: boolean } => {
    const c = canonical(ref, ledger)
    const l = liveLeadOf(c, live, ledger)
    return l ? { ref: { dispatch: l.dispatch ? currentDispatch(l.dispatch, ledger) : c.dispatch, session: l.session ?? c.session }, live: true } : { ref: c, live: false }
  }
  const links: Record<string, UmbrellaLink> = {}
  for (const l of Object.values(store.links).sort((a, b) => a.at.localeCompare(b.at))) {
    const child = forward(l.child)
    const umbrella = forward(l.umbrella)
    const seen = child.live && umbrella.live && today > l.seen ? today : l.seen
    if (seen < cutoff) continue
    // One link per child: a newer one for the same lead replaces an older.
    for (const [k, o] of Object.entries(links)) if (sameLead(o.child, child.ref, ledger)) delete links[k]
    links[keyOf(child.ref)] = { ...l, child: child.ref, umbrella: umbrella.ref, seen }
  }
  const next: Umbrellas = { version: 1, links }
  return JSON.stringify(next) === JSON.stringify(store) ? null : next
}

// ---------- the sidebar's link and unlink ----------

type PaneCtx = { rows: WorkspaceRow[]; dispatchIdOf: Map<string, string> | undefined; ledger: LeadLedger; now?: Date }

/** Links the live lead in `childPane` under the live lead in `umbrellaPane` (the sidebar's menu). */
export function linkPanes(path: string, childPane: string, umbrellaPane: string, ctx: PaneCtx): { ok: true } | { ok: false; error: string } {
  const child = refOfPane(childPane, ctx.rows, ctx.dispatchIdOf)
  const umbrella = refOfPane(umbrellaPane, ctx.rows, ctx.dispatchIdOf)
  if (!child) return { ok: false, error: 'That lead is not open, or Orca has no dispatch or session for it yet. Nothing was linked.' }
  if (!umbrella) return { ok: false, error: 'The umbrella lead is not open, or Orca has no dispatch or session for it yet. Nothing was linked.' }
  try {
    updateUmbrellas(path, (s) => link(s, child, umbrella, { ledger: ctx.ledger, by: 'user', now: ctx.now ?? new Date() }))
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** Unlinks the live lead in `childPane` from its umbrella; ok when it had none. */
export function unlinkPane(path: string, childPane: string, ctx: Omit<PaneCtx, 'now'>): { ok: true; removed: boolean } | { ok: false; error: string } {
  const child = refOfPane(childPane, ctx.rows, ctx.dispatchIdOf)
  if (!child) return { ok: false, error: 'That lead is not open, or Orca has no dispatch or session for it yet. Nothing was changed.' }
  let removed = false
  updateUmbrellas(path, (s) => { const r = unlink(s, child, ctx.ledger); removed = Boolean(r.removed); return r.removed ? r.store : null })
  return { ok: true, removed }
}

// ---------- describing a lead (orca-flow umbrella show) ----------

export type LeadView = {
  dispatch: string | null
  title: string
  /** Its agent's state while open; `closed` when no agent of it is open. */
  state: AgentState | 'closed'
  pane: string | null
  worktree: string | null
  pr: WorkspaceRow['pr']
}

/** What `ref` looks like now: from its open agent and worktree, else from the lead ledger. */
export function describeLead(ref: LeadRef, rows: WorkspaceRow[], dispatchIdOf: Map<string, string> | undefined, ledger: LeadLedger): LeadView {
  const dispatch = ref.dispatch ? currentDispatch(ref.dispatch, ledger) : null
  const live = liveLeadOf(ref, liveLeadsOf(rows, dispatchIdOf), ledger)
  const row = live ? rows.find((r) => r.agents.some((a) => a.paneKey === live.pane)) : undefined
  const agent = row?.agents.find((a) => a.paneKey === live?.pane)
  if (row && agent) return { dispatch: live?.dispatch ?? dispatch, title: agent.title, state: agent.state, pane: agent.paneKey, worktree: `${row.repo}/${row.name}`, pr: row.pr }
  const kept = (dispatch && ledger[dispatch]) || (ref.dispatch && ledger[ref.dispatch]) || Object.values(ledger).find((e) => ref.session && e.orcaSession === ref.session) || null
  return { dispatch, title: kept?.title || dispatch || `session ${ref.session}`, state: 'closed', pane: null, worktree: kept?.path ? kept.path.split('/').filter(Boolean).slice(-2).join('/') : null, pr: null }
}
