// orca-flow umbrella link|unlink|show|notify: leads linked under another lead, their umbrella.
// The store and its rules are src/umbrella.ts (shared with the sidebar; Node strips its types):
// <data>/umbrellas.json, read with the lead ledger <data>/leads.json so a link follows a lead through
// Restore. orca-flow.mjs wires the real Orca CLI in; tests pass fakes (`deps`):
//   { dir, orca(args) → result, lineage() → Lineage, rows() → WorkspaceRow[], env, out(text), now() }
// `lineage` and `rows` are read only when a command needs them, at most once.
//
// A lead is named by a selector: its dispatch id (ctx_…), task id (task_…), terminal handle (term_…),
// `pane:<key>`, `session:<Orca session id>`, or `current` (the lead whose terminal runs this).
import { join } from 'node:path'

const umbrella = await import(new URL('../../../src/umbrella.ts', import.meta.url).href)
const { readLeads } = await import(new URL('../../../src/lost-leads.ts', import.meta.url).href)

export class UmbrellaUsage extends Error {}

const USAGE = 'usage: orca-flow umbrella link <lead> --under <umbrella lead> | unlink <lead> | show [<lead>] [--json] | notify --subject "<text>" --body "<text>"'

export const ledgerOf = (dir) => readLeads(join(dir, 'leads.json'))
const storePath = (dir) => umbrella.umbrellasFile(dir)

/** Each of `lineage` and `rows` read once per command. */
function cached(deps) {
  let lineage
  let rows
  return {
    lineage: () => (lineage ??= Promise.resolve(deps.lineage ? deps.lineage() : null).then((l) => l ?? { paneOf: new Map(), dispatchIdOf: new Map(), attemptOf: new Map() })),
    rows: () => (rows ??= Promise.resolve(deps.rows ? deps.rows() : []).then((r) => r ?? []))
  }
}

const sessionOfPane = (rows, pane) => rows.flatMap((r) => r.agents).find((a) => a.paneKey === pane)?.orcaSession ?? null

/** The ref of the agent in `pane`: its dispatch from the lineage, its Orca session from the rows. */
async function refOfPane(pane, io) {
  const [lineage, rows] = await Promise.all([io.lineage(), io.rows()])
  return { dispatch: lineage.dispatchIdOf?.get(pane) ?? null, session: sessionOfPane(rows, pane) }
}

/** This terminal's pane: Orca's pane variables, else its terminal handle through the lineage. */
async function ownPane(env, io) {
  const pane = env.ORCA_AGENT_PANE || env.ORCA_PANE_KEY
  if (pane) return pane
  const handle = env.ORCA_TERMINAL_HANDLE
  return handle ? ((await io.lineage()).paneOf?.get(handle) ?? null) : null
}

/**
 * The LeadRef a selector names. A dispatch id or session needs no lookup; the others are read from
 * Orca's lineage (and the worktree rows for the session). Throws UmbrellaUsage when it names no lead.
 */
export async function resolveLead(selector, deps, io = cached(deps)) {
  if (typeof selector !== 'string' || !selector) throw new UmbrellaUsage(`name a lead: its dispatch id (ctx_…), task id, terminal handle, pane:<key>, session:<id> or current. ${USAGE}`)
  if (/^ctx_/.test(selector)) return { dispatch: selector, session: null }
  if (selector.startsWith('session:')) return { dispatch: null, session: selector.slice(8) || null }
  let pane = null
  if (selector === 'current') {
    pane = await ownPane(deps.env ?? {}, io)
    if (!pane) throw new UmbrellaUsage('Orca names no terminal here: run this from a lead\'s own terminal in Orca, or name the lead.')
  } else if (selector.startsWith('pane:')) pane = selector.slice(5)
  else if (/^term_/.test(selector)) pane = (await io.lineage()).paneOf?.get(selector) ?? null
  else if (/^task_/.test(selector)) {
    const lineage = await io.lineage()
    const hit = [...(lineage.attemptOf ?? new Map())].find(([, a]) => a.taskId === selector)
    if (hit) return { dispatch: hit[1].dispatchId, session: sessionOfPane(await io.rows(), hit[0]) }
    throw new UmbrellaUsage(`No open lead runs task ${selector}: pass its dispatch id (ctx_…) instead.`)
  } else throw new UmbrellaUsage(`"${selector}" names no lead: use its dispatch id (ctx_…), task id (task_…), terminal handle (term_…), pane:<key>, session:<id> or current.`)
  if (!pane) throw new UmbrellaUsage(`No open terminal ${selector}: pass the lead's dispatch id (ctx_…) instead.`)
  const ref = await refOfPane(pane, io)
  if (!ref.dispatch && !ref.session) throw new UmbrellaUsage(`Orca has no dispatch or session for ${selector === 'current' ? 'this terminal' : selector} yet: pass the lead's dispatch id (ctx_…).`)
  return ref
}

/**
 * Records `childDispatch` under `umbrellaRef` (dispatch --umbrella, once the start is confirmed).
 * Returns the line to print; a failure to save is reported, never thrown: the lead runs either way.
 */
export function recordUmbrella(dir, childDispatch, umbrellaRef, now) {
  if (!childDispatch) return 'umbrella: not linked: Orca gave no dispatch id for the new lead. Link it with `orca-flow umbrella link <its dispatch id> --under ' + (umbrellaRef.dispatch ?? `session:${umbrellaRef.session}`) + '`.'
  try {
    umbrella.updateUmbrellas(storePath(dir), (s) => umbrella.link(s, { dispatch: childDispatch, session: null }, umbrellaRef, { ledger: ledgerOf(dir), by: 'dispatch', now }))
    return `umbrella: ${childDispatch} is linked under ${umbrellaRef.dispatch ?? `session ${umbrellaRef.session}`}`
  } catch (e) {
    return `umbrella: not linked (${e.message})`
  }
}

const named = (v) => `${v.title}${v.dispatch ? ` (${v.dispatch})` : ''}`
const prText = (pr) => (pr ? `PR #${pr.number} ${pr.state}${pr.checks ? `, checks ${pr.checks}` : ''}` : 'no PR')
const viewLine = (v) => `${named(v)} · ${v.state === 'closed' ? 'not open' : v.state}${v.worktree ? ` · ${v.worktree}` : ''} · ${prText(v.pr)}`

/** `orca-flow umbrella ...`. Returns the exit code. */
export async function umbrellaCommand(args, deps) {
  const [, sub, target] = args._
  const io = cached(deps)
  const path = storePath(deps.dir)
  const now = deps.now ? deps.now() : new Date()
  switch (sub) {
    case 'link': {
      if (!target || typeof args.under !== 'string') throw new UmbrellaUsage(`usage: orca-flow umbrella link <lead> --under <umbrella lead>`)
      const [child, under] = [await resolveLead(target, deps, io), await resolveLead(args.under, deps, io)]
      try {
        umbrella.updateUmbrellas(path, (s) => umbrella.link(s, child, under, { ledger: ledgerOf(deps.dir), by: 'cli', now }))
      } catch (e) {
        if (e instanceof umbrella.UmbrellaError) throw new UmbrellaUsage(`Not linked: ${e.message}`)
        throw e
      }
      deps.out(`Linked ${target} under ${args.under}. The sidebar draws it under that lead, and its progress notes go there (orca-flow umbrella notify).`)
      return 0
    }
    case 'unlink': {
      if (!target) throw new UmbrellaUsage('usage: orca-flow umbrella unlink <lead>')
      const child = await resolveLead(target, deps, io)
      let removed = null
      umbrella.updateUmbrellas(path, (s) => {
        const r = umbrella.unlink(s, child, ledgerOf(deps.dir))
        removed = r.removed
        return r.removed ? r.store : null
      })
      deps.out(removed ? `Unlinked ${target}: it shows under its coordinator again.` : `${target} has no umbrella; nothing changed.`)
      return 0
    }
    case 'show': {
      const me = await resolveLead(target ?? 'current', deps, io)
      const ledger = ledgerOf(deps.dir)
      const store = umbrella.readUmbrellas(path)
      const [lineage, rows] = await Promise.all([io.lineage(), io.rows()])
      const view = (ref) => umbrella.describeLead(ref, rows, lineage.dispatchIdOf, ledger)
      const up = umbrella.linkOf(store, me, ledger)?.[1].umbrella ?? null
      const shown = { lead: view(me), umbrella: up ? view(up) : null, builds: umbrella.buildsOf(store, me, ledger).map((l) => view(l.child)) }
      if (args.json) {
        deps.out(JSON.stringify(shown, null, 2))
        return 0
      }
      const lines = [`${named(shown.lead)}`]
      lines.push(shown.umbrella ? `Umbrella: ${viewLine(shown.umbrella)}` : 'Umbrella: none (progress notes go to your coordinator)')
      lines.push(shown.builds.length ? `Builds (${shown.builds.length}):` : 'Builds: none')
      for (const b of shown.builds) lines.push(`  ${viewLine(b)}`)
      deps.out(lines.join('\n'))
      return 0
    }
    case 'notify': {
      if (typeof args.subject !== 'string' || !args.subject.trim()) throw new UmbrellaUsage('usage: orca-flow umbrella notify --subject "<text>" --body "<text>"')
      const from = deps.env?.ORCA_TERMINAL_HANDLE
      if (!from) throw new UmbrellaUsage('Orca names no terminal here: run notify from the build lead\'s own terminal in Orca.')
      const me = await resolveLead('current', deps, io)
      const target = notifyTarget(umbrella.readUmbrellas(path), me, ledgerOf(deps.dir))
      if (!target.ok) throw new UmbrellaUsage(target.error)
      const receipt = await deps.orca(['orchestration', 'send', '--from', from, '--to', `dispatch:${target.dispatch}`, '--type', 'status', '--subject', args.subject, '--body', typeof args.body === 'string' ? args.body : ''])
      deps.out(`Sent to your umbrella (dispatch ${target.dispatch})${receipt?.delivery ? `: ${receipt.delivery}` : ''}.`)
      return 0
    }
    default:
      throw new UmbrellaUsage(USAGE)
  }
}

/**
 * Pure: the dispatch a build lead's progress note goes to: its umbrella's current dispatch (after
 * any Restore). Mail to a closed umbrella's dispatch reopens it, so no live check is made here.
 */
export function notifyTarget(store, me, ledger) {
  const hit = umbrella.linkOf(store, me, ledger)
  if (!hit) return { ok: false, error: 'You have no umbrella: send progress notes to your coordinator as usual (roles/lead.md, Finishing the workstream).' }
  const up = hit[1].umbrella
  if (!up.dispatch) return { ok: false, error: `Your umbrella (session ${up.session}) has no Orca dispatch to mail: tell the user in your own chat instead.` }
  return { ok: true, dispatch: umbrella.currentDispatch(up.dispatch, ledger) }
}
