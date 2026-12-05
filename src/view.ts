import { coordinatorHandover } from './handover-providers.ts'
import { askKey } from './coordinator-sessions.ts'
// The panel as pure functions: a snapshot and the UI state in, HTML out. No DOM, so it is tested
// in Node; src/panel/app.ts only wires clicks and redraws.
//
// Layout (agreed in the mockup): a one-row cockpit; Up next as collapsible briefings, the first
// open (what it is about, the ask at a glance, one button to jump); then the coordinators tree.
// Characters carry everything: color = project, shape = role, face = state.
import { approvalSummary } from './approval.ts'
import type { LostLeadRow } from './lost-leads.ts'
import type { AgentInfo, AutomationPane, AutomationView, Bot, Capacity, CockpitStats, Coordinator, HostView, LinearData, LinearIssue, LookShape, Look, LostLead, SkillReloadEntry, Snapshot, StartedGroup, UpdateState, WakeOutcome, WorkspaceRow } from './protocol.ts'
import { AGY_WAITING_TIP, CODEX_WAITING_TIP, RELOAD_TIP, visibleReload } from './skill-reload.ts'
import { mixedProviders, providerBadge, providerMark, providerOf } from './providers.ts'
import { PROVIDER_LOGOS } from './provider-logos.ts'
import { asksYou, byUrgency, canRemove, claimsAsk, holdsWorkstream, laterAsk, leadInWorktree, monitoring, waitingQueue, worktreeLead } from './rank.ts'
import { BEAMS, capGlyph, headLines, nodeX, rowLines, trunkX, type NodeState } from './lines.ts'
import { goalsHead, goalsRows, nextButton, type GoalView } from './goals-view.ts'
import { ARROW } from './icons.ts'
import { DEFAULT_DISPLAY, FILTER_NAME, FILTERS, isDefaultDisplay, issueLink, LINEAR_MARK, linkRows, priorityIcon, rowsByIssue, STATE_NAME, statusIcon, teamsOf, viewOf, type Display, type LinearFilter, type LinearGroup } from './linear.ts'

export type UiState = {
  /** Up-next items the person opened, and ones they closed (the first is open by default). */
  opened: Set<string>
  closed: Set<string>
  /** Coordinator groups folded away, and the Linear section's opened folds (its more rows and hidden states). */
  folded: Set<string>
  unfolded: Set<string>
  /** The "Sleeping coordinators" line is open (kept in plugin storage under SLEEPING_OPEN_KEY); closed by default. */
  sleepingOpen: boolean
  query: string
  now: number
  /** The opened cockpit: its stats ('loading' while Orca's memory report runs), the action awaiting
   *  Yes/No, and the last action's result. */
  cockpitOpen: boolean
  stats: CockpitStats | null
  statsLoading: boolean
  confirming: string | null
  /** The confirmed action still running. */
  pending: string | null
  /** A row's inline action status: running, done, or failed (keyed like data-menu). */
  status: Map<string, RowStatus>
  notice: { key: string; text: string; ok: boolean } | null
  /** The chart color each memory consumer wears, kept between refreshes (see colorSlots). */
  colors: Map<string, number>
  /** The Linear section: folded to its header, and which issues it shows. */
  linearFolded: boolean
  linearFilter: LinearFilter
  /** Its display options (grouping, order, states shown, projects), and the groups folded ("<group by>:<key>"). */
  linearDisplay: Display
  linearGroupFolds: Set<string>
  /** The Bots section folded to its header (kept in plugin storage under BOTS_UI_KEY). */
  botsFolded: boolean
  /** The Up next section folded to its header (kept in plugin storage under UP_NEXT_UI_KEY); open by default. */
  upNextFolded: boolean
  /** The Goals section: folded to its header, done goals shown, and the goal whose card is open (see goals-view.ts). */
  goalsFolded: boolean
  goalOpen: string | null
  /** Goals whose Next step this panel is sending to a coordinator (their button shows Assigning…). */
  goalAssigning?: Set<string>
  /** Terminals Jump to agent found dead; their goals offer Assign to coordinator instead. */
  goalGone?: Set<string>
  /** Set by render from the snapshot: each pane's skill reload still worth a mark on its row. */
  reloads?: Map<string, SkillReloadEntry>
  /** The Hosts card under the top bar, opened by the host chip (only while a host is paired). */
  hostsOpen?: boolean
  /** The automation whose card is open under its row (its key), or none. */
  automationOpen?: string | null
}

export const emptyUi = (): UiState => ({
  opened: new Set(), closed: new Set(), folded: new Set(), unfolded: new Set(), sleepingOpen: false, query: '', now: Date.now(),
  cockpitOpen: false, stats: null, statsLoading: false, confirming: null, pending: null, notice: null, status: new Map(), colors: new Map(),
  linearFolded: false, linearFilter: 'mine', linearDisplay: DEFAULT_DISPLAY, linearGroupFolds: new Set(), botsFolded: false, upNextFolded: false, goalsFolded: false, goalOpen: null, goalAssigning: new Set(), goalGone: new Set()
})

// ---------- small helpers ----------

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const WORD = { P0: 'now', P1: 'today', P2: 'soon', P3: 'someday' } as const

export function ago(ms: number | null, now: number): string {
  if (!ms) return ''
  const m = Math.max(0, Math.round((now - ms) / 60_000))
  return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

// ---------- characters ----------

export type Face = 'working' | 'monitoring' | 'asks' | 'done' | 'failed' | 'idle' | 'queued'
export type Shape = 'solo' | 'lead' | 'worker' | 'bot' | LookShape

const PALETTE = ['#5b8def', '#e0a04a', '#4cb782', '#b07cf0', '#e06c8a', '#4fbfc8', '#c9b458', '#7c8cff', '#e07b4f', '#8fbf5a']
/** A stable color per project name. */
export function colorOf(project: string): string {
  let h = 0
  for (const ch of project) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}
const NEUTRAL = '#a6a6b0'

/**
 * An SVG character. An asking one wears the badge of what it asks (`ask`, a question by default).
 * Without `spinner`, a working or monitoring one leaves out its spinning badge (the tree's ring
 * shows it instead) but keeps the badge's frame, so the body stays the same size.
 */
export function character(color: string, shape: Shape, face: Face, size = 16, badge = true, ask: AskKind = 'question', spinner = true): string {
  const s = size, ink = '#141416', sw = Math.max(1, s * 0.07)
  const queued = face === 'queued'
  const paint = queued ? `fill="none" stroke="${color}" stroke-width="${Math.max(1, s * 0.06)}" stroke-dasharray="${s * 0.12} ${s * 0.09}"` : `fill="${color}"`
  const body =
    shape === 'lead'
      ? `<rect x="${s * 0.06}" y="${s * 0.14}" width="${s * 0.88}" height="${s * 0.8}" rx="${s * 0.2}" ${paint}/>${queued ? '' : `<path d="M${s * 0.3} ${s * 0.16} l${s * 0.1} -${s * 0.12} l${s * 0.1} ${s * 0.1} l${s * 0.1} -${s * 0.1} l${s * 0.1} ${s * 0.12}" fill="${color}"/>`}`
      : shape === 'bot'
        // An Orca bot: a rounded head with an antenna.
        ? `<rect x="${s * 0.08}" y="${s * 0.26}" width="${s * 0.84}" height="${s * 0.68}" rx="${s * 0.22}" ${paint}/>${queued ? '' : `<path d="M${s / 2} ${s * 0.27} V${s * 0.1}" stroke="${color}" stroke-width="${s * 0.08}" stroke-linecap="round"/><circle cx="${s / 2}" cy="${s * 0.09}" r="${s * 0.08}" fill="${color}"/>`}`
      : shape === 'worker'
        ? `<circle cx="${s / 2}" cy="${s * 0.55}" r="${s * 0.38}" ${paint}/>`
        : shape === 'pentagon'
          ? `<path d="M${s / 2} ${s * 0.04} L${s * 0.95} ${s * 0.4} L${s * 0.78} ${s * 0.95} L${s * 0.22} ${s * 0.95} L${s * 0.05} ${s * 0.4} Z" ${paint}/>`
          : shape === 'hex'
            ? `<path d="M${s * 0.27} ${s * 0.08} H${s * 0.73} L${s * 0.96} ${s * 0.5} L${s * 0.73} ${s * 0.92} H${s * 0.27} L${s * 0.04} ${s * 0.5} Z" ${paint}/>`
            : shape === 'shield'
              ? `<path d="M${s * 0.1} ${s * 0.12} Q${s / 2} ${s * 0.02} ${s * 0.9} ${s * 0.12} V${s * 0.5} Q${s * 0.9} ${s * 0.82} ${s / 2} ${s * 0.97} Q${s * 0.1} ${s * 0.82} ${s * 0.1} ${s * 0.5} Z" ${paint}/>`
          : `<rect x="${s * 0.08}" y="${s * 0.1}" width="${s * 0.84}" height="${s * 0.84}" rx="${s * 0.42}" ${paint}/>`
  const eye = (x: number, y: number, r = 0.07) => `<circle cx="${s * x}" cy="${s * y}" r="${s * r}" fill="${queued ? color : ink}"/>`
  const line = (d: string) => `<path d="${d}" stroke="${ink}" stroke-width="${sw}" fill="none" stroke-linecap="round"/>`
  const faces: Record<Face, string> = {
    working: eye(0.4, 0.52) + eye(0.64, 0.52) + line(`M${s * 0.44} ${s * 0.7} h${s * 0.14}`),
    monitoring: eye(0.42, 0.4) + eye(0.66, 0.4) + line(`M${s * 0.42} ${s * 0.66} h${s * 0.14}`),
    asks: eye(0.37, 0.46, 0.09) + eye(0.61, 0.46, 0.09) + `<circle cx="${s * 0.49}" cy="${s * 0.68}" r="${s * 0.06}" fill="${ink}"/>`,
    done:
      line(`M${s * 0.3} ${s * 0.5} q${s * 0.07} -${s * 0.09} ${s * 0.14} 0`) +
      line(`M${s * 0.55} ${s * 0.5} q${s * 0.07} -${s * 0.09} ${s * 0.14} 0`) +
      line(`M${s * 0.38} ${s * 0.64} q${s * 0.12} ${s * 0.1} ${s * 0.24} 0`),
    failed:
      line(`M${s * 0.31} ${s * 0.41} l${s * 0.12} ${s * 0.12} M${s * 0.43} ${s * 0.41} l-${s * 0.12} ${s * 0.12}`) +
      line(`M${s * 0.56} ${s * 0.41} l${s * 0.12} ${s * 0.12} M${s * 0.68} ${s * 0.41} l-${s * 0.12} ${s * 0.12}`) +
      line(`M${s * 0.4} ${s * 0.7} h${s * 0.2}`),
    idle: line(`M${s * 0.31} ${s * 0.5} h${s * 0.12}`) + line(`M${s * 0.56} ${s * 0.5} h${s * 0.12}`),
    queued: eye(0.38, 0.5, 0.055) + eye(0.62, 0.5, 0.055)
  }
  // The raised hand reaches outside the body, so the drawing gets room on the right and top.
  const hand = face === 'asks' ? `<path d="M${s * 0.84} ${s * 0.52} L${s * 1.02} ${s * 0.14}" stroke="${color}" stroke-width="${s * 0.11}" stroke-linecap="round"/><circle cx="${s * 1.03}" cy="${s * 0.1}" r="${s * 0.1}" fill="${color}"/>` : ''
  // Status badge at the bottom-right, like Orca's own status icons, ringed in the panel color.
  const bx = s * 0.86, by = s * 0.86, br = s * 0.25, r2 = br * 0.72
  const rim = `<circle cx="${bx}" cy="${by}" r="${br + s * 0.06}" class="rim"/>`
  const spin = (cls: string, inner: string) => `${rim}<g class="${cls}" style="transform-origin:${bx}px ${by}px">${inner}</g>`
  const badges: Partial<Record<Face, string>> = {
    working: spin('spin', `<circle cx="${bx}" cy="${by}" r="${r2}" fill="none" class="track" stroke-width="${s * 0.09}"/><path d="M${bx} ${by - r2} a${r2} ${r2} 0 0 1 ${r2} ${r2}" fill="none" stroke="#e8b64c" stroke-width="${s * 0.09}" stroke-linecap="round"/>`),
    monitoring: spin('spin slow', `<circle cx="${bx}" cy="${by}" r="${r2}" fill="none" stroke="#e8b64c" stroke-width="${s * 0.08}" stroke-dasharray="${s * 0.07} ${s * 0.07}"/>`),
    done: `${rim}<circle cx="${bx}" cy="${by}" r="${br}" fill="#5fbf8a"/><path d="M${bx - br * 0.45} ${by} l${br * 0.32} ${br * 0.32} l${br * 0.6} -${br * 0.62}" fill="none" stroke="#161618" stroke-width="${s * 0.07}" stroke-linecap="round" stroke-linejoin="round"/>`,
    asks: ASK_BADGE[ask](rim, bx, by, br, s),
    failed: `${rim}<circle cx="${bx}" cy="${by}" r="${br}" fill="#ec6a52"/><path d="M${bx - br * 0.4} ${by - br * 0.4} l${br * 0.8} ${br * 0.8} M${bx + br * 0.4} ${by - br * 0.4} l-${br * 0.8} ${br * 0.8}" stroke="#161618" stroke-width="${s * 0.07}" stroke-linecap="round"/>`
  }
  // The hand and the badge reach past the body to the top-right; only then does the frame make room
  // there. Without them (the New coordinator preview, the loader) the body sits centered.
  const pad = s * 0.16
  const reaches = face === 'asks' || (badge && Boolean(badges[face]))
  // The review badge is larger and reaches further to the bottom-right: grow the frame and the svg
  // there, at the frame's own scale so the body keeps its size, and take the growth back with negative
  // margins so the character still lays out as s by s, aligned with its neighbours.
  const room = badge && face === 'asks' && ask === 'review' ? s * REVIEW_ROOM : 0
  const grow = Math.round((room * s) / (s + pad * 1.5) * 100) / 100
  const box = reaches ? `${-pad / 2} ${-pad} ${s + pad * 1.5 + room} ${s + pad * 1.5 + room}` : `0 0 ${s} ${s}`
  const svg = `<svg class="ch${face === 'idle' ? ' faded' : ''}" width="${s + grow}" height="${s + grow}"${grow ? ` style="margin:0 -${grow}px -${grow}px 0"` : ''} viewBox="${box}" aria-hidden="true">${body}${faces[face]}${hand}${badge && (spinner || (face !== 'working' && face !== 'monitoring')) ? (badges[face] ?? '') : ''}</svg>`
  return svg
}

/** The name a row shows: the agent's title, unless it leaks an id; then the workspace name. */
// An agent with no title of its own is named after its worktree, not its agent type ("claude").
const nameOf = (a: AgentInfo, row: WorkspaceRow) => (showable(a.title) && a.title !== a.agentType ? a.title : row.name)

/** A character with a one- or two-word status tooltip (the panel's own tooltip, not the OS one). */
function tipped(svg: string, tip: string, tone = ''): string {
  return `<span class="who" data-tip="${esc(tip)}"${tone ? ` data-tone="${tone}"` : ''}>${svg}</span>`
}

const STATUS: Record<Face, string> = { working: 'Working', monitoring: 'Monitoring', asks: 'Waiting on you', done: 'Done', failed: 'Failed', idle: 'Idle', queued: 'Queued' }

/**
 * What an asking agent wants, at a glance: a review (look at a PR, diff or result), a yes/no
 * (Orca's permission prompt, or an approval), an action (something only the user can do outside
 * the chat: a setting, a login, a command), or a question (Orca's pending question, a decision,
 * a fact). Ranking and counting still treat all four as one "asks" face.
 */
export type AskKind = 'review' | 'approval' | 'action' | 'question'
export function askKindOf(a: AgentInfo): AskKind {
  if (a.state === 'blocked') return 'approval'
  if (a.state === 'waiting') return 'question'
  const t = a.summary?.needs.type
  return t === 'review' || t === 'approval' || t === 'action' ? t : 'question'
}
const ASK_TIP: Record<AskKind, string> = { review: 'Wants a review', approval: 'Needs a yes/no', action: 'Asks you to do something', question: 'Asks a question' }
/** Tooltip tone (src/panel/panel.css .tip.<tone>), matching the badge's color. */
const ASK_TONE: Record<AskKind, string> = { review: 'review', approval: 'warn', action: 'action', question: 'ask' }
/** How much (a share of the size) the frame grows for the larger review badge. */
const REVIEW_ROOM = 0.12
const ASK_BADGE: Record<AskKind, (rim: string, bx: number, by: number, br: number, s: number) => string> = {
  question: (rim, bx, by, br) =>
    `${rim}<circle cx="${bx}" cy="${by}" r="${br}" class="ask-badge"/><text x="${bx}" y="${by + br * 0.42}" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="${br * 1.3}" font-weight="800" fill="#161618">?</text>`,
  // A white eye: look at something. Its badge is 1.2x the others so the eye reads at 20 px; it
  // brings its own rim, and character() gives the frame REVIEW_ROOM so the larger badge is not clipped.
  review: (_rim, bx, by, br, s) => {
    const R = br * 1.2, w = R * 0.78, h = R * 0.8
    return `<circle cx="${bx}" cy="${by}" r="${R + s * 0.06}" class="rim"/><circle cx="${bx}" cy="${by}" r="${R}" class="review-badge"/><path d="M${bx - w} ${by} Q${bx} ${by - h} ${bx + w} ${by} Q${bx} ${by + h} ${bx - w} ${by} Z" fill="#fff" stroke="#161618" stroke-width="${s * 0.045}" stroke-linejoin="round"/><circle cx="${bx}" cy="${by}" r="${R * 0.3}" fill="#161618"/>`
  },
  // A check on amber: a quick yes/no (green with a check stays "done").
  approval: (rim, bx, by, br, s) =>
    `${rim}<circle cx="${bx}" cy="${by}" r="${br}" class="approval-badge"/><path d="M${bx - br * 0.45} ${by} l${br * 0.32} ${br * 0.32} l${br * 0.6} -${br * 0.62}" fill="none" stroke="#161618" stroke-width="${s * 0.07}" stroke-linecap="round" stroke-linejoin="round"/>`,
  // An arrow on teal: go and do something outside the chat.
  action: (rim, bx, by, br, s) =>
    `${rim}<circle cx="${bx}" cy="${by}" r="${br}" class="action-badge"/><path d="M${bx - br * 0.5} ${by} h${br}m-${br * 0.42} -${br * 0.42} l${br * 0.42} ${br * 0.42} l-${br * 0.42} ${br * 0.42}" fill="none" stroke="#161618" stroke-width="${s * 0.07}" stroke-linecap="round" stroke-linejoin="round"/>`
}

/** An agent's character with its status: what Orca shows, in at most two words. */
function agentCharacter(a: AgentInfo, row: WorkspaceRow, all: AgentInfo[], size = 20, spinner = true): string {
  const face: Face = asleep(row) ? 'idle' : faceOf(a)
  const ask = askKindOf(a)
  const state = asleep(row) ? 'Asleep' : face === 'asks' ? ASK_TIP[ask] : face === 'done' && inFlight(a, row, all) ? 'Available' : STATUS[face]
  return tipped(character(colorOf(row.repo), shapeOf(a, all), face, size, true, ask, spinner), state, face === 'asks' ? ASK_TONE[ask] : '')
}

/**
 * The agent's model in the Linear chip's box and type (panel.css .mbadge): its provider's mark, then
 * the model's name, on the row's left between the avatar and the title. Only the name is shown while
 * it is asked for or the provider's default (`pending`, italic and dimmer). Without a model, it is
 * the provider mark as before.
 */
export function modelBadge(a: AgentInfo | null | undefined, mixed: boolean): string {
  const m = a?.model
  if (!a || !m) return providerBadge(a, mixed)
  const { name, mark } = providerMark(a)
  return `<span class="mbadge${m.source === 'seen' ? '' : ' pending'}" aria-label="${esc(`${name} · ${m.name}`)}">${mark}<span class="mn">${esc(m.name)}</span></span>`
}

/** The coordinator's model on its row's right: the same chip without the mark, since its picker shows the provider. */
export function modelChip(a: AgentInfo | null | undefined): string {
  const m = a?.model
  if (!a || !m) return ''
  return `<span class="mbadge model-only${m.source === 'seen' ? '' : ' pending'}"><span class="mn">${esc(m.name)}</span></span>`
}

// ---------- reading the model ----------

/**
 * Only summaries written under the current rules (they carry `glance`) may claim an ask; older ones
 * produced junk like terminal ids. Orca's own blocked/waiting states always count.
 */
const trusted = (a: AgentInfo) => a.summary !== null && typeof a.summary.glance === 'string'

/** Text that leaks ids, hashes or paths is never shown. */
const LEAK = /term_[0-9a-f]|[_-][0-9a-f]{10,}\b|[0-9a-f]{8}-[0-9a-f]{4}|\b[0-9a-f]{12,}\b|(?:^|\s)(?:~|\.)?\/[\w.-]+\//i
export const showable = (text: string | undefined): text is string => Boolean(text) && !LEAK.test(text!)

/** The face shows what Orca shows: its monitoring mode, otherwise its state. */
export function faceOf(a: AgentInfo): Face {
  if (asksYou(a)) return 'asks'
  if (monitoring(a)) return 'monitoring'
  return a.state === 'working' ? 'working' : 'done'
}

/** Agents that dispatched someone wear the coordinator shape; workers were dispatched; everyone else works alone. */
export function shapeOf(a: AgentInfo, all: AgentInfo[]): Shape {
  // A lead (told so at spawn) or any agent with workers under it wears the crowned square.
  if (a.summary?.role === 'lead' || a.summary?.role === 'coordinator' || all.some((b) => b.leadPane === a.paneKey)) return 'lead'
  if (a.leadPane || a.summary?.role === 'worker') return 'worker'
  return 'solo'
}

type Placed = { a: AgentInfo; row: WorkspaceRow }

/** This machine's rows: a paired host's rows (`host`) open, close and resume nothing here. */
export const localRows = <R extends Pick<WorkspaceRow, 'host'>>(rows: R[]): R[] => (rows.some((r) => r.host) ? rows.filter((r) => !r.host) : rows)

/**
 * The snapshot without paired hosts' rows: what the panel draws until the agreed host UI lands, and
 * what Up next, the status bar and the chat shortcuts read. Unchanged (the same object) without them.
 */
export const localView = <S extends Pick<Snapshot, 'rows'>>(snap: S): S => (snap.rows.some((r) => r.host) ? { ...snap, rows: localRows(snap.rows) } : snap)

/**
 * Why a paired host's row opens nothing here: Flow cannot open another host's worktree in this window
 * (the plugin API has no workspace id for it), so it says where it opens instead.
 */
export const remoteTip = (row: Pick<WorkspaceRow, 'host'>) => `${row.host?.name ?? 'That host'}'s worktrees open from Orca's own sidebar, under their project with a ${row.host?.name ?? 'host'} label`

/**
 * A closed conversation in a coordinator's folder (folderRows in worker.ts): no open terminal of its
 * own, whatever else runs in the folder. The tree, Up next and every count leave it out like any
 * sleeping lead (the tree keeps it, drawn asleep, only while agents it leads are open); where it
 * still shows, a click resumes it by its exact provider id (`resumeId`), and nothing offers to put
 * it to sleep.
 */
export const asleep = (row: WorkspaceRow): boolean => Boolean(row.folderOf) && !row.historical && row.liveTerminals === 0

/** A paired host's agent can be put to sleep from here: its worktree has a live terminal (the worker re-checks everything). */
export const remoteSleepable = (row: WorkspaceRow): boolean => Boolean(row.host) && row.liveTerminals > 0

/** What happened to a lost lead, by how it was lost. */
const LOST_HOW = { restart: 'Orca closed this lead when it restarted.', stopped: 'This lead was stopped.', closed: 'This lead’s terminal was closed.' }

/**
 * Pure: how a lost lead comes back, as its row and menu say it: `checking` (shown from before Orca
 * restarted, Orca has not listed it yet: nothing to restore from), `unknown` (its conversation id was
 * not recorded: Restore may start a fresh lead, so its task is named too), or `resumable` (Restore
 * continues its own conversation). A row from an older worker (no `resumable`) is resumable.
 */
export const lostRecovery = (l: LostLeadRow): 'checking' | 'unknown' | 'resumable' => (l.checking ? 'checking' : l.resumable === false ? 'unknown' : 'resumable')

/** What a lost lead's row says on hover: what happened, and what a click does (Reattach when its task moved on). */
export const lostTip = (l: LostLeadRow, coordinator: string) => lostRecovery(l) === 'checking'
  ? `This lead was open before Orca started again, under ${coordinator}. Orca is still loading its records: Restore becomes available once Orca lists it, usually within a minute.`
  : l.movedOn
  ? `${LOST_HOW[l.cause ?? 'restart']} It is not restored: ${l.movedOn.detail}. ${l.sender
    ? `Click to reattach it: its own conversation, as a new task in ${coordinator}'s run; the earlier task stays as it is.`
    : `${coordinator} is asleep: a click opens it, then click again to reattach the lead.`}`
  : lostRecovery(l) === 'unknown'
  ? `${LOST_HOW[l.cause ?? 'restart']} Its conversation id was not recorded, so it may not continue: ${l.sender ? 'a click asks Orca to reopen it' : `${coordinator} is asleep: a click opens it, then a second click asks Orca to reopen it`}, and Orca may start a fresh lead with a summary of the earlier work. To start it from its task instead, ask ${coordinator} to run: orca-flow dispatch --role lead --task ${l.taskId}`
  : `${LOST_HOW[l.cause ?? 'restart']} ${l.sender
    ? 'Click to restore it: its own conversation, in its run, with its mail working.'
    : `${coordinator} is asleep: a click opens it, then click again to restore the lead.`}`

/** The right side of a lost lead's row: its state in a few words (lostTip says the rest). */
export function lostMark(l: LostLeadRow): string {
  const r = lostRecovery(l)
  if (r === 'checking') return '<span class="rstatus pending">Checking…</span>'
  if (r === 'unknown' && !l.movedOn && l.sender) return '<span class="rstatus warn">Asleep · chat unknown</span>'
  return `<span class="rstatus sleeping">Asleep · ${l.sender ? (l.movedOn ? 'Reattach' : 'Restore') : 'open coordinator'}</span>`
}

/** Pure: what an unlinked lead's menu leads with: Reattach when its task moved on and it can run, else why not; null for any other row. */
export function reattachMenuHead(a: AgentInfo): { reattach: true } | { cantReattach: string; tip: string } | null {
  const r = a.unlinked?.reattach
  if (!r) return null
  return 'ok' in r ? { reattach: true } : { cantReattach: `Can't reattach: ${r.why}`, tip: a.unlinked!.detail }
}

/**
 * The right side of a lead running without its coordinator link (AgentInfo.unlinked): the reason in
 * a few words, the whole of it on hover. Relinking and waiting for idle are quiet; a reason that
 * needs someone (coordinator asleep, run lost, task moved on, two copies, a failed relink) warns.
 */
export const unlinkedMark = (u: NonNullable<AgentInfo['unlinked']>) =>
  `<span class="rstatus unlinked${u.reason === 'busy' || u.reason === 'relinking' ? '' : ' warn'}" data-tip="${esc(u.detail)}" data-tone="warn">${esc(u.label)}</span>`

/** What a lost lead's menu offers on its worktree, read from the worktree's workspace row. */
export type LostWorkspaceMenu = { id: string; priority: WorkspaceRow['priority']; pr: { number: number; url: string } | null; canRemove: boolean }

/**
 * What the right-click menu of a lost lead's row holds (lostMenu in panel/app.ts), in order: Restore
 * (what a click runs) when its coordinator is awake, else why it cannot yet; then Restore all N when
 * that coordinator has two or more lost leads. Then Dismiss (always: it takes the lead off the
 * sidebar without restoring it) and, from `row` (the real workspace row of the lead's worktree, null
 * when the worktree is gone), the same worktree actions as a sleeping lead's menu: Priority, Open PR
 * (only when it has one) and Remove worktree (only when canRemove allows it). `row` is found by
 * worktreeRowOf (src/rank.ts), by path: a lead's worktreeId is no row id. A lead with no row to act
 * on gets none of them. A lead that ran in a coordinator's folder (`folder`) never has a worktree row.
 */
export function lostMenuPlan(l: LostLeadRow, all: LostLeadRow[], coordinator: string, row?: WorkspaceRow | null): {
  head: { restore: true; fresh?: true } | { reattach: true } | { cantRestore: string; tip: string }
  restoreAll: { ids: string[]; key: string } | null
  workspace: LostWorkspaceMenu | null
  dismiss: true
} {
  // A coordinator's folder is no worktree, whatever row stands for it.
  const worktree = l.folder ? null : row
  // Restore all never takes a lead whose task moved on (only its own Reattach does), nor one Orca has not listed yet.
  const mine = all.filter((x) => x.coordinator === l.coordinator && !x.movedOn && !x.checking)
  return {
    head: l.checking ? { cantRestore: 'Checking with Orca…', tip: lostTip(l, coordinator) }
      : l.movedOn ? (l.sender ? { reattach: true } : { cantRestore: `Can't reattach yet: ${coordinator} is asleep`, tip: lostTip(l, coordinator) })
      : l.sender ? { restore: true, ...(l.resumable === false ? { fresh: true as const } : {}) } : { cantRestore: `Can't restore yet: ${coordinator} is asleep`, tip: lostTip(l, coordinator) },
    restoreAll: mine.length >= 2 ? { ids: mine.map((x) => x.dispatchId), key: `restore:${l.coordinator}` } : null,
    workspace: worktree ? { id: worktree.id, priority: worktree.priority, pr: worktree.pr ? { number: worktree.pr.number, url: worktree.pr.url } : null, canRemove: canRemove(worktree) } : null,
    dismiss: true
  }
}

/**
 * The status keys of the lost rows that share a worktree removal's progress and outcome: the lost
 * leads that ran in `row` (by path, see leadInWorktree) and `leads` (the dispatches the worker named
 * for a removal it did not finish), other than the row the person clicked (`target`). Removing closes
 * the worktree's sessions, so the row clicked can be gone by the time it fails: these are what is left to show why.
 */
export function removalFollowers(lost: LostLead[], row: Pick<WorkspaceRow, 'id' | 'path'>, leads: string[], target: string): string[] {
  const ids = new Set([...lost.filter((l) => leadInWorktree(l, row)).map((l) => l.dispatchId), ...leads])
  return [...ids].map((id) => `agent:lost:${id}`).filter((key) => key !== target)
}

/**
 * The tree's row for a lead Orca abandoned in a restart (Snapshot.lostLeads): drawn asleep, as a
 * lead, under its coordinator. It stands for no live pane or workspace; a click restores it.
 */
export function lostRow(l: LostLeadRow): Placed {
  const a: AgentInfo = { paneKey: `lost:${l.dispatchId}`, workingMode: null, coordinator: l.coordinator, leadPane: null, parentPane: null, orcaSession: null, dispatch: 'settled', terminal: null, question: null, state: 'done', title: l.title, agentType: l.agentType, live: false,
    summary: { title: l.title, goal: '', since: '', needs: { type: 'none', ask: '', options: [] }, effort: 'quick', priority: 'P2', role: 'lead', updatedAt: l.lostAt } }
  const row: WorkspaceRow = { id: `lost:${l.dispatchId}`, name: l.title, branch: l.branch ?? null, repo: l.repo, path: l.path, main: false, agents: [a], state: 'done', priority: null, card: null, parentId: null,
    liveTerminals: 0, pinned: false, unread: false, active: false, workspaceStatus: null, lastActivityAt: l.lostAt, createdAt: l.lostAt, pr: null, folderOf: l.coordinator, lostLead: l }
  return { a, row }
}

export function coordinatorName(key: string, coordinators: Coordinator[]): string {
  return key === 'you' ? 'You' : (coordinators.find((c) => c.key === key)?.name ?? key)
}

/** What the briefing says the workstream is about; older summaries fall back to their goal. */
const aboutOf = ({ a, row }: Placed) => [a.summary?.about, row.card?.goal, a.summary?.goal].find(showable) ?? ''

/** The ask in about eight words, or why the agent is waiting when no summary says. */
export function glanceOf({ a }: Placed): string {
  if (a.state === 'waiting' && a.question) return clip(a.question, 90)
  if (claimsAsk(a) && showable(a.summary?.glance)) return a.summary!.glance!
  if (trusted(a) && a.summary!.needs.type !== 'none' && showable(a.summary!.needs.ask)) return clip(a.summary!.needs.ask, 60)
  return a.state === 'blocked' ? 'Approve a permission prompt.' : a.state === 'waiting' ? 'Answer its question.' : 'Waiting for your input.'
}

/**
 * The words a framed ask wants back ("Reply: A or B"), under the ask it belongs to: only when the
 * ask shown is the summary's, not Orca's own question or permission prompt.
 */
export function replyOf({ a }: Placed): string {
  if (a.state === 'waiting' || a.state === 'blocked' || !claimsAsk(a)) return ''
  return showable(a.summary?.reply) ? clip(a.summary!.reply!, 60) : ''
}

/** Each kind of ask in plain words: the user never sees the kind's name. */
const NEEDS_WORDS: Record<string, string> = {
  decision: 'Needs your pick', approval: 'Needs your yes', review: 'Needs your review', info: 'Needs info from you', action: 'Needs you to act'
}

/**
 * What the ask needs, as Up next labels it: the frame's own status line ("Needs 2 files from you")
 * when the ask came from a frame, else the kind in plain words. Orca's own question and permission
 * prompt need an answer and a yes.
 */
export function needsLabel({ a }: Placed): string {
  if (a.state === 'waiting') return 'Needs your answer'
  if (a.state === 'blocked') return NEEDS_WORDS.approval
  const s = a.summary
  if (s?.source === 'frame' && claimsAsk(a) && showable(s.status)) return s.status!
  return NEEDS_WORDS[s && s.needs.type !== 'none' ? s.needs.type : 'info']
}

// ---------- cockpit ----------

type Gauge = { key: string; icon: string; text: string; tone: '' | 'warn' | 'danger'; tip: string; loading?: boolean }

/** Gauge tooltips stay within five words. */
export function gaugesOf(c: Capacity): Gauge[] {
  const out: Gauge[] = []
  if (c.measuring) {
    out.push({ key: 'memory', icon: 'chip', text: '', tone: '', tip: 'Measuring memory', loading: true })
    out.push({ key: 'disk', icon: 'disk', text: '', tone: '', tip: 'Measuring disk', loading: true })
  }
  if (!c.measuring && (c.freeGB !== null || c.verdict === 'pressure')) {
    const free = Math.max(0, c.freeGB ?? 0)
    const tip = {
      ok: `Memory, after ${c.marginGB} GB margin`,
      'agents-only': 'Room for agents, not environments',
      full: 'Full: new work queues',
      pressure: 'Memory pressure: only P0 starts'
    }[c.verdict]
    out.push({ key: 'memory', icon: 'chip', text: `${free} GB free`, tone: c.verdict === 'ok' ? '' : c.verdict === 'agents-only' ? 'warn' : 'danger', tip })
  }
  if (!c.measuring && c.diskFreeGB != null) {
    const d = c.diskFreeGB
    out.push({ key: 'disk', icon: 'disk', text: `${d >= 100 ? Math.round(d) : d} GB free`, tone: d < 10 ? 'danger' : d < 25 ? 'warn' : '',
      tip: d < 10 ? 'Disk nearly full' : d < 25 ? 'Disk low: worktrees need space' : 'Disk free on this Mac' })
  }
  if (c.finishedOpen > 0) {
    out.push({ key: 'idle', icon: 'pause', text: String(c.finishedOpen), tone: '',
      tip: `${c.finishedOpen} finished ${c.finishedOpen === 1 ? 'session' : 'sessions'} still open` })
  }
  return out
}

const ICON: Record<string, string> = {
  chip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4" y="4" width="8" height="8" rx="1.5"/><rect x="6.5" y="6.5" width="3" height="3" rx=".5"/><path d="M6.5 1.5V4M9.5 1.5V4M6.5 12v2.5M9.5 12v2.5M1.5 6.5H4M1.5 9.5H4M12 6.5h2.5M12 9.5h2.5"/></svg>',
  disk: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="4" width="12" height="8" rx="2"/><path d="M5 9.5h3"/><circle cx="11" cy="9.5" r=".6" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 4v8M10 4v8"/></svg>',
  search: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>',
  chev: '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3.5 2l3 3-3 3"/></svg>',
  restore: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9"/><path d="M2.5 2.5v3h3"/></svg>',
  plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 3.5v9M3.5 8h9"/></svg>'
}

const size = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`)

/** Something in progress, inline: a small spinner and a verb. The one inline loading style. */
export const busy = (text: string) => `<span class="rstatus pending"><span class="refreshing"></span>${esc(text)}</span>`

/**
 * A row's inline status: running, done, failed (red is only for what actually failed), or `warn`
 * when the step stopped without failing (refused by a guard, or not confirmed yet). `text` is a short
 * label; `detail` is the full readable reason with its recovery, reachable by hover, focus and click.
 */
export type RowStatus = { text: string; tone: 'pending' | 'ok' | 'bad' | 'warn'; detail?: string }

/** Starts every ownership refusal of handover.ts (transferPlan, requirePlannedOwnership); the panel shows it as "Handover blocked". */
export const OWNERSHIP_REFUSAL = 'Handover is blocked: this coordinator still owns'

/** A run with live work, as a refusal names it: what keeps it live, in plain words. */
export type LiveRun = { id: string; objective?: string; why: string[] }

/**
 * The refusal in plain words, with what the person can do today. Orca's only transfer, run-use, is
 * run by the new conversation itself and binds one run per terminal: one live run moves, settled runs
 * (no open dispatch, no unhandled coordinator mail, no pending gate) stay and never block. A number
 * is the older count-only wording, kept for messages recorded before runs were named.
 */
export function ownershipRefusal(live: LiveRun[] | number, planned?: string | null): string {
  if (typeof live === 'number') return `${OWNERSHIP_REFUSAL} ${live === 1 ? 'an orchestration run' : `${live} orchestration runs`} with live work, and Orca can move only one live run to another conversation. Nothing was changed.\n` +
    'To keep working now, stay in the current conversation.\n' +
    'Choose Handover again to see which runs are live and what keeps each one live. Settled runs no longer block Handover.'
  const list = live.map((r) => `• ${r.id}${r.objective ? ` (${r.objective.replace(/\s+/g, ' ').slice(0, 80)})` : ''}: ${r.why.join('; ') || 'live'}`).join('\n')
  const midflight = planned !== undefined
  return `${OWNERSHIP_REFUSAL} ${live.length === 1 ? 'a run' : `${live.length} runs`} with live work${midflight ? ` that this handover was not prepared to move${planned ? ` (it moves only ${planned})` : ''}` : ''}, and Orca can move only one live run to a new conversation (run-use binds one run per terminal). ${midflight ? 'The handover stopped before moving any run.' : 'Nothing was changed.'}\n` +
    `${list}\n` +
    (midflight
      ? 'Keep working in the original conversation. Retry once the extra live work has settled.'
      : 'To switch now, open a fresh coordinator terminal per run you want to move. In each, confirm orca orchestration run-current shows no run, then run orca orchestration run-use --id <its run ID>. Confirm with run-current and inspect mail with orca orchestration check --peek. Keep the source open for any run left there or refused by Orca.\n' +
        'For a single replacement, stay in the current conversation until all but one run has settled, then choose Handover again.')
}

/** Shown, with Retry, when the target is current but its run-use for `run` was not seen in time. */
export function adoptionWarning(provider: string, run: string): string {
  return `${provider} is open; run ${run} still routes to the old conversation. Its workers' reports and questions still go there, and the old conversation stays open with it.\n` +
    `To finish, ask ${provider} to run \`orca orchestration run-use --id ${run}\` in its own terminal (it releases any other run that terminal holds), then Retry handover. Never run it from another terminal.`
}

/** A raw host, provider or guard message as the sidebar shows it: a short row label, the full text. */
export type ErrorView = { short: string; detail: string; tone: 'bad' | 'warn' }

/**
 * Known messages in plain words with what to do next; anything else keeps its full text as the
 * detail, under `fallback` on the row when it is too long to read there. Display only: it never
 * changes what happened.
 */
export function explainError(raw: string, fallback = 'Failed'): ErrorView {
  const text = raw.trim()
  return knownError(text) ?? { short: text.length <= 24 && !text.includes('\n') ? text : fallback, tone: 'bad', detail: text }
}

function knownError(text: string): ErrorView | null {
  // Orca's terminal list refuses while a new terminal is still being attached to its pane: the agent
  // usually did start. Opening the coordinator again adopts a pending launch instead of launching twice.
  if (/terminal_surface_ownership_unavailable/.test(text)) return {
    short: 'Still starting', tone: 'warn',
    detail: 'Orca was still attaching a new terminal when Orca Flow checked it, so this step could not be confirmed. An agent that already started keeps running.\nTry again in a few seconds: opening the coordinator adopts a conversation that already started instead of launching another, and Retry handover reuses its launch.\n(Orca: terminal_surface_ownership_unavailable)'
  }
  // Codex keeps its state in one SQLite file; a second Codex process migrating or holding it locks out the resume.
  if (/database is locked/i.test(text) && /codex|state_\d+\.sqlite/i.test(text)) {
    const db = text.match(/(\/[^\s:]*?\.codex\/state_\d+\.sqlite)/)?.[1]?.replace(/^\/Users\/[^/]+/, '~') ?? '~/.codex/state_*.sqlite'
    const migration = text.match(/migration (\d+)/)?.[1]
    return {
      short: 'Codex database locked', tone: 'bad',
      detail: `Codex could not open its local database (${db}${migration ? `, migration ${migration}` : ''}): another Codex process is using it. Nothing was resumed and the conversation is kept.\nClose or restart the other Codex session (or wait until it has finished starting), then Retry.`
    }
  }
  const owned = text.match(/^Handover is unavailable while this coordinator owns (a run|(\d+) runs)/)
  if (owned) return { short: 'Handover blocked', tone: 'warn', detail: ownershipRefusal(owned[2] ? Number(owned[2]) : 1) }
  if (text.startsWith(OWNERSHIP_REFUSAL)) return { short: 'Handover blocked', tone: 'warn', detail: text }
  // The target is current but its run-use was not seen (handover.ts adopt): honest, with Retry.
  if (/^(Claude|Codex) is open; run \S+ still routes to the old conversation/.test(text)) return { short: / while (Claude|Codex) takes it over/.test(text) ? 'Moving run…' : 'Run not moved', tone: 'warn', detail: text }
  // An attempt whose first-turn window passed (handover.ts settleExpired): set aside, or kept with what to close.
  if (/ran out of time before it finished, so it can never complete/.test(text)) return { short: /set aside as/.test(text) ? 'Handover set aside' : 'Handover expired', tone: 'warn', detail: text }
  if (/^The handover bootstrap window expired|predates the first-turn bootstrap barrier/.test(text)) return {
    short: 'Handover expired', tone: 'warn',
    detail: 'This handover ran out of time before it finished (its two-minute start window passed, for example across a restart or power loss), so it can never complete. Nothing more will be transferred and the current selection is kept.\nRetry handover to clear it: Retry sets it aside when its new conversation is closed, or names the terminal to close first.'
  }
  return null
}

/** A failed row status from a raw reason: a short label that fits, the full readable reason behind it. */
export function failedStatus(raw: string, fallback = 'Failed'): RowStatus {
  const v = explainError(raw, fallback)
  return { text: v.short, tone: v.tone, detail: v.detail }
}

/**
 * What the panel shows for a coordinator click (wakeView), with known reasons in plain words: a start
 * Orca could not confirm yet is "Still starting" with Retry, not a red failure.
 */
export function wakeDisplay(r: WakeOutcome): { row: RowStatus | null; menu: WakeMenu | null } {
  const { row, menu } = wakeView(r)
  if (!menu?.reason) return { row, menu }
  const known = knownError(menu.reason.trim())
  const detail = known?.detail ?? menu.reason
  const next = { ...menu, reason: detail, ...(known?.tone === 'warn' ? { header: known.short, retry: true } : {}) }
  if (!row || row.tone !== 'bad') return { row, menu: next }
  return { row: known ? { text: known.short, tone: known.tone, detail } : { ...row, detail }, menu: next }
}

/**
 * The Sessions menu a coordinator click opens when it needs the person: a short header, the full
 * `reason` under it, Retry (`retry`), Show terminal when the attempt left one open (`terminal`), the
 * open conversations to pick from (`sessions`), then Start new conversation of `agent`'s provider.
 */
export type WakeMenu = { header: string; reason?: string; sessions: boolean; retry: boolean; agent?: string; terminal?: { workspaceId: string; terminal: string } }

/**
 * What a coordinator click's outcome shows: a short row status, and the Sessions menu with the full
 * reason when the person has a choice to make. Never buttons or raw reasons on the row; a coordinator
 * whose restore failed stays a neutral Sleeping row.
 */
export function wakeView(r: WakeOutcome): { row: RowStatus | null; menu: WakeMenu | null } {
  if (r.kind === 'provider') return { row: null, menu: null } // The first-start provider picker is separate from session history.
  const extra = { ...(r.error ? { reason: r.error } : {}), ...(r.agent ? { agent: r.agent } : {}), ...(r.terminal && r.workspaceId ? { terminal: { workspaceId: r.workspaceId, terminal: r.terminal } } : {}) }
  if (r.ok) return { row: { text: r.kind === 'resumed' ? 'Resumed' : r.kind === 'started' ? 'Started' : r.kind === 'starting' ? 'Starting' : 'Open', tone: 'ok' }, menu: null }
  if (r.kind === 'busy') return { row: { text: 'Opening…', tone: 'pending' }, menu: null }
  if (r.kind === 'choose') return { row: null, menu: { header: 'Pick the main conversation', sessions: true, retry: false, ...extra } }
  if (r.kind === 'restore-failed') return { row: null, menu: { header: "Couldn't restore the last conversation", sessions: false, retry: r.retryable === true, ...extra } }
  return { row: { text: "Couldn't open", tone: 'bad' }, menu: { header: "Couldn't open the coordinator", sessions: false, retry: r.retryable === true, ...extra } }
}

/** A row's inline status, shown where its time or count normally sits; null when it has none. */
function rowStatus(ui: UiState, key: string, own = false): string | null {
  const st = ui.status.get(key)
  if (!st) return null
  if (st.tone === 'pending') return busy(st.text)
  if (st.tone === 'ok') return `<span class="rstatus ok">${esc(st.text)}</span>`
  // A failure never puts a clipped sentence on a row. `own`: the status sits in no other control (a
  // coordinator's row), so it is a compact icon button of its own: hover and keyboard focus show the
  // label and full reason as its tooltip, its accessible name carries both, and a click opens the
  // reason with the ways on. Inside a row button it stays a short label whose reason joins that
  // button's name and shows on hover.
  const detail = st.detail ?? st.text
  const full = detail === st.text ? st.text : `${st.text}\n${detail}`
  const tone = `data-tone="${st.tone === 'bad' ? 'danger' : 'warn'}" data-tip="${esc(full)}"`
  if (own) return `<button class="rstatus ${st.tone} status-icon" data-status="${esc(key)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(full.replace('\n', ': '))}" ${tone}>${STATUS_ICON[st.tone]}</button>`
  return `<span class="rstatus ${st.tone}" ${tone}>${esc(st.text)}${detail === st.text ? '' : `<span class="sr-only">: ${esc(detail)}</span>`}</span>`
}

/** A failed row's mark: a circled exclamation; a stopped one (refused, not confirmed yet): a triangle. */
const STATUS_ICON = {
  bad: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v3.75"/><circle cx="8" cy="11.1" r=".55" fill="currentColor" stroke="none"/></svg>',
  warn: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M8 2.25 14.25 13.25H1.75Z"/><path d="M8 6.5v3"/><circle cx="8" cy="11.35" r=".55" fill="currentColor" stroke="none"/></svg>'
} as const

type ActOpts = { ask?: boolean; tip?: string; cls?: string; icon?: string; aria?: string }

/** An action that asks "Yes · No" in place (unless `ask` is false), then shows its result. */
function action(key: string, label: string, question: string, ui: UiState, o: ActOpts = {}): string {
  if (ui.pending === key) return busy(key.startsWith('remove:') ? 'Removing…' : 'Sleeping…')
  if (ui.notice?.key === key) return `<span class="rstatus ${ui.notice.ok ? 'ok' : 'bad'}">${esc(ui.notice.text)}</span>`
  if (ui.confirming === key) return `<span class="confirm"><span class="q">${esc(question)}</span> <button class="yes" data-yes="${esc(key)}">Yes</button> <button class="no" data-no>No</button></span>`
  const attrs = `${o.ask === false ? 'data-yes' : 'data-act'}="${esc(key)}"${o.tip ? ` data-tip="${esc(o.tip)}"` : ''}${o.aria ? ` aria-label="${esc(o.aria)}"` : ''}`
  return `<button class="act${o.cls ? ` ${o.cls}` : ''}" ${attrs}>${o.icon ?? ''}${esc(label)}</button>`
}

/** While Orca's memory report runs the first time: three characters hop in turn over a quiet line. */
export function crew(text: string): string {
  const faces = [character(PALETTE[0], 'solo', 'done', 18, false), character(PALETTE[1], 'lead', 'done', 18, false), character(PALETTE[2], 'worker', 'done', 18, false)]
  return `<div class="loader" aria-busy="true" aria-label="${esc(text)}"><div class="crew">${faces.map((c) => `<span class="hop">${c}</span>`).join('')}</div><span class="shimmer-text">${esc(text)}</span></div>`
}

/** While Orca's memory report runs the first time. */
function loader(): string {
  return `<div class="copen">${crew('Checking what’s running…')}</div><div class="hair"></div>`
}

/** Chart colors for the heaviest consumers (panel.css --c0..--c2): three, the most a treemap's touching tiles tell apart for every reader. */
const SERIES = 3
/** Consumers that may get a tile of their own; the rest fold into the sliver. */
const TILES = 6
/** The treemap's box: laid out at the narrowest it is drawn, 236 px (a 260 px panel less its padding),
 *  and drawn in percentages, so a wider panel only gives labels more room. */
const TM = { w: 236, h: 136 }
/** How much wider than tall tiles aim to be. */
const WIDE = 1.5

/** What a consumer's tile shows; its legend pill shows the rest. */
type Shows = { name: boolean; size: boolean; sleep: boolean }

/** Text width in the panel's font, per character as measured in SF at the weights tiles use, rounded up. */
export function textWidth(s: string, px: number): number {
  let em = 0
  for (const ch of s) {
    em += /[0-9+]/.test(ch) ? 0.67 : /[.,:·]/.test(ch) ? 0.34 : ch === ' ' ? 0.27 : ch === '-' ? 0.48
      : /[MW]/.test(ch) ? 0.92 : /[A-Z]/.test(ch) ? 0.76 : /[mw]/.test(ch) ? 0.9 : /[ijl|!']/.test(ch) ? 0.28 : /[frt()]/.test(ch) ? 0.44 : 0.62
  }
  return em * px + 1
}

/** A tile's label: its size in one of three type sizes, its character beside or above, its name below or after. */
export type Fit = { value: 'md' | 'sm' | 'xs' | null; avatar: 'row' | 'stack' | null; name: 'below' | 'inline' | null; room: boolean }
/** Type sizes with the padding around them (panel.css .tile, .fit-sm, .fit-xs). */
const TYPE = { md: { px: 12, line: 16, side: 6, pad: 11 }, sm: { px: 10.5, line: 13, side: 4, pad: 3 }, xs: { px: 9.5, line: 12, side: 3, pad: 3 } }

/**
 * How a tile w×h px (its 2 px surface gap included) labels itself. The size is never cut: the name
 * gives way first (shown whole, or at least its first 12 characters, never a stub), then the
 * character, then the type gets smaller; a tile with no room for its size shows nothing. `room`
 * says whether a 20 px button still fits above the label.
 */
export function fitLabel(w: number, h: number, value: string, name: string, avatar: boolean): Fit {
  const AV = 16, NAME = 13
  const options: { fit: Omit<Fit, 'room'>; width: number; height: number }[] = []
  for (const kind of ['md', 'sm', 'xs'] as const) {
    const t = TYPE[kind], v = textWidth(value, t.px)
    const add = (av: Fit['avatar'], nm: Fit['name'], width: number, height: number) => options.push({ fit: { value: kind, avatar: av, name: nm }, width, height: height + t.pad })
    if (kind === 'md' && name) {
      if (avatar) add('row', 'below', AV + 4 + v, AV + 2 + NAME)
      if (avatar) add('stack', 'below', Math.max(AV, v), AV + 3 + t.line + NAME)
      add(null, 'below', v, t.line + NAME)
    }
    if (name) add(null, 'inline', v + textWidth(` · ${name}`, 10.5), t.line)
    if (kind === 'md' && avatar) {
      add('row', null, AV + 4 + v, AV)
      add('stack', null, Math.max(AV, v), AV + 3 + t.line)
    }
    add(null, null, v, t.line)
  }
  for (const o of options) {
    const cw = w - 2 - 2 * TYPE[o.fit.value!].side, spare = h - 2 - o.height
    if (spare < 0 || o.width > cw) continue
    if (o.fit.name === 'below' && textWidth(name, 10.5) > cw && textWidth(`${name.slice(0, 12)}…`, 10.5) > cw) continue
    return { ...o.fit, room: o.fit.value === 'md' && spare >= 29 && cw >= 24 }
  }
  return { value: null, avatar: null, name: null, room: false }
}

/** What uses memory: a session with what it started, or what a sleeping agent left running. */
type Consumer = { key: string; ch: string; name: string; mb: number; tip: string; pane: string | null }
type Box = { x: number; y: number; w: number; h: number }

const hashOf = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0)

/**
 * Stable chart colors. A consumer keeps its slot while it is among the colored ones, gets it back when
 * it returns if the slot is free, and a new one starts from a slot picked by its key. `memo` lives in
 * the UI state, so colors never jump when the order changes between refreshes.
 */
export function colorSlots(keys: string[], memo: Map<string, number>, n = SERIES): Map<string, number> {
  const out = new Map<string, number>()
  const taken = new Set<number>()
  for (const k of keys) {
    const s = memo.get(k)
    if (s !== undefined && s < n && !taken.has(s)) { out.set(k, s); taken.add(s) }
  }
  for (const k of keys) {
    if (out.has(k)) continue
    const s = Array.from({ length: n }, (_, i) => (hashOf(k) + i) % n).find((slot) => !taken.has(slot))
    if (s === undefined) break
    out.set(k, s)
    taken.add(s)
  }
  for (const [k, s] of out) { memo.delete(k); memo.set(k, s) }
  for (const k of [...memo.keys()].slice(0, Math.max(0, memo.size - 64))) memo.delete(k)
  return out
}

/** Squarified treemap: the values (largest first) as boxes filling `box`, each as square as it can be. */
export function squarify(values: number[], box: Box): Box[] {
  const total = values.reduce((a, v) => a + v, 0)
  if (total <= 0) return values.map(() => ({ ...box, w: 0, h: 0 }))
  const scale = (box.w * box.h) / total
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, v) => a + v, 0) * scale
    return Math.max(...row.map((v) => Math.max((side * side * v * scale) / (s * s), (s * s) / (side * side * v * scale))))
  }
  const out: Box[] = []
  let b = { ...box }
  for (let i = 0; i < values.length;) {
    const side = Math.min(b.w, b.h)
    const row = [values[i]]
    while (i + row.length < values.length && worst([...row, values[i + row.length]], side) <= worst(row, side)) row.push(values[i + row.length])
    const area = row.reduce((a, v) => a + v, 0) * scale
    if (b.w >= b.h) {
      const w = area / b.h
      let y = b.y
      for (const v of row) { const h = (v * scale) / w; out.push({ x: b.x, y, w, h }); y += h }
      b = { x: b.x + w, y: b.y, w: b.w - w, h: b.h }
    } else {
      const h = area / b.w
      let x = b.x
      for (const v of row) { const w = (v * scale) / h; out.push({ x, y: b.y, w, h }); x += w }
      b = { x: b.x, y: b.y + h, w: b.w, h: b.h - h }
    }
    i += row.length
  }
  return out
}

const MOON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z"/></svg>'
const TRASH = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4.25 4.25l.6 8.4a1 1 0 0 0 1 .85h4.3a1 1 0 0 0 1-.85l.6-8.4M6.75 7v4M9.25 7v4"/></svg>'

/** A tile's place in the treemap, in percentages with a 2 px surface gap, so it fits any panel width. */
const place = (b: Box) => {
  const pct = (v: number, of: number) => Math.round((v / of) * 10000) / 100
  return `left:calc(${pct(b.x, TM.w)}% + 1px);top:calc(${pct(b.y, TM.h)}% + 1px);width:calc(${pct(b.w, TM.w)}% - 2px);height:calc(${pct(b.h, TM.h)}% - 2px)`
}

/**
 * All of RAM as tiles: each consumer sized by its memory, the ones too small to label folded into one
 * sliver, everything else, and free. Says what each consumer's tile shows (its name, its size, its
 * sleep button) and which color it wears; its legend pill carries whatever the tile cannot.
 */
function treemap(cs: Consumer[], ram: { usedGB: number; totalGB: number }, ui: UiState): { html: string; slots: Map<string, number>; shows: Map<string, Shows>; folded: Set<string> } {
  const totalMb = ram.totalGB * 1024
  const usedMb = Math.min(ram.usedGB * 1024, totalMb)
  const usedW = totalMb > 0 ? (TM.w * usedMb) / totalMb : 0
  // Footprints can count swapped memory, so together they may exceed what RAM reports as used.
  const allMb = cs.reduce((n, c) => n + c.mb, 0)
  const scale = allMb > usedMb ? usedMb / allMb : 1
  const restMb = Math.max(0, usedMb - allMb * scale)
  type Part = { kind: 'own'; c: Consumer; mb: number } | { kind: 'sliver' | 'rest'; mb: number }
  // The parts largest first, as squarify wants them. A sliver is drawn at least 2% of what is used, so
  // it stays visible; the rest gives that room.
  const layout = (own: Consumer[], folded: Consumer[]) => {
    const foldedMb = folded.reduce((n, c) => n + c.mb, 0) * scale
    const sliver = folded.length ? Math.max(foldedMb, usedMb * 0.02) : 0
    const rest = Math.max(0, restMb - (sliver - foldedMb))
    const parts: Part[] = [...own.map((c) => ({ kind: 'own' as const, c, mb: c.mb * scale })), ...(folded.length ? [{ kind: 'sliver' as const, mb: sliver }] : []), ...(rest >= 1 ? [{ kind: 'rest' as const, mb: rest }] : [])]
      .sort((x, y) => y.mb - x.mb)
    // Laid out squarified in a box squeezed by WIDE, then stretched back: tiles come out wider than
    // tall, which is the shape a one-line label needs.
    const boxes = squarify(parts.map((p) => p.mb), { x: 0, y: 0, w: usedW / WIDE, h: TM.h })
    return parts.map((p, i) => ({ ...p, b: { x: boxes[i].x * WIDE, y: boxes[i].y, w: boxes[i].w * WIDE, h: boxes[i].h } }))
  }
  // A consumer whose tile cannot show even its size folds into the sliver; repeat until the rest fit.
  let own = cs.slice(0, TILES)
  let folded = cs.slice(TILES)
  let laid = layout(own, folded)
  for (;;) {
    const failing = laid.flatMap((p) => (p.kind === 'own' && !fitLabel(p.b.w, p.b.h, size(p.c.mb), p.c.name, true).value ? [p.c] : []))
    if (!failing.length) break
    own = own.filter((c) => !failing.includes(c))
    folded = [...failing, ...folded].sort((x, y) => y.mb - x.mb)
    laid = layout(own, folded)
  }
  const slots = colorSlots(own.slice(0, SERIES).map((c) => c.key), ui.colors)
  const shows = new Map<string, Shows>()
  const label = (fit: Fit, value: string, name: string, ch = '') => {
    if (!fit.value) return ''
    const v = `<span class="t-v">${value}</span>`
    if (fit.name === 'inline') return `<span class="t-line">${v}<span class="t-n">· ${esc(name)}</span></span>`
    const n = fit.name === 'below' ? `<span class="t-n">${esc(name)}</span>` : ''
    return fit.avatar === 'row' ? `<span class="t-row">${ch}${v}</span>${n}` : fit.avatar === 'stack' ? `<span class="t-av">${ch}</span>${v}${n}` : `${v}${n}`
  }
  const fitClass = (fit: Fit) => (fit.value === 'md' ? '' : fit.value ? ` fit-${fit.value}` : ' bare')
  const foldedMb = folded.reduce((n, c) => n + c.mb, 0)
  const free = +(ram.totalGB - ram.usedGB).toFixed(1)
  const tiles = laid.map((p) => {
    if (p.kind === 'own') {
      const c = p.c
      const fit = fitLabel(p.b.w, p.b.h, size(c.mb), c.name, true)
      // A session sleeps from its tile when the tile shows its name and has room above it, else from its pill.
      const sleep = Boolean(c.pane && fit.name && fit.room)
      shows.set(c.key, { name: Boolean(fit.name), size: true, sleep })
      const slot = slots.get(c.key)
      const act = sleep ? `<span class="t-act">${action(`close:${c.pane}`, '', '', ui, { ask: false, icon: MOON, cls: 't-sleep', aria: `Sleep ${c.name}`, tip: 'Sleep' })}</span>` : ''
      return `<div class="tile ${slot === undefined ? 'plain' : `c${slot}`}${fitClass(fit)}" style="${place(p.b)}" data-use="${esc(c.key)}" data-tip="${esc(c.tip)}">${act}${label(fit, size(c.mb), c.name, c.ch)}</div>`
    }
    if (p.kind === 'sliver') {
      const fit = fitLabel(p.b.w, p.b.h, size(foldedMb), `${folded.length} small`, false)
      const tip = `${folded.length} small · ${size(foldedMb)}\n${folded.map((c) => `${c.name}: ${size(c.mb)}`).join('\n')}`
      return `<div class="tile plain folded${fitClass(fit)}" style="${place(p.b)}" data-use="small" data-tip="${esc(tip)}">${label(fit, size(foldedMb), `${folded.length} small`)}</div>`
    }
    const fit = fitLabel(p.b.w, p.b.h, size(Math.round(restMb)), 'other', false)
    return `<div class="tile rest${fitClass(fit)}" style="${place(p.b)}" data-tip="${esc(`Everything else · ${size(Math.round(restMb))}\nOther apps and sessions`)}">${label(fit, size(Math.round(restMb)), 'other')}</div>`
  })
  if (TM.w - usedW >= 1) {
    const b = { x: usedW, y: 0, w: TM.w - usedW, h: TM.h }
    const fit = fitLabel(b.w, b.h, `${free} GB`, 'free', false)
    tiles.push(`<div class="tile free${fitClass(fit)}" style="${place(b)}" data-tip="${free} GB free of ${ram.totalGB} GB">${label(fit, `${free} GB`, 'free')}</div>`)
  }
  return { slots, shows, folded: new Set(folded.map((c) => c.key)), html: `<div class="tm" style="height:${TM.h}px" role="img" aria-label="${esc(`RAM: ${ram.usedGB} of ${ram.totalGB} GB used, ${free} GB free`)}">${tiles.join('')}</div>` }
}

/** A small round gauge in a chip: swap used of total, warning when nearly full. */
function swapChip(swap: { usedGB: number; totalGB: number }): string {
  const r = 5.25, c = 2 * Math.PI * r
  const warn = swap.usedGB / swap.totalGB >= 0.85
  const arc = Math.min(1, swap.usedGB / swap.totalGB) * c
  return `<span class="chip${warn ? ' warn' : ''}" data-tip="Swap: ${swap.usedGB} of ${swap.totalGB} GB used"><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="${r}" class="g-track"/><circle cx="7" cy="7" r="${r}" class="g-arc" stroke-dasharray="${arc.toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 7 7)"/></svg>Swap ${swap.usedGB} / ${swap.totalGB} GB</span>`
}

/** Overlapping characters, at most `max`, then how many more. */
function avatarStack(placed: Placed[], all: AgentInfo[], max = 6): string {
  const faces = placed.slice(0, max).map((p) => `<span class="sav">${character(colorOf(p.row.repo), shapeOf(p.a, all), faceOf(p.a), 14, false)}</span>`).join('')
  return `<span class="stack">${faces}${placed.length > max ? `<span class="sav more">+${placed.length - max}</span>` : ''}</span>`
}

function cockpitOpen(snap: Snapshot, ui: UiState): string {
  if (!ui.stats && ui.notice?.key === 'load') return `<div class="copen"><div class="empty">Could not check what’s running: ${esc(ui.notice.text)}</div></div><div class="hair"></div>`
  if (!ui.stats) return loader()
  const st = ui.stats
  const placedAll = snap.rows.flatMap((row) => row.agents.map((a) => ({ a, row })))
  const all = placedAll.map((p) => p.a)
  const placed = (pane: string) => placedAll.find((p) => p.a.paneKey === pane)
  // What a session started outside itself (a dev server) counts toward it; Orca does not count it.
  const startedName = (g: StartedGroup) => (g.count > 1 ? `${g.name} +${g.count - 1}` : g.name)
  const started = st.started ?? []
  const live = new Set(all.map((a) => a.paneKey))
  const consumers: Consumer[] = [
    ...st.heaviest.map((h) => {
      const p = placed(h.paneKey)
      const groups = started.filter((g) => g.paneKey === h.paneKey)
      const mb = h.memMB + groups.reduce((n, g) => n + g.memMB, 0)
            return {
        key: `pane:${h.paneKey}`, ch: p ? character(colorOf(p.row.repo), shapeOf(p.a, all), faceOf(p.a), 16) : character(colorOf(h.repo), 'solo', 'done', 16), name: h.title, mb, pane: h.paneKey,
        tip: [`${h.title} · ${size(mb)}`, `Session: ${size(h.memMB)}`, ...groups.map((g) => `${startedName(g)}: ${size(g.memMB)}`)].join('\n')
      }
    }),
    // Started by an agent that is not open any more (it slept): still running, still costing memory.
    ...started.filter((g) => !g.paneKey || !live.has(g.paneKey)).map((g) => ({
      key: `started:${g.key}`, ch: character(colorOf(g.repo), 'solo', 'idle', 16),
      name: `${startedName(g)} · ${g.worktreeName}`, mb: g.memMB, pane: null,
      tip: `${startedName(g)} · ${size(g.memMB)}\nLeft running in ${g.worktreeName}`
    }))
  ].sort((x, y) => y.mb - x.mb)
  const ram = st.ram && st.ram.totalGB > 0 ? st.ram : null
  const swap = st.swap && st.swap.totalGB > 0 ? st.swap : null
  const map = ram ? treemap(consumers, ram, ui) : null
  const free = ram ? +(ram.totalGB - ram.usedGB).toFixed(1) : 0
  const head = ram || swap
    ? `<div class="mhead">${ram ? `<span class="mused${ram.usedGB / ram.totalGB >= 0.85 ? ' warn' : ''}" data-tip="RAM: ${ram.usedGB} of ${ram.totalGB} GB used, ${free} GB free"><b>${ram.usedGB}</b> / ${ram.totalGB} GB used</span>` : '<span></span>'}${swap ? swapChip(swap) : ''}</div>`
    : ''
  // A pill carries what its consumer's tile cannot: the name, the size, the sleep button. Pills of the
  // ones folded into the sliver light up with it. Without RAM figures there is no treemap, only pills.
  const legend = consumers.map((c) => {
    const shows = map?.shows.get(c.key) ?? { name: false, size: false, sleep: false }
    if (shows.name && (shows.sleep || !c.pane)) return ''
    const slot = map?.slots.get(c.key)
    const sleep = c.pane && !shows.sleep ? action(`close:${c.pane}`, '', '', ui, { ask: false, icon: MOON, cls: 'lg-sleep', aria: `Sleep ${c.name}`, tip: 'Sleep' }) : ''
    return `<span class="lg ${slot === undefined ? 'plain' : `c${slot}`}" data-use="${esc(c.key)}"${map?.folded.has(c.key) ? ' data-in="small"' : ''} data-tip="${esc(c.tip)}"><i class="key"></i><span class="lg-n">${esc(c.name)}</span>${shows.size ? '' : `<span class="lg-v">${size(c.mb)}</span>`}${sleep}</span>`
  }).join('')
  const memory = `<div class="cgroup mem"><span class="label">Memory${ui.statsLoading ? ' <span class="refreshing" aria-label="Refreshing"></span>' : ''}</span>${head}${map?.html ?? ''}${legend ? `<div class="legend">${legend}</div>` : ''}</div>`
  // What agents are doing right now, as small crowds.
  const doing = (['asks', 'working', 'monitoring'] as const).map((face) => {
    // A slept folder lead does nothing, whatever its last state said.
    const these = placedAll.filter((p) => !asleep(p.row) && faceOf(p.a) === face)
    const word = { asks: 'asking', working: 'working', monitoring: 'monitoring' }[face]
    return these.length ? `<span class="tally${face === 'asks' ? ' ask' : ''}">${avatarStack(these, all, 4)}<span><b>${these.length}</b> ${word}</span></span>` : ''
  }).join('')
  // Sleeping every finished session is offered only when memory is tight; otherwise they cost nothing
  // you need, and each one sleeps from its own menu. The same set "Sleep all" puts to sleep.
  const finished = finishedOf(placedAll)
  const n = finished.length
  const freedMb = finished.reduce((m, p) => m + (st.finished.find((f) => f.paneKey === p.a.paneKey)?.memMB ?? 0), 0)
  const tight = (snap.capacity?.verdict ?? 'ok') !== 'ok'
  const sessions = n === 1 ? 'session' : 'sessions'
  const sleepAll = tight && n > 0
    ? action('closeall', freedMb ? `Sleep all · ${size(freedMb)}` : 'Sleep all', `Sleep ${n} ${sessions}?`, ui, { icon: MOON, cls: 'pill', tip: `Sleep ${n} finished ${sessions}${freedMb ? ` to free ${size(freedMb)}` : ''}` })
    : ''
  const finishedRow = n ? `<div class="fin">${avatarStack(finished, all)}<span class="fin-n"><b>${n}</b> finished</span>${sleepAll}</div>` : ''
  // A merged, clean worktree: a card with its PR, removed with the trash button after a Yes.
  const merged = st.merged.map((m) =>
    `<div class="wt" data-tip="${esc(`${m.name}\nPR #${m.pr} merged · clean`)}"><span class="prb pr-merged">${MERGED_ICON}</span><span class="wt-main"><span class="wt-name">${esc(m.name)}</span><span class="wt-sub">#${m.pr} · merged · clean</span></span>${action(`remove:${m.workspaceId}`, '', 'Remove?', ui, { icon: TRASH, cls: 'ibtn danger', aria: `Remove ${m.name}`, tip: 'Remove worktree' })}</div>`
  ).join('')
  return `<div class="copen">
    ${memory}
    ${doing ? `<div class="cgroup"><span class="label">Agents</span><div class="tallies">${doing}</div></div>` : ''}
    ${finishedRow || merged ? `<div class="cgroup"><span class="label">Clean up</span>${finishedRow}${merged}</div>` : ''}
  </div><div class="hair"></div>`
}

function cockpit(snap: Snapshot, ui: UiState): string {
  const gauges = snap.capacity ? gaugesOf(snap.capacity) : []
  return `<div class="cockpit" data-cockpit role="button" tabindex="0" aria-expanded="${ui.cockpitOpen}">${gauges
    .map((g) => `<span class="gauge ${g.tone}" data-tip="${esc(g.tip)}" data-tone="${g.tone}" aria-label="${esc(g.tip)}">${ICON[g.icon]}${g.loading ? '<span class="refreshing"></span>' : `<span>${esc(g.text)}</span>`}</span>`)
    .join('')}${hostChip(snap, ui)}<span class="spacer"></span><span class="chev">${ICON.chev}</span></div>`
}

// ---------- paired hosts (src/hosts.ts) ----------

/** The paired hosts of the snapshot (this machine excluded); empty while none is paired. */
const pairedOf = (snap: Pick<Snapshot, 'hosts'>): HostView[] => (snap.hosts ?? []).filter((h) => h.kind === 'paired')

/** A host's state as a dot: up (filled), down (hollow, amber), checking (grey). */
const hostDot = (state: HostView['state']) => `<i class="hdot ${state}" aria-hidden="true"></i>`

/** A small host label beside a remote row's project; dashed while that host's data is stale. */
const hostLabel = (row: Pick<WorkspaceRow, 'host'>) => (row.host ? `<span class="hostlbl${row.host.stale ? ' stale' : ''}">${esc(row.host.name)}</span>` : '')

/** A remote row's age: its last activity on that host, or "seen 12m ago" while the host is stale. */
const remoteAge = (row: WorkspaceRow, now: number) =>
  row.host?.stale ? `<span class="age seen">${row.host.seenAt ? `seen ${ago(row.host.seenAt, now)} ago` : 'not seen yet'}</span>` : `<span class="age">${ago(row.lastActivityAt, now)}</span>`

const gbText = (n: number) => `${Math.round(n * 10) / 10}`

/**
 * The top bar's host chip: one host shows its state dot, name and free RAM there (dashed and
 * "unavailable" while it is down, "checking…" before its first answer); two or more fold into one
 * chip, "N hosts · K down". Nothing while no host is paired, so the bar is as it was.
 */
export function hostChip(snap: Pick<Snapshot, 'hosts'>, ui: Pick<UiState, 'hostsOpen'>): string {
  const paired = pairedOf(snap)
  if (!paired.length) return ''
  const open = ui.hostsOpen ? 'true' : 'false'
  if (paired.length === 1) {
    const h = paired[0]
    const after = h.state === 'unavailable' ? '<span class="hwhat">unavailable</span>' : h.state === 'checking' ? '<span class="hwhat">checking…</span>' : h.memory ? `<span class="hwhat">${gbText(h.memory.availableGB)} GB</span>` : ''
    const tip = h.state === 'unavailable' ? `${h.name} is unavailable${h.reason ? `: ${h.reason}` : ''}` : h.state === 'checking' ? `Checking ${h.name}` : `${h.name}${h.memory ? `: ${gbText(h.memory.availableGB)} of ${gbText(h.memory.totalGB)} GB free` : ''}`
    return `<button class="hostchip ${h.state}" data-hosts aria-expanded="${open}" data-tip="${esc(tip)}">${hostDot(h.state)}<span class="hname">${esc(h.name)}</span>${after}</button>`
  }
  const down = paired.filter((h) => h.state === 'unavailable').length
  const state: HostView['state'] = down ? 'unavailable' : paired.some((h) => h.state === 'checking') ? 'checking' : 'reachable'
  return `<button class="hostchip several ${state}" data-hosts aria-expanded="${open}" data-tip="${esc(`${paired.length} paired hosts${down ? `, ${down} unavailable` : ''}`)}">${hostDot(down ? 'unavailable' : state === 'checking' ? 'checking' : 'reachable')}<span class="hname">${paired.length} hosts</span>${down ? `<span class="hwhat down">· ${down} down</span>` : ''}</button>`
}

/** Pure: how many more agents a host's free memory holds, by the capacity formula (free after the margin, per agent). */
export function roomFor(h: Pick<HostView, 'memory'>, capacity: Pick<Capacity, 'marginGB' | 'agentGB'> | null): number | null {
  if (!h.memory) return null
  const margin = capacity?.marginGB ?? 2
  const agent = capacity?.agentGB && capacity.agentGB > 0 ? capacity.agentGB : 0.5
  return Math.max(0, Math.floor((h.memory.availableGB - margin) / agent))
}

const agentNames = (ids: string[] | null) => (ids ?? []).map((id) => { const p = providerOf(id); return p ? providerMark({ agentType: p } as AgentInfo).name : id.charAt(0).toUpperCase() + id.slice(1) })

/**
 * The Hosts card: this machine and each paired host, with its state and free RAM, its Orca version,
 * agents and worktrees, whether it takes workers and how many more agents it has room for, and what
 * its older Orca lacks. An unavailable host says when it was last seen, with how much RAM then, why
 * it is down and when it is checked next. With two or more paired hosts they sort by free RAM.
 */
export function hostsCard(snap: Pick<Snapshot, 'hosts' | 'rows' | 'capacity'>, ui: Pick<UiState, 'now'>): string {
  const paired = pairedOf(snap)
  if (!paired.length) return ''
  const local = (snap.hosts ?? []).filter((h) => h.kind === 'local')
  const several = paired.length >= 2
  const free = (h: HostView) => (h.state === 'reachable' || h.kind === 'local') && h.memory ? h.memory.availableGB : -1
  const hosts = several ? [...local, ...paired].sort((a, b) => free(b) - free(a)) : [...local, ...paired]
  // A paired host's count is its own inventory (worktreeCount): the rows leave out the host's own chats.
  const worktrees = (h: HostView) => h.kind === 'paired' && typeof h.worktreeCount === 'number' ? h.worktreeCount
    : new Set(snap.rows.filter((r) => (h.kind === 'local' ? !r.host && !r.folderOf && !r.bot : r.host?.id === h.id)).map((r) => r.id)).size
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const entry = (h: HostView) => {
    const n = worktrees(h)
    const mem = h.memory ? `${gbText(h.memory.availableGB)} of ${gbText(h.memory.totalGB)} GB free` : ''
    if (h.state === 'unavailable') {
      const seen = h.seenAt ? `Last seen ${ago(h.seenAt, ui.now)} ago${mem ? ` with ${mem}` : ''}.` : 'Not seen yet.'
      const why = h.reason ? ` ${h.reason.charAt(0).toUpperCase()}${h.reason.slice(1).replace(/\.?$/, '.')}` : ''
      const next = h.nextCheckAt ? ` Next check in ${until(h.nextCheckAt, ui.now)}.` : ''
      return `<div class="host down">${hostDot('unavailable')}<span class="hn">${esc(h.name)}</span><span class="hv down">unavailable</span></div>
        <div class="hsub">${esc(`${seen}${why}${next}`)}</div>
        <div class="hsub faint">New work cannot start there until it is back.${n ? ` ${esc(count(n, 'worktree'))} kept as last seen.` : ''}</div>`
    }
    if (h.state === 'checking') {
      return `<div class="host">${hostDot('checking')}<span class="hn">${esc(h.name)}</span><span class="hv">checking…</span></div>
        <div class="hsub">${esc(h.seenAt ? `Last seen ${ago(h.seenAt, ui.now)} ago${mem ? ` with ${mem}` : ''}; first check of this session pending.` : 'First check pending.')}${n ? ` ${esc(count(n, 'worktree'))} kept as last seen.` : ''}</div>`
    }
    const facts = [h.version && `Orca ${h.version}`, agentNames(h.agents).join(', '), count(n, 'worktree'), h.kind === 'paired' && h.remoteWorkers === true && 'takes workers', h.kind === 'paired' && h.remoteWorkers === false && 'cannot take workers (older Orca)'].filter(Boolean).join(' · ')
    const room = h.kind === 'paired' ? roomFor(h, snap.capacity) : null
    const limits = h.kind === 'paired' && h.limits?.length ? `Older Orca: no ${h.limits.length > 1 ? `${h.limits.slice(0, -1).join(', ')} or ${h.limits.at(-1)}` : h.limits[0]}` : ''
    const notes = [room !== null && `<span class="hnote">${room ? `Room for ${count(room, 'more agent')}` : 'No room for another agent'}</span>`, limits && `<span class="hnote warn">${esc(limits)}</span>`].filter(Boolean).join('')
    return `<div class="host">${hostDot('reachable')}<span class="hn">${esc(h.name)}</span><span class="hv">${esc(mem)}</span></div>
      ${facts ? `<div class="hsub">${esc(facts)}</div>` : ''}${notes ? `<div class="hnotes">${notes}</div>` : ''}`
  }
  const checked = paired.map((h) => h.checkedAt ?? 0).reduce((a, b) => Math.max(a, b), 0)
  const right = several ? 'most free RAM first' : checked ? `checked ${Math.max(0, Math.round((ui.now - checked) / 1000)) < 60 ? `${Math.max(0, Math.round((ui.now - checked) / 1000))} s` : ago(checked, ui.now)} ago` : 'checking…'
  // The host on top of the list (most free RAM, with several) is the one to name.
  const up = hosts.find((h) => h.kind === 'paired' && h.state === 'reachable')
  const how = up ? `<div class="hhow">To start work there, tell a coordinator: "do it on ${esc(up.name)}". Flow never moves work to another host by itself.</div>` : ''
  return `<div class="hosts" role="region" aria-label="Hosts"><div class="hhead"><span class="label">Hosts</span><span class="hright">${esc(right)}</span></div>${hosts.map((h) => `<div class="hentry">${entry(h)}</div>`).join('<div class="hsep"></div>')}${how}</div>`
}

// ---------- automations (Settings → Features → Automations) ----------

/** A small clock: an automation's mark on its coordinator's line, its fold line and its avatar's badge. */
export const CLOCK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M8 5v3.3l2.1 1.3"/></svg>'

/** Automations shows only while its switch is on and the snapshot carries them (an older snapshot has none). */
export const automationsOn = (snap: Pick<Snapshot, 'features' | 'automations'>): boolean => snap.features?.automations === true && Array.isArray(snap.automations)

/** The automations under a coordinator (by key), or under You (null: no owner, or an owner not among the coordinators). */
export function automationsUnder(snap: Pick<Snapshot, 'features' | 'automations' | 'coordinators'>, key: string | null): AutomationView[] {
  if (!automationsOn(snap)) return []
  const known = new Set(snap.coordinators.map((c) => c.key))
  return snap.automations!.filter((a) => (key === null ? !a.ownerKey || !known.has(a.ownerKey) : a.ownerKey === key))
}

/** An automation's run session: the automation it belongs to and the run (its host's pane key, number and status). */
export type AttachedRun = { automation: AutomationView; pane: AutomationPane }

/** The pane key the host itself lists: a paired host's rows carry it namespaced (`<host id>|<pane key>`, hostKey). */
export const rawPane = (row: Pick<WorkspaceRow, 'host'>, paneKey: string): string =>
  row.host && paneKey.startsWith(`${row.host.id}|`) ? paneKey.slice(row.host.id.length + 1) : paneKey

/**
 * A lookup from a session (its row and agent) to the automation run it is, or null. A session is an automation's run
 * only by durable proof: its pane key equals the `terminalPaneKey` of a run of an automation ON THE SAME HOST (this
 * Mac's rows against this Mac's automations, a paired host's rows, with the host's own pane key, against that host's).
 * Never by title, prompt, worktree, agent or model, and never across hosts. A run without a pane key (a legacy run)
 * proves nothing, and with Automations off (automationsOn) nothing is attached: every session stays in its place.
 */
export function attachedLookup(snap: Pick<Snapshot, 'features' | 'automations'>): (row: Pick<WorkspaceRow, 'host'>, a: Pick<AgentInfo, 'paneKey'>) => AttachedRun | null {
  const byPane = new Map<string, AttachedRun>()
  if (automationsOn(snap)) {
    for (const automation of snap.automations!) for (const pane of automation.panes ?? []) {
      const key = JSON.stringify([automation.host.id, pane.paneKey])
      if (!byPane.has(key)) byPane.set(key, { automation, pane })
    }
  }
  return (row, a) => (byPane.size ? byPane.get(JSON.stringify([row.host?.id ?? 'local', rawPane(row, a.paneKey)])) ?? null : null)
}

/**
 * The session of an automation's newest run that is still listed on this Mac (its workspace and terminal), or null: the
 * "Open last run" button opens it in place of the workspace alone. Only this Mac's: a paired host's sessions open from
 * Orca's own sidebar (remoteRefusal), so its automations keep opening the workspace.
 */
export function runSession(snap: Pick<Snapshot, 'rows'>, a: Pick<AutomationView, 'host' | 'panes'>): { workspaceId: string; terminal: string } | null {
  if (a.host.id !== 'local') return null
  for (const pane of a.panes ?? []) {
    for (const row of snap.rows) {
      const agent = row.host ? undefined : row.agents.find((x) => x.paneKey === pane.paneKey && x.terminal)
      if (agent) return { workspaceId: row.id, terminal: agent.terminal! }
    }
  }
  return null
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "09:00" today (or "today 09:00" with `today`), "tomorrow 09:00", "yesterday 21:00", "Mon 09:00" within a week, else "3 Dec 09:00". */
export function clockWords(t: number, now: number, today = false): string {
  const d = new Date(t)
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(d) - day(new Date(now))) / 86_400_000)
  if (diff === 0) return today ? `today ${clock}` : clock
  if (diff === 1) return `tomorrow ${clock}`
  if (diff === -1) return `yesterday ${clock}`
  if (Math.abs(diff) < 7) return `${DAY_NAMES[d.getDay()]} ${clock}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${clock}`
}

/** A run's status in a few words: done, started, running, skipped (precheck), failed… */
export function runStatusWords(status: string): string {
  return ({ completed: 'done', dispatched: 'started', running: 'running', skipped_precheck: 'skipped (precheck)', queued: 'queued', pending: 'queued' } as Record<string, string>)[status] ?? status.replace(/_/g, ' ')
}

const runOk = (status: string) => status === 'completed' || status === 'dispatched' || status === 'running'

/** Pure: how many are on, off and failed. */
export function automationCounts(list: AutomationView[]): { on: number; off: number; failed: number } {
  return { on: list.filter((a) => a.enabled).length, off: list.filter((a) => !a.enabled).length, failed: list.filter((a) => a.failed).length }
}

/** The clock and count on a coordinator's line: "1 failed" in red, else "3 on", else "2 off". */
export function automationCount(list: AutomationView[]): string {
  if (!list.length) return ''
  const n = automationCounts(list)
  const text = n.failed ? `${n.failed} failed` : n.on ? `${n.on} on` : `${n.off} off`
  const tip = [`${n.on} on`, n.off && `${n.off} off`, n.failed && `${n.failed} failed`].filter(Boolean).join(' · ')
  return `<span class="acount${n.failed ? ' bad' : ''}" data-tip="${esc(`Automations: ${tip}`)}">${CLOCK}${esc(text)}</span>`
}

/** On ones by next run (unknown last), then off ones; each group keeps its name order when tied. */
export function automationOrder(list: AutomationView[]): AutomationView[] {
  const next = (a: AutomationView) => a.nextRunAt ?? Number.MAX_SAFE_INTEGER
  return [...list].sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.enabled ? next(a) - next(b) : 0) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

const lastAt = (a: AutomationView) => a.runs[0]?.at ?? 0

/**
 * Pure: the old copies: an off automation whose display name and owner match one on another host that is on,
 * or that ran more recently. They fold into one line per host; the rest stay rows.
 */
export function oldCopies(list: AutomationView[]): { rows: AutomationView[]; copies: { host: AutomationView['host']; items: AutomationView[] }[] } {
  const isCopy = (a: AutomationView) => !a.enabled && list.some((b) => b !== a && b.host.id !== a.host.id && b.name === a.name && b.ownerKey === a.ownerKey && (b.enabled || lastAt(b) > lastAt(a)))
  const copies = new Map<string, { host: AutomationView['host']; items: AutomationView[] }>()
  const rows: AutomationView[] = []
  for (const a of list) {
    if (!isCopy(a)) { rows.push(a); continue }
    const g = copies.get(a.host.id) ?? { host: a.host, items: [] }
    g.items.push(a)
    copies.set(a.host.id, g)
  }
  return { rows, copies: [...copies.values()] }
}

/** The muted summary on the fold line: "3 on · next x batch 09:00 on caca", "2 off", "3 on · 1 failed". */
export function automationSummary(list: AutomationView[], now: number): string {
  const n = automationCounts(list)
  const head = n.on ? `${n.on} on` : `${n.off} off`
  if (n.failed) return `${head} · ${n.failed} failed`
  const next = automationOrder(list).find((a) => a.enabled && a.nextRunAt !== null && !a.stale)
  if (!next || next.nextRunAt === null) return head
  const where = new Set(list.map((a) => a.host.id)).size > 1 || next.host.id !== 'local' ? ` on ${next.host.name}` : ''
  return `${head} · next ${next.name} ${clockWords(next.nextRunAt, now)}${where}`
}

/** An automation's second line: its last run and next one, why it failed, or when its host was last seen. */
export function automationLine(a: AutomationView, now: number): string {
  const last = a.runs[0]
  if (a.stale) return a.seenAt ? `seen ${ago(a.seenAt, now).replace(/m$/, ' min').replace(/h$/, ' h').replace(/d$/, ' d')} ago` : 'not seen yet'
  if (a.failed && last) {
    const what = last.runNumber !== null ? `Run ${last.runNumber}` : 'Last run'
    const at = last.at ? ` at ${clockWords(last.at, now)}` : ''
    return `${what} failed${at}: ${last.error ?? runStatusWords(last.status)}`
  }
  const next = a.enabled && a.nextRunAt ? ` · next ${clockWords(a.nextRunAt, now)}` : ''
  if (!last) return a.enabled ? `Never ran${next}` : 'Off · never ran'
  const when = last.at ? clockWords(last.at, now) : 'earlier'
  if (!a.enabled) return last.trigger === 'manual' ? `Off · you ran it by hand at ${when}, ${runStatusWords(last.status)}` : `Off · last ran ${when}, ${runStatusWords(last.status)}`
  return `Last ran ${when}, ${runStatusWords(last.status)}${next}`
}

/** The automation's agent as agent rows show it: the provider's mark and name (Claude, Codex). */
function automationChip(agent: string | null): string {
  if (!agent) return ''
  const { name, mark } = providerMark({ agentType: agent } as AgentInfo)
  const label = providerOf(agent) ? name : agent
  return `<span class="mbadge" aria-label="${esc(label)}">${mark}<span class="mn">${esc(label)}</span></span>`
}

/** A 20 px round avatar in the coordinator's color with a clock badge (muted while off), ringed red when its last run failed. */
export function automationAvatar(a: AutomationView, color: string, size = 20): string {
  const face: Face = a.failed ? 'failed' : !a.enabled ? 'idle' : a.runs[0]?.status === 'running' ? 'working' : 'done'
  const tip = a.failed ? 'Last run failed' : a.enabled ? 'On' : 'Off'
  return `<span class="who aav${a.failed ? ' failed' : ''}${a.enabled ? '' : ' off'}" data-tip="${esc(tip)}">${character(color, 'solo', face, size, false)}<i class="aclock">${CLOCK}</i></span>`
}

const autoHost = (a: AutomationView) => (a.host.id === 'local' ? '' : hostLabel({ host: { ...a.host, stale: a.stale } }))

/** One automation as a row, like an agent row: avatar, agent chip, name, host, schedule; its last and next run below. */
function automationRow(a: AutomationView, color: string, ui: UiState, multiHost: boolean, depth: number): string {
  const open = ui.automationOpen === a.key
  const here = a.host.id === 'local' && multiHost ? '<span class="soft">This Mac</span>' : ''
  const cls = `item auto${a.enabled ? '' : ' off'}${a.stale ? ' stale' : ''}${a.failed ? ' failed' : ''}${depth ? ' indent' : ''}`
  const row = `<button class="${cls}" data-auto="${esc(a.key)}" aria-expanded="${open}">${automationAvatar(a, color)}<span class="abody"><span class="aline">${automationChip(a.agent)}<span class="t">${esc(a.name)}</span><span class="r">${autoHost(a)}${here}<span class="soft asched">${esc(a.schedule)}</span></span></span><span class="asub${a.failed && !a.stale ? ' bad' : ''}">${esc(automationLine(a, ui.now))}</span></span></button>`
  return open ? row + automationCard(a, ui) : row
}

/**
 * The card under a clicked automation, like the Hosts card: its name and host, what it does and when, its last
 * three runs, Run now, Turn off or on and Open last run, and who to tell to change it.
 */
export function automationCard(a: AutomationView, ui: Pick<UiState, 'now' | 'status'>): string {
  const state = a.enabled ? 'On' : 'Off'
  const facts = [state, a.schedule, a.agent || a.path ? `${a.agent ? (providerOf(a.agent) ? providerMark({ agentType: a.agent } as AgentInfo).name : a.agent) : 'An agent'}${a.path ? ` in ${a.path}` : ''}` : '', a.missedRun].filter(Boolean).join(' · ')
  const runs = a.runs.slice(0, 3).map((r) => {
    const mark = runOk(r.status) && !r.error ? '<span class="rmark ok">✓</span>' : r.status === 'skipped_precheck' ? '<span class="rmark skip">–</span>' : '<span class="rmark bad">✗</span>'
    const words = [r.runNumber !== null ? `Run ${r.runNumber}` : 'Run', r.at ? clockWords(r.at, ui.now, true) : null].filter(Boolean).join(' · ')
    const how = [r.trigger === 'manual' ? 'by hand' : r.trigger === 'scheduled' ? 'scheduled' : null, runOk(r.status) && !r.error ? null : runStatusWords(r.status)].filter(Boolean).join(' · ')
    return `<div class="arun">${mark}<span>${esc(words)}</span>${how ? `<span class="soft">${esc(how)}</span>` : ''}</div>`
  }).join('')
  const status = ui.status.get(`automation:${a.key}`)
  const said = status ? `<div class="astatus ${status.tone}">${status.tone === 'pending' ? '<span class="refreshing"></span>' : ''}${esc(status.text)}</div>` : ''
  const stale = a.stale ? `<div class="hsub faint">${esc(a.seenAt ? `As seen ${ago(a.seenAt, ui.now)} ago; ${a.host.name} is not answering now.` : `${a.host.name} has not answered yet.`)}</div>` : ''
  const tell = a.owner ? `To change its prompt or schedule, or remove it, tell the ${a.owner} coordinator.` : 'To change its prompt or schedule, or remove it, tell a coordinator.'
  return `<div class="hosts acard" role="region" aria-label="${esc(a.name)}"><div class="ahead"><span class="hn">${esc(a.name)}</span>${a.host.id === 'local' ? '<span class="soft">This Mac</span>' : autoHost(a)}</div>
    <div class="hsub">${esc(facts)}</div>${stale}
    <div class="label">Recent runs</div>${runs || '<div class="hsub faint">It has not run yet.</div>'}
    ${said}<div class="jumps"><button class="jump" data-auto-act="run" data-key="${esc(a.key)}">Run now</button><button class="jump" data-auto-act="${a.enabled ? 'off' : 'on'}" data-key="${esc(a.key)}">${a.enabled ? 'Turn off' : 'Turn on'}</button><button class="jump" data-auto-last="${esc(a.key)}"${a.runs[0]?.workspaceId ? '' : ' aria-disabled="true"'}>Open last run</button></div>
    <div class="hhow">${esc(tell)}</div></div>`
}

/** The fold key of a coordinator's automations (open while it is in ui.unfolded: folded by default). */
export const automationsKey = (key: string) => `automations:${key}`

/**
 * A coordinator's (or You's) automations under its line: one folded summary line, and while open its automations
 * as rows (on ones by next run, then off ones dimmed; old copies folded per host into one muted line).
 */
export function automationsBlock(list: AutomationView[], key: string, color: string, ui: UiState): string {
  if (!list.length) return ''
  const fold = automationsKey(key)
  const open = ui.unfolded.has(fold)
  const summary = automationSummary(list, ui.now)
  const head = `<button class="item autosum" data-auto-fold="${esc(fold)}" aria-expanded="${open}"><span class="achev">${ICON.chev}</span><span class="aclockicon">${CLOCK}</span><span class="t"><b>Automations</b> <span class="muted">${esc(summary)}</span></span></button>`
  if (!open) return `<div class="autos">${head}</div>`
  const multiHost = new Set(list.map((a) => a.host.id)).size > 1
  const { rows, copies } = oldCopies(list)
  const body = automationOrder(rows).map((a) => automationRow(a, color, ui, multiHost, 1)).join('')
  const folded = copies.map((g) => {
    const k = `copies:${key}:${g.host.id}`
    const shown = ui.unfolded.has(k)
    const line = `<button class="item autocopies indent" data-auto-fold="${esc(k)}" aria-expanded="${shown}"><span class="t muted">+ ${g.items.length} old ${g.items.length === 1 ? 'copy' : 'copies'} on ${esc(g.host.name)}, all off</span></button>`
    return shown ? line + automationOrder(g.items).map((a) => automationRow(a, color, ui, multiHost, 1)).join('') : line
  }).join('')
  return `<div class="autos">${head}${body}${folded}</div>`
}

/** Up next's automation items: each failed automation, newest failure first. */
export function failedAutomations(snap: Pick<Snapshot, 'features' | 'automations'>): AutomationView[] {
  if (!automationsOn(snap)) return []
  return snap.automations!.filter((a) => a.failed).sort((a, b) => lastAt(b) - lastAt(a))
}

/** A failed automation in Up next: "<name> failed", its host, owner and its level; the error, Open run and Ask its coordinator. */
function failedAutomationItem(a: AutomationView, coordinators: Coordinator[], ui: UiState, open: boolean): string {
  const key = `auto:${a.key}`
  const c = a.ownerKey ? coordinators.find((x) => x.key === a.ownerKey) : undefined
  const level = c?.session?.summary?.priority
  const who = c ? c.name : 'You'
  const head = `<button class="item" data-brief="${esc(key)}" aria-expanded="${open}">${automationAvatar(a, c ? coordinatorColor(c) : NEUTRAL)}<span class="t${open ? ' strong' : ''}">${esc(`${a.name} failed`)}</span><span class="r">${autoHost(a)}${esc(who)}${level ? ` · ${level}` : ''}</span></button>`
  if (!open) return head
  const last = a.runs[0]
  const what = `${last?.runNumber != null ? `Run ${last.runNumber}` : 'Its last run'} failed${last?.at ? ` · ${clockWords(last.at, ui.now, true)}` : ''}`
  const ask = c ? `<button class="jump" data-coordinator="${esc(c.key)}">Ask ${esc(c.name)}'s coordinator</button>` : ''
  return `${head}<div class="brief"><div class="glance"><span class="kicker">${esc(what)}</span><span>${esc(last?.error ?? runStatusWords(last?.status ?? 'failed'))}</span></div><div class="jumps"><button class="jump" data-auto-last="${esc(a.key)}">Open run</button>${ask}</div></div>`
}

// ---------- update button (top bar, left of search) ----------

const UPDATE_ICON = {
  download: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 13.25h10"/></svg>',
  check: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  warning: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5 14 13H2Z"/><path d="M8 6.5v3"/><circle cx="8" cy="11.2" r=".4" fill="currentColor"/></svg>',
  error: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.75"/><path d="M8 5v3.5"/><circle cx="8" cy="10.9" r=".4" fill="currentColor"/></svg>'
}

/**
 * The top bar's update button, just left of search; empty when there is nothing to update. A new
 * release shows a download arrow with an accent dot; the rest say how the update went.
 */
const approvalAccess = (s: { version: string; reason: string; command: string }) => { const a = approvalSummary(s).access; return a ? `: ${a}` : '' }
export function updateButton(state: UpdateState | undefined): string {
  if (!state || state.kind === 'none') return ''
  const v = state.version
  const button = (cls: string, tip: string, inner: string, tone = '') =>
    `<button class="icon update ${cls}" data-update="${cls}" data-tip="${esc(tip)}"${tone ? ` data-tone="${tone}"` : ''} aria-label="${esc(tip.replace(/\n/g, ' '))}">${inner}</button>`
  switch (state.kind) {
    case 'available':
    case 'confirm':
      return button('available', `Update Orca Flow to ${v}`, `${UPDATE_ICON.download}<span class="dot"></span>`, 'ask')
    case 'updating':
      return button('updating', `Updating Orca Flow to ${v}…`, '<span class="refreshing"></span>')
    case 'updated':
      return button('updated', `Orca Flow updated to ${v}`, UPDATE_ICON.check)
    case 'approval':
      return button('approval', `Orca Flow ${v} needs your approval${approvalAccess(state)}. Click for details.`, UPDATE_ICON.warning, 'warn')
    case 'failed':
      return button('failed', `Update to ${v} failed: ${state.reason}\nClick to try again`, UPDATE_ICON.error, 'danger')
  }
}

// ---------- up next ----------

/**
 * Everything asking you, most urgent first: the worktrees whose agents ask, plus a row for each
 * coordinator whose own session asks (coordinators live outside the worktree rows). The tree's
 * badges, Up next, the status bar and jump-to-next all read this one list. A slept folder lead
 * (asleep) is in none of them, whatever ask its last summary or state claimed: like the tree, they
 * leave it out.
 */
export function askingRows(snap: SnapLike): WorkspaceRow[] {
  const own = snap.coordinators.flatMap((c) => {
    // A member is answerable only while its chat is open (agent present): the current one wakes the
    // coordinator when it is closed (asleep), and a still-open other one is jumped to. A closed
    // non-current member's ask is past history and never queues (its history stays in Sessions).
    const sources = c.members ? c.members.flatMap((m) => m.agent || m.id === c.sessions?.current ? [{ a: m.agent ?? m.lastAgent, id: m.id, workspaceId: m.workspaceId, asleep: !m.agent }] : []) : c.session ? [{ a: c.session, id: undefined, workspaceId: c.workspaceId, asleep: false }] : []
    return sources.filter((m) => m.a && asksYou(m.a)).map((m): WorkspaceRow => ({
      id: m.workspaceId ?? `coordinator:${c.key}`, name: c.name, branch: null, repo: c.repos.length === 1 ? c.repos[0] : c.name, path: null,
      main: true, agents: [m.a!], state: m.a!.state, priority: m.a!.summary?.priority ?? null, card: null, parentId: null,
      liveTerminals: m.asleep ? 0 : 1, pinned: false, unread: false, active: !m.asleep && m.id === c.sessions?.current && Boolean(c.active), workspaceStatus: null,
      lastActivityAt: m.a!.summary?.updatedAt ?? null, createdAt: 0, pr: null, coordinator: c.key, queueKey: askKey({ id: m.workspaceId ?? `coordinator:${c.key}` } as WorkspaceRow, m.a!), coordinatorMember: m.id
    }))
  })
  // A paired host's agent that asks lands here like a local one (its jump says where it opens).
  return waitingQueue([...snap.rows.filter((r) => !asleep(r)), ...own, ...botChatRows(snap)])
}

/** What the queue reads: the rows, the coordinators and, when known, the bots. */
type SnapLike = Pick<Snapshot, 'rows' | 'coordinators'> & Pick<Partial<Snapshot>, 'bots'>

/**
 * A bot chat needs you only while Orca says its turn is stopped on you: a permission prompt
 * (blocked) or its pending question tool (waiting). A bot whose turn ended is idle, waiting for its
 * next message or run, even when its last reply ends in a question: nothing to do there.
 */
export const botNeedsYou = (a: AgentInfo) => a.state === 'blocked' || a.state === 'waiting'

/** The summarizer's ask never counts for a bot chat (see botNeedsYou): only Orca's own state does. */
const withoutSummaryAsk = (a: AgentInfo): AgentInfo =>
  a.summary ? { ...a, summary: { ...a.summary, needs: { type: 'none', ask: '', options: [] }, glance: undefined, reply: undefined, status: undefined } } : a

/**
 * A row for each bot chat that needs you (botNeedsYou), standing for that chat in the queue: named
 * after the bot, opening the chat's workspace. Bot workspaces are not among the ordinary rows (the
 * Bots section shows them), so this is how such a chat reaches Up next, the status bar and jump-to-next.
 */
export function botChatRows(snap: Pick<Partial<Snapshot>, 'bots'>): WorkspaceRow[] {
  return (snap.bots ?? []).flatMap((b) => b.chats.filter((c) => botNeedsYou(c.agent)).map(({ agent, workspaceId }): WorkspaceRow => {
    const a = withoutSummaryAsk(agent)
    return {
      id: workspaceId, name: b.name, branch: null, repo: 'Bots', path: null, main: false, agents: [a], state: a.state,
      priority: a.summary?.priority ?? null, card: null, parentId: null, liveTerminals: a.live === false ? 0 : 1, pinned: false, unread: false,
      active: false, workspaceStatus: null, lastActivityAt: a.summary?.updatedAt ?? null, createdAt: 0, pr: null, bot: b.name,
      queueKey: askKey({ id: workspaceId } as WorkspaceRow, a)
    }
  }))
}

/**
 * Up next's order: every ask that stops work, most urgent first, then the asks needed only later
 * (laterAsk), from finished turns and from working agents alike.
 */
export function upNextOrder(snap: SnapLike): Placed[] {
  const queued = askingRows(snap).flatMap((row) => row.agents.filter(asksYou).map((a) => ({ a, row })))
  const working = snap.rows.filter((r) => !asleep(r)).sort(byUrgency).flatMap((row) => row.agents.filter((a) => a.state === 'working' && laterAsk(a)).map((a) => ({ a, row })))
  const later = [...queued.filter((p) => laterAsk(p.a)), ...working].sort((x, y) => byUrgency(x.row, y.row))
  return [...queued.filter((p) => !laterAsk(p.a)), ...later]
}

function upNext(placed: Placed[], all: AgentInfo[], coordinators: Coordinator[], ui: UiState, bots: Bot[] = [], autos: AutomationView[] = [], attached: (row: WorkspaceRow, a: AgentInfo) => AttachedRun | null = () => null): string {
  if (placed.length === 0 && autos.length === 0) return ''
  const items = placed.map((p, i) => {
    const key = askKey(p.row, p.a)
    const open = (i === 0 && !ui.closed.has(key)) || ui.opened.has(key)
    // A bot's chat wears the bot's avatar, its name and its group; it opens the chat's workspace.
    const bot = p.row.bot ? bots.find((b) => b.name === p.row.bot) : undefined
    if (bot) {
      const kind = askKindOf(p.a)
      const head = `<button class="item" data-brief="${esc(key)}" aria-expanded="${open}">${tipped(botCharacter(bot, 'asks', kind), ASK_TIP[kind], ASK_TONE[kind])}<span class="t${open ? ' strong' : ''}">${esc(bot.name)}</span><span class="r">${esc(botGroupName(bot, coordinators))}${p.row.priority ? ` · ${p.row.priority}` : ''}</span></button>`
      if (!open) return head
      const about = aboutOf(p)
      return `${head}<div class="brief">${about ? `<div class="about">${esc(about)}</div>` : ''}<div class="glance"><span class="kicker">${esc(needsLabel(p))}</span><span>${esc(glanceOf(p))}</span>${replyOf(p) ? `<span class="reply">Reply: ${esc(replyOf(p))}</span>` : ''}</div><div class="jumps"><button class="jump" ${openAttrs(p)}>Jump to session</button></div></div>`
    }
    // A coordinator's own ask wears its character and opens like its row in the tree.
    const c = p.row.coordinator ? coordinators.find((x) => x.key === p.row.coordinator) : undefined
    const who = c
      ? tipped(character(c.look?.color ?? (c.repos.length === 1 ? colorOf(c.repos[0]) : NEUTRAL), c.look?.shape ?? 'pentagon', 'asks', 20, true, askKindOf(p.a)), ASK_TIP[askKindOf(p.a)], ASK_TONE[askKindOf(p.a)])
      : agentCharacter(p.a, p.row, all)
    const menu = c ? `coordinator:${c.key}` : `agent:${p.a.paneKey}`
    // An automation's run session names its automation and run in place of a coordinator it never had.
    const run = c ? null : attached(p.row, p.a)
    const where = run ? `${run.automation.name} · ${run.pane.runNumber !== null ? `run ${run.pane.runNumber}` : 'automation run'}` : c ? !p.row.coordinatorMember ? 'coordinator' : `${p.a.agentType ?? 'Unknown provider'} · ${p.row.coordinatorMember === c.sessions?.current ? 'current session' : 'other session'}` : coordinatorName(p.a.coordinator, coordinators)
    const head = `<button class="item" data-brief="${esc(key)}" data-menu="${esc(menu)}" aria-expanded="${open}">${who}<span class="t${open ? ' strong' : ''}">${esc(c ? c.name : nameOf(p.a, p.row))}</span><span class="r">${rowStatus(ui, menu) ?? `${hostLabel(p.row)}${esc(where)}${p.row.priority ? ` · ${p.row.priority}` : ''}`}</span></button>`
    if (!open) return head
    const about = aboutOf(p)
    // A paired host's session opens only in Orca's own sidebar: the button says where, and opens nothing.
    const jump = p.row.host && !p.row.openId && !p.a.hostTerminal
      ? `<button class="jump" aria-disabled="true" data-remote-jump data-tip="${esc(remoteTip(p.row))}">Open in Orca's sidebar, under ${esc(p.row.host.name)}</button>`
      : `<button class="jump" ${openAttrs(p)}>Jump to session</button>`
    return `${head}<div class="brief">${about ? `<div class="about">${esc(about)}</div>` : ''}<div class="glance"><span class="kicker">${esc(needsLabel(p))}</span><span>${esc(glanceOf(p))}</span>${replyOf(p) ? `<span class="reply">Reply: ${esc(replyOf(p))}</span>` : ''}</div><div class="jumps">${jump}${reviewPr(p)}</div></div>`
  })
  // A failed automation follows the asks: it stops nothing running, but wants a look today.
  const failed = autos.map((a, j) => {
    const key = `auto:${a.key}`
    return failedAutomationItem(a, coordinators, ui, (placed.length + j === 0 && !ui.closed.has(key)) || ui.opened.has(key))
  })
  const folded = ui.upNextFolded
  const head = `<div class="sechead"><button class="label lfold" data-ufold aria-expanded="${!folded}">${ICON.chev}<span>Up next · ${placed.length + autos.length}</span></button></div>`
  return `<section class="upnext">${head}${folded ? '' : `<div class="group">${[...items, ...failed].join('')}</div>`}</section>`
}

// ---------- your coordinators ----------

/**
 * The worktree's PR as its number, colored the way Orca's own workspace card colors it: an open PR
 * by its checks (failed red, pending yellow, passed green), anything else by its state (merged
 * purple, closed and draft grey). The tooltip says the state and the title; a click opens the PR.
 */
export function prBadge(pr: WorkspaceRow['pr']): string {
  if (!pr) return ''
  const state = pr.state === 'merged' || pr.state === 'closed' || pr.state === 'draft' ? pr.state : 'open'
  const tone = state === 'open' ? { failure: 'fail', pending: 'pending', success: 'ok', cancelled: 'closed' }[pr.checks ?? 'success'] ?? 'ok' : state
  const word = state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : state === 'draft' ? 'draft' : pr.checks === 'failure' ? 'checks failed' : pr.checks === 'pending' ? 'checks pending' : 'open'
  const tip = `PR #${pr.number} ${word}${pr.title ? `\n${pr.title}` : ''}`
  return `<span class="pr pr-${tone}" role="link" data-pr="${esc(pr.url)}" data-tip="${esc(tip)}" aria-label="${esc(`PR #${pr.number} ${word}`)}">#${pr.number}</span>`
}

/**
 * How many branch colors there are (panel.css --c0..--c2). Any two branches can sit in neighboring
 * lanes, so the palette was validated all-pairs (the dataviz validator, both modes): three is the
 * most that pass.
 */
export const BRANCH_COLORS = 3
/** A branch's color slot: stable for the same repo and branch, so rows on one branch share it. */
export const branchColor = (repo: string, branch: string) => hashOf(`${repo}\n${branch}`) % BRANCH_COLORS

/** A long-lived branch (a main checkout's main or dev) draws neutral lines, not a color. */
const BASE_BRANCH = /^(main|master|dev|develop|development|trunk|staging)$/

/** The color a row's tree lines wear: its branch's, or none (neutral) without one or on a long-lived one. */
export const laneColor = (row: Pick<WorkspaceRow, 'repo' | 'branch'>): number | null =>
  row.branch && !BASE_BRANCH.test(row.branch) ? branchColor(row.repo, row.branch) : null
const branchAttr = (row: Pick<WorkspaceRow, 'repo' | 'branch'>) => {
  const c = laneColor(row)
  return c === null ? '' : ` data-branch="${c}"`
}

/** A merged PR's icon, on the cockpit's clean-up cards. */
const MERGED_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/></svg>'

/**
 * Whether an agent's row wears the current border: its pane is in front in the focused workspace,
 * so its lead, its workers and other agents in that worktree are not. When Orca told only which
 * workspace is focused (focused is null), the worktree's lead stands for it.
 */
export function isCurrent(a: AgentInfo, row: WorkspaceRow, focused: string[] | null | undefined): boolean {
  if (!row.active) return false
  if (focused) return focused.includes(a.paneKey)
  return worktreeLead(row)?.paneKey === a.paneKey
}

/** The agent no other agent in its worktree dispatched (rank.ts; goals-view.ts uses it too). */
export { worktreeLead }

/** A coordinator's row is current when its own session's tab is in front (or, focus known only by workspace, its folder is focused). */
const coordinatorCurrent = (c: Coordinator, focused: string[] | null | undefined) =>
  Boolean(c.active) && (focused ? !!c.session && focused.includes(c.session.paneKey) : true)

/**
 * What a chat's node in the tree says (src/lines.ts): asking, working, monitoring, done while its
 * work is still in flight, or finished.
 */
export function nodeOf(a: AgentInfo, row: WorkspaceRow, all: AgentInfo[]): NodeState {
  if (asleep(row)) return 'sleeping'
  const face = faceOf(a)
  return face === 'asks' ? 'asking' : face === 'working' ? 'working' : face === 'monitoring' ? 'monitoring' : inFlight(a, row, all) ? 'done' : 'finished'
}

/**
 * A working (or monitoring) chat's ring carries a shimmer that travels around it, in place of the
 * character's spinning badge (panel.css .beam, still under prefers-reduced-motion).
 */
const beam = (node: NodeState) => (BEAMS.includes(node) ? `<i class="beam b-${node}" aria-hidden="true"></i>` : '')

/** The focused row's mark: a slim bar on its left edge, in its branch's color (panel.css .fb). */
const FOCUS = '<i class="fb" aria-hidden="true"></i>'

function agentLine(p: Placed, all: AgentInfo[], coordinators: Coordinator[], soft: boolean, lead: Placed | undefined, ui: UiState, done = false, current = false, deco = '', mixed = false, depth = lead ? 1 : 0, umbrella?: Rollup): string {
  const status = rowStatus(ui, `agent:${p.a.paneKey}`)
  const indent = Boolean(lead)
  // The worktree's Linear issue, on the right of the row that stands for the worktree.
  const own = !lead || lead.row.id !== p.row.id
  const chip = p.row.linearIssue && own ? idChip(p.row.linearIssue, p.row.linearLink) : ''
  // The title gets the room: on the right only the Linear issue, the PR's number, the project and
  // the age. A worker nested under its lead in the same worktree shows none of them (its lead's row
  // does; the branch's color on the lines groups them); one in a worktree of its own shows that
  // worktree's issue and PR.
  // A paired host's row always says which host and project it is on, nested or not, and how old its
  // data is: its own last activity there, or while the host is stale when it was last seen.
  const right = status ?? (p.row.host ? `${chip}${prBadge(p.row.pr)}${hostLabel(p.row)}<span class="soft">${esc(p.row.repo)}</span>${remoteAge(p.row, ui.now)}`
    : p.row.lostLead ? lostMark(p.row.lostLead) : asleep(p.row) ? '<span class="rstatus sleeping">Asleep</span>' : p.a.unlinked ? unlinkedMark(p.a.unlinked) : reloadMark(ui, p.a.paneKey) + (lead
    ? `${own ? `${chip}${prBadge(p.row.pr)}` : ''}`
    : `${chip}${prBadge(p.row.pr)}${soft && !umbrella ? `<span class="soft">${esc(p.row.repo)}</span>` : ''}<span class="age">${ago(p.row.lastActivityAt, ui.now)}</span>`))
  const cls = `item${indent ? ' indent' : ''}${done ? ' finished' : ''}${current ? ' current' : ''}${p.row.host ? ' remote' : ''}${p.row.host?.stale ? ' stale' : ''}`
  // A row on a feature branch draws its connector and ring in the branch's color (panel.css, tree lines).
  const menu = `data-menu="agent:${esc(p.a.paneKey)}"${current ? ' aria-current="true"' : ''}${branchAttr(p.row)} data-node="${nodeOf(p.a, p.row, all)}" data-depth="${depth}" style="--node-x:${nodeX(depth)}px"`
  // Its lines and focus bar; its character leaves out the spinning badge, the ring's shimmer shows it working.
  const lines = `${deco}${current ? FOCUS : ''}`
  // A lead that reported worker_done leaves its worktree ready for cleanup: offer remove on the row.
  // An umbrella's row is a div, and the whole row is the open target (like a lead's button row): only its chevron folds the builds.
  // A lead whose task moved on gets Reattach on the row (its menu has it too).
  const rm = removable(p, all) && !status
  const reattach = Boolean(p.a.unlinked?.reattach && 'ok' in p.a.unlinked.reattach && !status)
  const removeBtn = rm ? `<button class="act" data-remove="${esc(p.row.id)}" data-target="agent:${esc(p.a.paneKey)}">remove</button>` : ''
  const reattachBtn = reattach ? `<button class="act" data-reattach="${esc(p.a.paneKey)}" data-tip="${esc(p.a.unlinked!.detail)}">Reattach</button>` : ''
  if (umbrella) {
    const name = esc(nameOf(p.a, p.row))
    return `<div class="${cls} umbrella" ${openAttrs(p, rm ? undefined : coordinators)} role="button" tabindex="0" ${menu}>${lines}${agentCharacter(p.a, p.row, all, 20, false)}${modelBadge(p.a, mixed)}<span class="t"><span class="umb-name">${name}</span>${umbrellaSum(umbrella)}</span><span class="r">${right}</span>${umbrellaFold(p, ui.folded.has(umbrellaKey(p)))}${reattachBtn}${removeBtn}</div>`
  }
  // A button cannot hold a button, so a removable or reattachable row is a div whose name opens the session.
  if (rm || reattach) {
    return `<div class="${cls}" ${menu}>${lines}${agentCharacter(p.a, p.row, all, 20, false)}${modelBadge(p.a, mixed)}<span class="t" ${openAttrs(p, rm ? undefined : coordinators)} role="button" tabindex="0">${esc(nameOf(p.a, p.row))}</span><span class="r">${right}</span>${reattachBtn}${removeBtn}</div>`
  }
  return `<button class="${cls}" ${openAttrs(p, coordinators)} ${menu}>${lines}${agentCharacter(p.a, p.row, all, 20, false)}${modelBadge(p.a, mixed)}<span class="t">${esc(nameOf(p.a, p.row))}</span><span class="r">${right}</span></button>`
}

/**
 * A lead whose dispatch settled (worker_done, failed or abandoned), or whose worktree's PR merged
 * (nothing wakes a lead to report worker_done then), with nothing of its own still running: its
 * worktree can go. The remove flow still refuses a dirty checkout or an unmerged PR.
 */
export const removable = ({ a, row }: Placed, all: AgentInfo[]) =>
  !row.host && !row.lostLead && a.summary?.role === 'lead' && (a.dispatch === 'settled' || row.pr?.state === 'merged') &&
  canRemove(row) && faceOf(a) === 'done' && !leadsOpenWork(a, all)

/** A review of a worktree with an open PR: the PR is what to look at, one click away. */
const reviewPr = ({ a, row }: Placed) =>
  askKindOf(a) === 'review' && row.pr && (row.pr.state === 'open' || row.pr.state === 'draft') ? `<button class="jump" data-pr="${esc(row.pr.url)}">Open PR</button>` : ''

/** No saved conversation id: why an Asleep row cannot be clicked (resumeIdOf in worker.ts). */
export const NO_RESUME_ID = 'Asleep: no saved conversation id was recorded for it, so it cannot be resumed'

/** What the right-click menu of an Asleep row leads with (agentMenu in panel/app.ts): its Resume, or why there is none. */
export const NO_RESUME_MENU = "Can't resume: no saved conversation"
export function asleepMenuHead(row: WorkspaceRow): { resume: true } | { cantResume: string; tip: string } | null {
  if (!asleep(row)) return null
  return row.resumeId ? { resume: true } : { cantResume: NO_RESUME_MENU, tip: NO_RESUME_ID }
}

/**
 * What a click on an agent opens: its workspace and, when its terminal is known, its own tab. An
 * Asleep row resumes its exact conversation, or is aria-disabled (not `disabled`, which would swallow
 * the right-click that opens its menu) with the reason when no id is verified.
 * A coordinator's own ask, or its current session's ask once that chat is closed, opens the
 * coordinator as its tree row does (waking it).
 */
const openAttrs = (p: Placed, coordinators: Coordinator[] = []) =>
  // One Orca lists (openId) opens by its row id: the worker opens it by that id, or says where it opens if Orca refuses.
  // A live agent with a terminal handle opens its own tab, by its host-qualified pane (the worker re-reads that host at click time).
  p.row.host ? (p.a.hostTerminal ? `data-open="${esc(p.row.id)}" data-remote-pane="${esc(p.a.paneKey)}" data-remote-session="${esc(p.a.orcaSession ?? '')}"` : p.row.openId ? `data-open="${esc(p.row.id)}"` : `aria-disabled="true" data-tip="${esc(remoteTip(p.row))}"`)
  : p.row.lostLead ? `${(p.row.lostLead as LostLeadRow).checking ? 'aria-disabled="true" data-lost-checking' : p.row.lostLead.movedOn && p.row.lostLead.sender ? 'data-reattach-lost' : 'data-restore'}="${esc(p.row.lostLead.dispatchId)}" data-tip="${esc(lostTip(p.row.lostLead, coordinatorName(p.row.lostLead.coordinator, coordinators)))}"`
  : asleep(p.row) ? (p.row.resumeId ? `data-resume="${esc(p.a.paneKey)}" data-workspace="${esc(p.row.id)}" data-tip="Asleep: click to resume this conversation"` : `aria-disabled="true" data-tip="${esc(NO_RESUME_ID)}"`)
  : p.row.coordinator && p.row.coordinatorMember && p.row.liveTerminals === 0 ? `data-coordinator="${esc(p.row.coordinator)}"`
  : !p.a.terminal && (p.row.coordinatorMember || p.row.folderOf) ? 'disabled data-tip="Exact session unavailable"' : p.row.coordinator && !p.row.coordinatorMember ? `data-coordinator="${esc(p.row.coordinator)}"` : `data-open="${esc(p.row.id)}"${p.a.terminal ? ` data-terminal="${esc(p.a.terminal)}"` : ''}`

/** Finished sessions that still hold a terminal: what the cockpit counts. */
const leadsOpenWork = (a: AgentInfo, all: AgentInfo[]) => all.some((b) => (b.leadPane === a.paneKey && faceOf(b) !== 'done')
  // An umbrella stays open while a build lead under it still holds its workstream (src/umbrella.ts).
  || (b.umbrellaPane === a.paneKey && b.live !== false && (faceOf(b) !== 'done' || (b.summary?.role === 'lead' && b.dispatch !== 'settled'))))

/**
 * A done agent that still has work in flight is available, not finished: it is a lead that has not
 * reported worker_done and whose PR has not merged, it leads agents that are still open, or it owns its worktree's open (or draft) PR, which is steered over several rounds
 * until it merges. The owner is the agent no one else in that worktree dispatched (a lead, or a chat
 * you started); its own workers are tasks and finish as usual.
 */
function inFlight(a: AgentInfo, row: WorkspaceRow, all: AgentInfo[]): boolean {
  if (holdsWorkstream(a, row.pr) || leadsOpenWork(a, all)) return true
  const prOpen = row.pr?.state === 'open' || row.pr?.state === 'draft'
  const worker = a.leadPane !== null && row.agents.some((b) => b.paneKey === a.leadPane)
  return prOpen && !worker
}

/** Finished sessions that still hold a terminal: what "Sleep all" puts to sleep. */
export function finishedAgents(rows: WorkspaceRow[]): AgentInfo[] {
  rows = localRows(rows)
  const all = rows.flatMap((r) => r.agents)
  return rows.filter((r) => r.liveTerminals > 0 && !asleep(r)).flatMap((r) => r.agents.filter((a) => faceOf(a) === 'done' && !inFlight(a, r, all)))
}
const finishedOf = (placed: Placed[]) => {
  const all = placed.map((p) => p.a)
  return placed.filter((p) => !p.row.host && faceOf(p.a) === 'done' && p.row.liveTerminals > 0 && !asleep(p.row) && !inFlight(p.a, p.row, all))
}

/** Rows keep the order their workstreams started in; agent activity never moves them. */
const byStart = (x: Placed, y: Placed) => x.row.createdAt - y.row.createdAt || x.a.paneKey.localeCompare(y.a.paneKey)

/** A coordinator's color: its look's, else its one project's, else neutral. */
const coordinatorColor = (c: Coordinator) => c.look?.color ?? (c.repos.length === 1 ? colorOf(c.repos[0]) : NEUTRAL)

/** The activity to display across open panes, in the same priority order as the You group. */
function activityAgent(panes: AgentInfo[]): AgentInfo | undefined {
  return panes.find(asksYou) ?? panes.find((a) => faceOf(a) === 'working') ?? panes.find(monitoring) ?? panes[0]
}

function coordinatorActivity(c: Coordinator) {
  return c.session ?? activityAgent(c.sessionPanes ?? [])
}

/** A coordinator's character in its own state, for menus and the Linear section. */
export function coordinatorCharacter(c: Coordinator, size = 16, face?: Face): string {
  const activity = coordinatorActivity(c)
  return character(coordinatorColor(c), c.look?.shape ?? 'pentagon', face ?? (activity ? faceOf(activity) : 'idle'), size, true, activity ? askKindOf(activity) : 'question')
}

function coordinatorBlock({ c, mine, lines: every, auxiliary, lost }: TreeBlock, all: AgentInfo[], snap: Snapshot, ui: UiState, mixed: boolean): string {
  const { coordinators, focusedPanes: focused } = snap
  const single = c.repos.length === 1 ? c.repos[0] : null
  const color = coordinatorColor(c)
  const shape: Shape = c.you ? 'solo' : (c.look?.shape ?? 'pentagon')
  const runs = auxiliary?.runs ?? c.split?.mainRuns
  const runNames = runs?.map(r => r.objective).join(' · ')
  const sub = runNames ? (auxiliary ? runNames : 'Main · ' + runNames) : single ?? (c.you ? 'chats you started' : c.repos.length ? c.repos.join(', ') : 'all projects')
  // A coordinator shows its own state only; its workers show theirs below it. You has no session of
  // its own, so it shows the busiest of your chats.
  const activity = c.you ? activityAgent(mine.map((p) => p.a)) : auxiliary?.p.a ?? coordinatorActivity(c)
  const face: Face = activity ? faceOf(activity) : c.you ? 'done' : 'idle'
  const ask = activity ? askKindOf(activity) : 'question'
  const tip = face === 'idle' ? 'Sleeping' : face === 'asks' ? ASK_TIP[ask] : face === 'done' && !c.you ? 'Available' : STATUS[face]
  const done = (p: Placed) => asleep(p.row) || (faceOf(p.a) === 'done' && !inFlight(p.a, p.row, all))
  // Each lead (or chat) and the workers under it form a lane: one stretch of the tree's lines, in the
  // lead's branch color, lit together on hover and while one of them is current.
  const trunk = trunkX(face === 'idle')
  const umbrellas = rollups(every)
  const lines = shownLines(every, ui.folded)
  const lanes: { root: Placed; rows: TreeLine[] }[] = []
  for (const line of lines) {
    if (line.lead && lanes.length) lanes[lanes.length - 1].rows.push(line)
    else lanes.push({ root: line.p, rows: [line] })
  }
  const body = lanes.map(({ root, rows }) => {
    // The lead wears its PR as a bead on its ring.
    const cap = capGlyph(root.row.pr)
    const html = rows.map(({ p, lead, depth }) => {
      const node = nodeOf(p.a, p.row, all)
      const role = { nested: Boolean(lead), depth, trunk, node, ask: faceOf(p.a) === 'asks' ? askKindOf(p.a) : undefined, cap: lead ? null : cap }
      const deco = `${treeRails(lines, lines.findIndex((line) => line.p === p), trunk)}${rowLines(role)}${beam(node)}`
      return agentLine(p, all, coordinators, !single, lead, ui, done(p), isCurrent(p.a, p.row, focused), deco, mixed, depth, umbrellas.get(p))
    }).join('')
    return `<div class="lane"${branchAttr(root.row)}>${html}</div>`
  }).join('')
  const current = auxiliary ? auxiliary.p.row.active && focused?.includes(auxiliary.p.a.paneKey) : !c.you && coordinatorCurrent(c, focused)
  const foldKey = auxiliary ? auxiliaryKey(auxiliary.p) : c.key
  const folded = ui.folded.has(foldKey)
  const node: NodeState = face === 'idle' ? 'sleeping' : face === 'asks' ? 'asking' : face === 'done' ? 'done' : face === 'monitoring' ? 'monitoring' : 'working'
  // Its automations (Settings → Features → Automations): a count on its line, a fold line and rows under its team.
  const autos = automationsUnder(snap, c.you ? null : c.key)
  const autoCount = automationCount(autos)
  const autoBlock = automationsBlock(autos, c.key, color, ui)
  const ringed = !folded && mine.length > 0
  const mark = `${ringed ? headLines(trunk, node, face === 'asks' ? ask : undefined) + beam(node) : ''}${current ? FOCUS : ''}`
  const head = `${tipped(character(color, shape, face, 28, true, ask, !ringed), tip, face === 'asks' ? ASK_TONE[ask] : '')}${providerBadge(c.session, mixed)}<span class="grow"><span class="name">${esc(c.name)}</span><span class="sub">${esc(sub)}</span></span><span class="r">${rowStatus(ui, `coordinator:${c.key}`) ?? autoCount}</span>`
  const sessionStatus = c.session ? reloadMark(ui, c.session.paneKey) + modelChip(c.session)
    : activity ? `<span class="rstatus">${esc(tip)}</span>`
    : `<span class="rstatus sleeping">${c.sessions?.members.length === 0 ? 'Not started' : 'Sleeping'}</span>`
  // A coordinator's row opens its session; the chevron folds its team. You only folds.
  const fold = mine.length || (autoBlock && !auxiliary) ? `<button class="coord-fold" data-fold="${esc(foldKey)}" aria-expanded="${!folded}" aria-label="Fold ${esc(auxiliary ? 'auxiliary coordinator' : c.name)}">${ICON.chev}</button>` : ''
  const runTip = runs ? ` data-tip="${esc([...(auxiliary ? [auxiliary.p.a.title] : []), ...runs.map(r => r.objective + ' · ' + r.id)].join('\n'))}"` : ''
  const row = auxiliary
    ? `<div class="item coord${current ? ' current' : ''}" data-menu="agent:${esc(auxiliary.p.a.paneKey)}"${current ? ' aria-current="true"' : ''}>${mark}<button class="coord-open" ${openAttrs(auxiliary.p)} aria-label="Open auxiliary coordinator">${tipped(character(color, shape, face, 28, true, ask, !ringed), tip, face === 'asks' ? ASK_TONE[ask] : '')}</button>${providerBadge(auxiliary.p.a, mixed)}<button class="coord-name" ${openAttrs(auxiliary.p)}${runTip}><span class="coord-label"><span class="name">${esc(c.name)} · Auxiliary coordinator</span><span class="sub">${esc(sub)}</span></span></button><span class="r">${modelChip(auxiliary.p.a)}</span>${fold}</div>`
    : c.you
    ? `<button class="item coord" data-fold="${esc(c.key)}" aria-expanded="${!folded}">${mark}${head}</button>`
    : `<div class="item coord${current ? ' current' : ''}" data-menu="coordinator:${esc(c.key)}"${current ? ' aria-current="true"' : ''}>${mark}<button class="coord-open" data-coordinator="${esc(c.key)}" aria-label="Open ${esc(c.name)}">${tipped(character(color, shape, face, 28, true, ask, !ringed), tip, face === 'asks' ? ASK_TONE[ask] : '')}</button>${handoverBadge(c, snap, mixed, ui.status.get(`coordinator:${c.key}`))}<button class="coord-name" data-coordinator="${esc(c.key)}" aria-label="Open ${esc(c.name)}"${runTip}><span class="coord-label"><span class="name">${esc(c.name)}</span><span class="sub">${esc(sub)}</span></span></button><span class="r">${rowStatus(ui, `coordinator:${c.key}`, true) ?? `${autoCount}${sessionStatus}`}</span>${fold}</div>`
  return `<section class="coordinator">${row}${folded || !body ? '' : `<div class="group">${body}</div>${restoreAll(c, lost ?? [], ui)}`}${folded || auxiliary ? '' : autoBlock}</section>`
}

/**
 * A coordinator's "Restore all" under its lost leads, when it has two or more: restores every one
 * of them in one click (after the memory check). Per coordinator, as each coordinator restores its own.
 */
function restoreAll(c: Coordinator & { you?: boolean }, given: LostLeadRow[], ui: UiState): string {
  const lost = given.filter((l) => !l.movedOn && !l.checking)
  if (lost.length < 2) return ''
  const key = `restore:${c.key}`
  const unknown = lost.filter((l) => l.resumable === false).length
  const tip = lost.some((l) => !l.sender) ? `${c.you ? 'Their coordinator is' : `${c.name} is`} asleep: a click opens it first.`
    : `Restore all ${lost.length} leads Orca closed when it restarted, each on its own conversation${unknown ? ` (${unknown} with no recorded conversation id: Orca may start ${unknown === 1 ? 'it' : 'those'} fresh)` : ''}.`
  return `<button class="item restore-all" data-restore-all="${esc(c.key)}" data-tip="${esc(tip)}">${ICON.restore}<span class="t">Restore all ${lost.length} leads</span><span class="r">${rowStatus(ui, key) ?? ''}</span></button>`
}

// ---------- the tree's order, and the Option+1..9 chat shortcuts ----------

/** Compact selector; the coordinator's avatar and current status stay separate. */
function handoverBadge(c: Coordinator, snap: Snapshot, mixed: boolean, status?: RowStatus): string {
  const pending = status?.tone === 'pending' && status.text === 'Handing over…'
  const recorded = c.handover && c.handover.phase !== 'complete'
  if (!pending && !recorded && !coordinatorHandover(c, snap.handoverProviders, false).choices.length) return providerBadge(c.session, mixed)
  const member = c.members?.find((m) => m.id === c.sessions?.current)
  const provider = providerOf(member?.agentType ?? c.session?.agentType ?? null)
  const mark = provider ? PROVIDER_LOGOS[provider] : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="13" height="13" rx="3"/><path d="M9 20h9a3 3 0 0 0 3-3V9"/></svg>'
  return `<button class="session-trigger" data-handover="${esc(c.key)}" aria-controls="ctx" aria-label="Handover for ${esc(c.name)}" aria-haspopup="menu" aria-expanded="false" data-tip="${esc(`Handover for ${c.name}`)}"><span class="provider" aria-hidden="true">${mark}</span><span class="session-chevron" aria-hidden="true">${ICON.chev}</span></button>`
}

/** One coordinator (or You) in the tree: its team in start order, each lead followed by its workers. */
const auxiliaryKey = (p: Placed) => `auxiliary:${p.row.id}:${p.a.orcaSession}`
type TreeBlock = { auxiliary?: { p: Placed; runs: { id: string; objective: string }[] }; c: Coordinator & { you?: boolean }; mine: Placed[]; lines: TreeLine[]; lost?: LostLead[] }
/** One row of a block: its parent row, its depth, and whether it hangs there as a build of its umbrella lead (src/umbrella.ts). */
type TreeLine = { p: Placed; lead?: Placed; depth: number; build?: boolean }

// ---------- umbrella leads: a lead drawn under the lead that asked for its worktree ----------

/** The fold key of an umbrella's builds, kept with the coordinators' folds (FOLDED_KEY). */
export const umbrellaKey = (p: Placed | string) => `umbrella:${typeof p === 'string' ? p : p.a.paneKey}`
/** What an umbrella row sums up: its builds, and how many of them (or their workers) wait on you. */
type Rollup = { builds: number; needs: number }

/** Each umbrella row of a block with its rollup; a row that is no one's umbrella has none. */
function rollups(lines: TreeLine[]): Map<Placed, Rollup> {
  const out = new Map<Placed, Rollup>()
  const asking = (p: Placed) => !asleep(p.row) && faceOf(p.a) === 'asks'
  const under = (line: TreeLine, root: Placed) => {
    for (let at: TreeLine | undefined = line, i = 0; at && i < 100; at = at.lead && lines.find((l) => l.p === at!.lead), i++) if (at.p === root) return true
    return false
  }
  for (const b of lines) {
    if (!b.build || !b.lead) continue
    const r = out.get(b.lead) ?? { builds: 0, needs: 0 }
    r.builds++
    if (lines.some((l) => under(l, b.p) && asking(l.p))) r.needs++
    out.set(b.lead, r)
  }
  return out
}

/** "1 needs you" / "2 need you": the umbrella row's summary, which stays on it while its builds are folded. Empty when nothing waits on the user (the build count is not shown). */
const rollupText = ({ needs }: Rollup) => needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : ''

/** The lines a block shows: those under a folded umbrella (its builds, and every worker below) are left out. */
function shownLines(lines: TreeLine[], folded: ReadonlySet<string>): TreeLine[] {
  const umbrellas = rollups(lines)
  const hidden = new Set<Placed>()
  return lines.filter((l) => {
    if (l.lead && (hidden.has(l.lead) || (umbrellas.has(l.lead) && folded.has(umbrellaKey(l.lead))))) { hidden.add(l.p); return false }
    return true
  })
}

/** Whether a chat is a lead: told so at spawn, or leading workers, or started by its coordinator as a workstream of its own. */
const isLead = (a: AgentInfo, all: AgentInfo[]) => a.summary?.role === 'lead'
  || all.some((b) => b.leadPane === a.paneKey || b.umbrellaPane === a.paneKey)
  || (!a.leadPane && a.dispatch !== null && a.summary?.role !== 'worker' && a.summary?.role !== 'coordinator')

/** A lead as the link menu names it: its pane and its row's name. */
type LeadChoice = { pane: string; title: string }

/**
 * What a lead's right-click menu offers for umbrellas: the umbrella it is under now (Remove from it)
 * and the leads it can be put under (Put under…): the other open leads of its coordinator, but never
 * itself, nor a lead under it (through its workers or through links), which would make a loop.
 * Null for anything that is not an open lead.
 */
export function umbrellaMenuPlan(snap: Pick<Snapshot, 'rows'>, pane: string): { current: LeadChoice | null; choices: LeadChoice[] } | null {
  const placed: Placed[] = snap.rows.flatMap((row) => row.agents.map((a) => ({ a, row })))
  const all = placed.map((p) => p.a)
  const me = placed.find((p) => p.a.paneKey === pane)
  if (!me || asleep(me.row) || me.a.live === false || !isLead(me.a, all)) return null
  const below = new Set<string>([pane])
  for (let grew = true; grew;) {
    grew = false
    for (const b of all) {
      if (!below.has(b.paneKey) && ((b.leadPane && below.has(b.leadPane)) || (b.umbrellaPane && below.has(b.umbrellaPane)))) { below.add(b.paneKey); grew = true }
    }
  }
  const choose = (p: Placed): LeadChoice => ({ pane: p.a.paneKey, title: nameOf(p.a, p.row) })
  const current = me.a.umbrellaPane ? placed.find((p) => p.a.paneKey === me.a.umbrellaPane) : undefined
  const choices = placed
    .filter((p) => p.a.coordinator === me.a.coordinator && !below.has(p.a.paneKey) && p.a.paneKey !== me.a.umbrellaPane
      && !asleep(p.row) && p.a.live !== false && !p.row.lostLead && p.a.summary?.role !== 'coordinator' && isLead(p.a, all))
    .sort(byStart).map(choose)
  return { current: current ? choose(current) : null, choices }
}

/** The umbrella row's summary, under its name: plain text that stays when the builds are folded (a click on it is a click on the row). None when nothing waits on the user, so the row is one line like any lead's. */
const umbrellaSum = (r: Rollup) => r.needs ? `<span class="umb-sum needs">${esc(rollupText(r))}</span>` : ''

/** The chevron that folds the builds under an umbrella row. */
function umbrellaFold(p: Placed, folded: boolean): string {
  return `<button class="umb-fold" data-fold="${esc(umbrellaKey(p))}" aria-expanded="${!folded}" aria-label="${esc(`${folded ? 'Unfold' : 'Fold'} the builds under ${nameOf(p.a, p.row)}`)}">${ICON.chev}</button>`
}

/** Vertical rails follow actual ancestors and end at their last direct child connector. */
function treeRails(lines: TreeLine[], index: number, trunk: number): string {
  const line = lines[index]
  const rail = (x: number, kind: string, top = '0', bottom = '-1px') => `<i class="tree-rail ${kind}" aria-hidden="true" style="left:${x}px;top:${top};bottom:${bottom}"></i>`
  const end = 'calc(50% - var(--dy) + var(--fork))'
  const laterRoot = lines.slice(index + 1).some((l) => !l.lead)
  let html = laterRoot ? rail(trunk, 'trunk') : !line.lead ? rail(trunk, 'trunk', '0', end) : ''
  if (lines.some((l) => l.lead === line.p)) html += rail(nodeX(line.depth), 'branch', 'calc(50% + var(--dy) + 12px)')
  let parent = line.lead
  const seen = new Set<Placed>()
  while (parent && !seen.has(parent)) {
    seen.add(parent)
    const parentLine = lines.find((l) => l.p === parent)
    if (!parentLine) break
    const laterChild = lines.slice(index + 1).some((l) => l.lead === parent)
    if (laterChild || line.lead === parent) html += rail(nodeX(parentLine.depth), 'branch', '0', laterChild ? '-1px' : end)
    parent = parentLine.lead
  }
  return html
}

/** A coordinator is awake while it has a live session (or session panes); the rest are Sleeping or Not started. */
const awake = (c: Coordinator) => Boolean(c.session || c.sessionPanes?.length)

/**
 * The blocks the tree draws, and the ones folded under the "Sleeping coordinators" line: every
 * coordinator that is not awake, unless an agent in its team is still working or asking (busy work is never hidden).
 * Those stay in their normal place, after You.
 */
function sleepingSplit(blocks: TreeBlock[]): { shown: TreeBlock[]; sleeping: TreeBlock[]; count: number } {
  const busyKeys = new Set(blocks.filter((b) => [...b.mine, ...(b.auxiliary ? [b.auxiliary.p] : [])].some((p) => !asleep(p.row) && faceOf(p.a) !== 'done')).map((b) => b.c.key))
  const inside = (b: TreeBlock) => !b.c.you && !awake(b.c) && !busyKeys.has(b.c.key)
  return { shown: blocks.filter((b) => !inside(b)), sleeping: blocks.filter(inside), count: new Set(blocks.filter(inside).map((b) => b.c.key)).size }
}

/**
 * The coordinators tree top to bottom: active coordinators (a session or a team), then You when you
 * have chats, then sleeping ones. Each group keeps a stable order, so nothing moves until a
 * coordinator wakes up or goes to sleep. The tree holds every open session in its place: what runs,
 * done agents with work in flight, and finished ones (dimmed) that still hold a terminal.
 */
function treeBlocks(snap: Pick<Snapshot, 'rows' | 'coordinators'> & Pick<Partial<Snapshot>, 'features' | 'automations' | 'lostLeads'>, keepYou = false): TreeBlock[] {
  const all = snap.rows.flatMap((r) => r.agents)
  // An automation's run session shows once, under its automation: never as a chat here (Up next still lists it when it waits on you).
  const attached = attachedLookup(snap)
  const placed: Placed[] = snap.rows.flatMap((row) => row.agents.filter((a) => !attached(row, a)).map((a) => ({ a, row })))
  // A closed folder conversation (folderRows: live === false) leaves the tree like every sleeping
  // lead, whatever state its last summary claimed, except while agents it leads are still open: it
  // stays drawn asleep at the head of their lane until they finish. Unknown liveness is not asleep.
  const live = placed.filter((p) => asleep(p.row) ? leadsOpenWork(p.a, all) : p.a.live === true || faceOf(p.a) !== 'done' || inFlight(p.a, p.row, all) || p.row.liveTerminals > 0)
  // A current run route can place a worker whose original dispatcher closed or left the recent-run cache.
  const routedTeam = new Map(snap.coordinators.flatMap(c => Object.keys(c.split?.parents ?? {}).map(pane => [pane, c.key] as const)))
  const teamOf = (key: string) => live.filter(p => (routedTeam.get(p.a.paneKey) ?? p.a.coordinator) === key)
  // Grouped by the coordinator row's own status: a live selected conversation first, then You,
  // then Sleeping and Not started, however busy their teams
  // are. Each group keeps the snapshot's order, so a refresh never reshuffles rows; a coordinator
  // moves only when it wakes, starts or sleeps. Its whole team moves with it.
  const you: TreeBlock['c'] = { key: 'you', name: 'You', repos: [], workspaceId: null, you: true }
  return [...snap.coordinators.filter(awake), you, ...snap.coordinators.filter((c) => !awake(c))].flatMap((c) => {
    // Leads Orca abandoned in a restart follow its live team, asleep, until restored.
    const lost = (snap.lostLeads ?? []).filter((l) => l.coordinator === c.key)
    const mine = [...teamOf(c.key).sort(byStart), ...lost.map(lostRow)]
    // You only shows when you have chats; a coordinator always shows, so you can open it.
    // (and, in the drawn tree, when automations no coordinator owns sit under it)
    if ('you' in c && mine.length === 0 && !keepYou) return []
    const panes = new Set(mine.map((p) => p.a.paneKey))
    // A lead's umbrella is its parent when that lead is in this team, unless a run route places it (split.parents).
    const umbrella = (p: Placed) => !c.split?.parents[p.a.paneKey] && p.a.umbrellaPane && p.a.umbrellaPane !== p.a.paneKey && panes.has(p.a.umbrellaPane) ? p.a.umbrellaPane : null
    const parent = (p: Placed) => c.split?.parents[p.a.paneKey] ?? umbrella(p) ?? p.a.leadPane
    const auxiliaries = (c.split?.auxiliary ?? []).flatMap(root => {
      const p = mine.find(p => p.a.paneKey === root.pane)
      return p ? [{ p, runs: root.runs }] : []
    })
    const roots = mine.filter(p => !panes.has(parent(p) ?? ''))
    const children = new Map<string, Placed[]>()
    for (const p of mine) {
      const key = parent(p)
      if (!key) continue
      const siblings = children.get(key) ?? []
      siblings.push(p)
      children.set(key, siblings)
    }
    const seen = new Set<Placed>(auxiliaries.map(a => a.p))
    // Walk every descendant, not just a root's immediate children. Keep sibling start order and
    // the actual parent; a continuation row above a lead must not swallow that lead's workers.
    const visit = (root: Placed, lines: TreeLine[]) => {
      const stack: TreeLine[] = [{ p: root, depth: 0 }]
      while (stack.length) {
        const line = stack.pop()!
        if (seen.has(line.p)) continue
        seen.add(line.p)
        lines.push(line)
        for (const p of [...(children.get(line.p.a.paneKey) ?? [])].reverse()) stack.push({ p, lead: line.p, depth: line.depth + 1, build: umbrella(p) === line.p.a.paneKey })
      }
    }
    const separate = auxiliaries.map(auxiliary => {
      const lines: TreeLine[] = []
      for (const child of children.get(auxiliary.p.a.paneKey) ?? []) visit(child, lines)
      return { c, auxiliary, mine: lines.map(l => l.p), lines }
    })
    const lines: TreeLine[] = []
    for (const p of roots) visit(p, lines)
    // Missing parents become roots above; cycles have none. Still show each pane once, safely.
    for (const p of mine) visit(p, lines)
    return [{ c, mine: lines.map(l => l.p), lines, lost }, ...separate]
  })
}

/** The coordinators in the order the tree shows them (with a live session first, then Sleeping and Not started): the send menu lists them so. */
export function coordinatorOrder(snap: Pick<Snapshot, 'rows' | 'coordinators'>): Coordinator[] {
  return treeBlocks(snap).flatMap(({ c, auxiliary }) => (c.you || auxiliary ? [] : [c]))
}

/** How many chats get a shortcut: Option+1 to Option+9. */
export const CHAT_KEYS = 9
/** Where the panel keeps its folded groups (plugin storage), so the worker's numbers skip them too. */
export const FOLDED_KEY = 'folded'
/** Where the panel keeps whether the "Sleeping coordinators" line is open (plugin storage, a boolean; closed when absent), for the worker's numbers too. */
export const SLEEPING_OPEN_KEY = 'sleeping-open'

/** What a chat shortcut opens, the way a click on its row does; `key` is the row's data-menu. */
export type ChatTarget = { key: string } & ({ coordinator: string } | { workspaceId: string; terminal?: string; remote?: { pane: string; session?: string | null } })

/**
 * The chats Option+1..9 open, in the order the tree shows them: each coordinator with a live
 * session, then its leads with their workers, then the chats you started, then Sleeping and Not
 * started coordinators, each with its team (only while the "Sleeping coordinators" line is open, unless
 * their team is busy). A folded group's team
 * (or the builds under a folded umbrella lead) is hidden, so it takes no numbers. The panel's key handler and the worker's commands both read this.
 */
export function chatTargets(snap: Pick<Snapshot, 'rows' | 'coordinators'> & Pick<Partial<Snapshot>, 'features' | 'automations'>, folded: ReadonlySet<string> = new Set(), sleepingOpen = false): ChatTarget[] {
  // A paired host's row takes a number only when Orca can open it here (openId).
  const reachable = (r: Snapshot['rows'][number]) => !r.host || !!r.openId || r.agents.some((a) => a.hostTerminal)
  const openable = snap.rows.some((r) => !reachable(r)) ? { ...snap, rows: snap.rows.filter(reachable) } : snap
  // Coordinators under a closed "Sleeping coordinators" line (and their teams) take no numbers; open, they follow in tree order.
  const { shown, sleeping } = sleepingSplit(treeBlocks(openable))
  return [...shown, ...(sleepingOpen ? sleeping : [])].flatMap(({ c, lines, auxiliary }): ChatTarget[] => [
    ...(auxiliary ? [{ key: `agent:${auxiliary.p.a.paneKey}`, workspaceId: auxiliary.p.row.id, terminal: auxiliary.p.a.terminal! }] : c.you ? [] : [{ key: `coordinator:${c.key}`, coordinator: c.key }]),
    // A slept lead heading its open workers takes no number: a key press never resumes it unseen.
    ...(folded.has(auxiliary ? auxiliaryKey(auxiliary.p) : c.key) ? [] : shownLines(lines, folded).filter(({ p }) => !asleep(p.row) && !(p.row.host && !p.row.openId && !p.a.hostTerminal)).map(({ p }): ChatTarget => p.row.coordinator
      ? { key: `agent:${p.a.paneKey}`, coordinator: p.row.coordinator }
      : p.row.host && p.a.hostTerminal ? { key: `agent:${p.a.paneKey}`, workspaceId: p.row.id, remote: { pane: p.a.paneKey, session: p.a.orcaSession } }
      : { key: `agent:${p.a.paneKey}`, workspaceId: p.row.id, ...(p.a.terminal ? { terminal: p.a.terminal } : {}) }))
  ]).slice(0, CHAT_KEYS)
}

/** The chat number of an Option+digit press (by physical key: on a Mac, Option+1 types "¡"), or null. */
export function chatDigit(e: { code: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): number | null {
  if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null
  const m = /^Digit([1-9])$/.exec(e.code)
  return m && Number(m[1]) <= CHAT_KEYS ? Number(m[1]) : null
}

// ---------- the panel ----------

/**
 * The parts the page places separately: the cockpit row (beside the static search control in the top
 * bar), its opened stats below the bar, the scrolling middle (the tree), what asks you (Up next),
 * pinned below it, and the Linear section below that. Up next sits at the bottom of the tree so the tree
 * never moves when an ask comes or goes: it starts at the top of its own scroll area, which only gets shorter.
 */
/** Settings → Features: a section shows unless its switch is off (an older snapshot has no switches). */
export const linearOn = (snap: Pick<Snapshot, 'features'>): boolean => snap.features?.linear !== false
/** Goals is off unless Settings → Features says so: an absent switch reads as off. */
export const goalsOn = (snap: Pick<Snapshot, 'features'>): boolean => snap.features?.goals === true
export const tokenSpeedOn = (snap: Pick<Snapshot, 'features'>): boolean => snap.features?.tokenSpeed !== false

// ---------- Reload skills ----------

/** Circular arrows: the Reload skills action and its marks. */
export const RELOAD_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 0 1-8.6 3.5M3 8a5 5 0 0 1 8.6-3.5"/><path d="M11.8 1.8v2.8H9M4.2 14.2v-2.8H7"/></svg>'
const RELOAD_CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>'
const RELOAD_NONE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5"/><path d="M4.6 11.4l6.8-6.8"/></svg>'

/** The key of the "all running agents" action's inline status (ui.status). */
export const RELOAD_ALL = 'reload:all'

/** A row's small skill-reload mark (waiting, reading, reloaded, unsupported), or '' when it has none. */
export function reloadMark(ui: Pick<UiState, 'reloads'>, pane: string): string {
  const e = ui.reloads?.get(pane)
  if (!e) return ''
  const glyph = e.state === 'reloaded' ? RELOAD_CHECK : e.state === 'unsupported' ? RELOAD_NONE : RELOAD_ICON
  // An unsupported row says why, with the one action to take ("Codex: approve Orca Flow's hooks once; …").
  const tip = e.state === 'unsupported' && e.reason ? e.reason
    : e.state === 'waiting' && e.provider === 'codex' ? CODEX_WAITING_TIP
    : e.state === 'waiting' && e.provider === 'antigravity' ? AGY_WAITING_TIP : RELOAD_TIP[e.state]
  return `<span class="srl srl-${e.state}" role="img" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${glyph}</span>`
}

/** The Coordinators heading with its one compact action, Reload skills in every running agent. */
export function treeLabel(ui: UiState): string {
  // While a click on the action runs or was refused, its status takes the action's place.
  const status = rowStatus(ui, RELOAD_ALL)
  if (status) return `<div class="label tlabel"><span>Coordinators</span>${status}</div>`
  return `<div class="label tlabel"><span>Coordinators</span><button class="icon lact" data-reload-skills="all" aria-label="Reload skills in all running agents" data-tip="Reload skills">${RELOAD_ICON}</button></div>`
}

/** A visible warning, above the tree, while the summary writer is failing; gone after the next successful summary. */
export function summaryNotice(failure: Snapshot['summaryFailure']): string {
  if (!failure) return ''
  // The text wraps (no ellipsis) in the narrow sidebar; the full diagnostics sit in the panel's tooltip (data-tip, like every other row).
  const tip = `${failure.detail ? `${failure.detail}\n` : ''}Agent cards keep their last summary until a writer works again.`
  return `<div class="sumfail" role="status" data-tone="warn" data-tip="${esc(tip)}">${STATUS_ICON.warn}<span class="sumtext">Summaries failing: ${esc(failure.reason)}</span></div>`
}

/**
 * Pure: the snapshot the panel draws while it holds back provisional placements (`holding`: it opened less than its
 * lineage wait ago). Agents and lost leads the worker marked `provisional` (only the runs could still place them) are
 * left out, so they never show under You first and then move; a row whose agents are all held goes with them. Once
 * the lineage lands the worker marks none, and after the wait they are drawn as they are. `held`: how many were
 * left out; `empty`: nothing at all is left to draw (no agent, coordinator or lost lead), the one case for the loader.
 */
export function heldBack(given: Snapshot, holding: boolean): { snap: Snapshot; held: number; empty: boolean } {
  let held = 0
  let snap = given
  if (holding) {
    const rows = given.rows.flatMap((row) => {
      const agents = row.agents.filter((a) => !a.provisional)
      held += row.agents.length - agents.length
      if (agents.length === row.agents.length) return [row]
      return agents.length ? [{ ...row, agents }] : []
    })
    const lost = given.lostLeads?.filter((l) => !l.provisional)
    held += (given.lostLeads?.length ?? 0) - (lost?.length ?? 0)
    if (held) snap = { ...given, rows, ...(given.lostLeads ? { lostLeads: lost } : {}) }
  }
  const empty = !snap.rows.some((r) => r.agents.length) && !snap.coordinators.length && !snap.lostLeads?.length
  return { snap, held, empty }
}

export function render(given: Snapshot, state: UiState, linearData: LinearData | null = null, goals: GoalView[] | null = null): { cockpit: string; copen: string; goalsHead: string; goalsRows: string; main: string; attention: string; bots: string; linear: string } {
  const reloading = visibleReload(given.skillReload, state.now)
  const ui: UiState = { ...state, reloads: new Map(reloading.map((e) => [e.pane, e])) }
  // Linear off: no Linear data reaches the section or the rows' labels.
  const linear = linearOn(given) ? linearData : null
  // A worktree created without --linear-issue is linked by the issue in its branch name, in the tree and the section alike.
  // Its label opens the issue in Linear when the data gives its page.
  const snap = linear ? { ...given, rows: linkRows(given.rows, teamsOf(linear)).map((r) => (r.linearIssue ? { ...r, linearLink: issueLink(r.linearIssue, linear) } : r)) } : given
  const copen = ui.query ? '' : `${ui.hostsOpen ? hostsCard(snap, ui) : ''}${ui.cockpitOpen ? cockpitOpen(snap, ui) : ''}`
  // Goals, at the top above the tree; hidden while searching, like the other sections.
  const goalsData = goalsOn(given) ? goals : null
  const gs = { folded: ui.goalsFolded, open: ui.goalOpen, now: ui.now }
  const placed = snap.rows.flatMap((row) => row.agents.map((a) => ({ a, row })))
  const all = placed.map((p) => p.a)
  const byPane = new Map(placed.map((p) => [p.a.paneKey, p]))
  // The live agents on the goal (goalAgents, the rule Jump → uses), whatever their state: each face shows it.
  const avatars = (g: GoalView): string => {
    const on = g.livePanes.flatMap((key) => byPane.get(key) ?? []).filter(({ a }) => !a.terminal || !ui.goalGone?.has(a.terminal))
    if (!on.length) return ''
    const names = on.map(({ a, row }) => nameOf(a, row)).join(', ')
    const label = esc(`Agents on this goal: ${names}`)
    return `<span class="who" role="img" aria-label="${label}">${avatarStack(on, all, 3)}</span>`
  }
  const button = (g: GoalView) => nextButton(g, given, { assigning: ui.goalAssigning, gone: ui.goalGone })
  const goalsOut = { goalsHead: goalsHead(goalsData ?? [], gs, !!ui.query || !goalsData), goalsRows: goalsRows(goalsData ?? [], gs, !!ui.query || !goalsData, avatars, button) }
  // One briefing per asking agent, workspaces in urgency order; several agents in one workspace each
  // get one; a coordinator asking itself gets one too.
  const asking = upNextOrder(snap)
  const mixed = mixedProviders(snap)

  if (ui.query) {
    const q = ui.query.toLowerCase()
    const found = snap.rows.filter((r) => [r.name, r.repo, r.branch, ...r.agents.map((a) => a.title)].some((f) => f?.toLowerCase().includes(q)))
    return { cockpit: cockpit(snap, ui), copen, main: `<div class="group found">${
      found.length
        ? found.map((r) => `<button class="item" ${r.folderOf && r.agents[0] ? openAttrs({ a: r.agents[0], row: r }) : `data-open="${esc(r.id)}"`}>${asleep(r) ? tipped(character(colorOf(r.repo), 'solo', 'idle', 20), 'Asleep') : character(colorOf(r.repo), 'solo', r.agents.length ? faceOf(r.agents[0]) : 'idle', 20)}${providerBadge(r.agents[0], mixed)}<span class="t">${esc(r.agents[0]?.title ?? r.name)}</span><span class="r soft">${esc(r.repo)}</span></button>`).join('')
        : '<div class="empty">No matching workspaces</div>'
    }</div>`, ...goalsOut, attention: '', bots: '', linear: '' }
  }

  // Sleep and remove are in the rows' menus.
  const split = sleepingSplit(treeBlocks(snap, automationsUnder(snap, null).length > 0))
  const block = (b: TreeBlock) => coordinatorBlock(b, all, snap, ui, mixed)
  const sleepingLine = split.sleeping.length
    ? `<div class="sleeping-coords"><button class="item sleepsum" data-sleeping-fold aria-expanded="${ui.sleepingOpen}"><span class="achev">${ICON.chev}</span><span class="t"><b>Sleeping coordinators</b> <span class="muted">${split.count}</span></span></button>${ui.sleepingOpen ? split.sleeping.map(block).join('') : ''}</div>`
    : ''
  const tree = split.shown.map(block).join('') + sleepingLine

  return {
    cockpit: cockpit(snap, ui),
    copen,
    ...goalsOut,
    main: `${summaryNotice(snap.summaryFailure)}<div class="tree">${treeLabel(ui)}${tree || '<div class="empty">No agents running</div>'}<button class="newcoord" data-new-coordinator>${ICON.plus}New coordinator</button></div>`,
    attention: upNext(asking, all, snap.coordinators, ui, snap.bots ?? [], failedAutomations(snap), attachedLookup(snap)),
    bots: botsSection(snap, ui),
    linear: linearSection(snap, ui, linear)
  }
}

// ---------- Bots ----------

/** Where the panel keeps the Bots section's fold (plugin storage). */
export const BOTS_UI_KEY = 'bots-ui'
/** Where the panel keeps the Up next section's fold (plugin storage), the same way. */
export const UP_NEXT_UI_KEY = 'upnext-ui'
/** The group of bots no coordinator adopted. */
export const PERSONAL = 'Personal'

/** The name of a bot's group: the coordinator that adopted it, else Personal. */
export const botGroupName = (b: Bot, coordinators: Coordinator[]) =>
  (b.coordinator && coordinators.find((c) => c.key === b.coordinator)?.name) || PERSONAL

/**
 * A bot's avatar. Orca draws its own mascots (bot.json `avatar`, like "mascot:B1") from art the panel
 * cannot load, so a bot wears a character of its own shape (a head with an antenna), colored by its
 * avatar so it keeps one color, with the face of what it does now.
 */
export function botCharacter(b: Pick<Bot, 'avatar' | 'name'>, face: Face, ask: AskKind = 'question', size = 20): string {
  return character(colorOf(b.avatar ?? b.name), 'bot', face, size, face !== 'done', ask)
}

/** What a bot does now, as its row shows it: the chat that asks first, then one that works, then paused, then its next run. */
export function botState(b: Bot, now: number): { face: Face; ask?: AskKind; text: string; tip: string; tone: '' | 'ask' } {
  const asking = b.chats.find((c) => botNeedsYou(c.agent))
  if (asking) { const ask = askKindOf(asking.agent); return { face: 'asks', ask, text: 'Waiting on you', tip: ASK_TIP[ask], tone: 'ask' } }
  if (b.chats.some((c) => c.agent.state === 'working')) return { face: 'working', text: 'Working', tip: 'Working', tone: '' }
  if (b.paused) return { face: 'idle', text: 'Paused', tip: 'Paused', tone: '' }
  if (b.nextRunAt && b.nextRunAt > now) return { face: 'done', text: `in ${until(b.nextRunAt, now)}`, tip: `Next run ${new Date(b.nextRunAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`, tone: '' }
  return { face: 'done', text: '', tip: 'Bot', tone: '' }
}

/** How long until `at`, like ago(): "12m", "3h", "2d". */
export function until(at: number, now: number): string {
  const m = Math.max(1, Math.round((at - now) / 60_000))
  return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

/** One bot on one line: its avatar, name and purpose; on the right what it does now. A click opens its Home chat's workspace. */
function botRow(b: Bot, ui: UiState): string {
  const st = botState(b, ui.now)
  const who = tipped(botCharacter(b, st.face, st.ask), st.tip, st.tone)
  const right = st.text ? (st.face === 'done' ? `<span class="age" data-tip="${esc(st.tip)}">${esc(st.text)}</span>` : `<span class="rstatus${st.tone ? ` ${st.tone}` : ''}">${esc(st.text)}</span>`) : ''
  const open = b.workspaceId ? `data-open="${esc(b.workspaceId)}"` : 'disabled data-tip="Its Home chat is not open in Orca"'
  return `<button class="item brow" ${open} data-bot="${esc(b.id)}">${who}<span class="t"><span class="bname">${esc(b.name)}</span>${b.purpose ? `<span class="bpurpose">${esc(b.purpose)}</span>` : ''}</span><span class="r">${right}</span></button>`
}

/**
 * The Bots section, between Up next and Linear: a header with the count that folds it, then one line
 * per bot, grouped under the coordinator that adopted it (in the Coordinators section's order) and
 * then Personal. Empty while Orca has not said which bots there are.
 */
export function botsSection(snap: Snapshot, ui: UiState): string {
  const bots = snap.bots
  if (!bots) return ''
  const folded = ui.botsFolded
  const head = `<div class="sechead"><button class="label lfold" data-bfold aria-expanded="${!folded}">${ICON.chev}<span>Bots</span><span class="fc">${bots.length}</span></button></div>`
  if (folded) return head
  if (!bots.length) return `${head}<div class="empty bempty">No bots yet. Ask a coordinator to adopt one, or create one in Orca.</div>`
  const order = coordinatorOrder(snap).filter((c) => bots.some((b) => b.coordinator === c.key))
  const groups = [
    ...order.map((c) => ({ name: c.name, bots: bots.filter((b) => b.coordinator === c.key) })),
    { name: PERSONAL, bots: bots.filter((b) => !b.coordinator || !snap.coordinators.some((c) => c.key === b.coordinator)) }
  ].filter((g) => g.bots.length)
  return `${head}<div class="group">${groups.map((g) => `<div class="bgroup">${esc(g.name)}</div>${g.bots.map((b) => botRow(b, ui)).join('')}`).join('')}</div>`
}

// ---------- Linear ----------

/** A worktree's Linear issue, as a small chip before its row's title. */
/**
 * A row's Linear label. With the issue's page known it is a link like the PR chip (role link, the
 * URL in data-url, the issue in its tooltip): a click opens Linear, not the row. Else plain text.
 */
export const idChip = (id: string, link?: { url: string; title: string | null } | null) =>
  link
    ? `<span class="idchip" role="link" data-url="${esc(link.url)}" data-tip="${esc(link.title ? `${id} · ${link.title}` : `Open ${id} in Linear`)}" aria-label="${esc(`Open ${id} in Linear`)}">${LINEAR_MARK}${esc(id)}</span>`
    : `<span class="idchip">${LINEAR_MARK}${esc(id)}</span>`


/** Rows a filter shows before "N more", so a big team list stays quick to draw. */
export const LINEAR_ROWS = 50

/** The state a sent issue shows until Linear's own catches up. */
const STARTED = { name: 'In Progress', type: 'started', color: '' }

/**
 * One issue on one line: Linear's status and priority icons, its ID and title. On the right: the
 * lead and coordinator of the worktree that links it; else the coordinator it was sent to, starting;
 * else (Team and Cycle) its assignee when that is not you, and on hover "Send".
 */
function linearRow(i: LinearIssue, snap: Snapshot, ui: UiState, data: LinearData, linked: Map<string, WorkspaceRow>): string {
  const status = rowStatus(ui, `linear:${i.id}`)
  const row = linked.get(i.id)
  const sent = data.sent[i.id]?.delivery === 'unknown' ? data.sent[i.id] : row ? undefined : data.sent[i.id]
  const coordinator = sent && snap.coordinators.find((c) => c.key === sent.coordinator)
  const glyphs = `${statusIcon(sent && sent.delivery !== 'unknown' ? STARTED : i.state)}${priorityIcon(i.priority)}<span class="lid">${esc(i.id)}</span><span class="t">${esc(i.title)}</span>`
  if (row && sent?.delivery !== 'unknown') {
    const all = snap.rows.flatMap((r) => r.agents)
    const lead = worktreeLead(row)
    const right = lead
      ? `${agentCharacter(lead, row, all, 14)}<span>${esc(coordinatorName(lead.coordinator, snap.coordinators))}</span>`
      : `${character(colorOf(row.repo), 'lead', 'idle', 14, false)}<span>${esc(row.name)}</span>`
    const open = lead ? openAttrs({ a: lead, row }) : `data-open="${esc(row.id)}"`
    return `<button class="item lrow linked" ${open}>${glyphs}<span class="r">${status ?? right}</span></button>`
  }
  if (sent) {
    const name = coordinator?.name ?? sent.coordinator
    const who = coordinator ? coordinatorCharacter(coordinator, 14, sent.delivery === 'unknown' ? 'idle' : 'working') : ''
    return `<button class="item lrow" ${sent.recipient ? `data-history="${esc(sent.coordinator)}" data-member="${esc(sent.recipient.member)}" data-history-terminal="${esc(sent.recipient.terminal)}" data-history-session="${esc(sent.recipient.orcaSession ?? '')}"` : `data-sessions="${esc(sent.coordinator)}"`} data-menu="linear:${esc(i.id)}">${glyphs}<span class="r">${status ?? `${who}<span class="rstatus pending">${esc(name)}${sent.recipient?.agentType ? ` · ${esc(sent.recipient.agentType)}` : ' · recipient unrecorded'} · ${sent.delivery === 'unknown' ? 'delivery unconfirmed · inspect source' : 'starting'}</span>`}</span></button>`
  }
  const who = ui.linearFilter === 'mine' || (i.assignee && i.assignee.id === data.me) ? '' : i.assignee ? i.assignee.name : 'unassigned'
  const right = status ?? `${who ? `<span class="rest">${esc(who)}</span>` : ''}<span class="act pill send">Send ${ARROW}</span>`
  return `<button class="item lrow" data-lsend="${esc(i.id)}" data-menu="linear:${esc(i.id)}" aria-haspopup="menu">${glyphs}<span class="r">${right}</span></button>`
}

const SLIDERS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h6.5M13 4.5h.5M2.5 11.5h.5M7 11.5h6.5"/><circle cx="11" cy="4.5" r="1.75"/><circle cx="5" cy="11.5" r="1.75"/></svg>'
const CROSS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6"/></svg>'

/** A project's color dot; the color is checked to be a hex color when read. */
export const projectDot = (color: string) => `<i class="pdot"${/^#[0-9a-f]{3,8}$/i.test(color) ? ` style="background:${color}"` : ''} aria-hidden="true"></i>`

/** A group's glyph: its status icon, project dot or priority icon (assignee groups go by name alone). */
function groupGlyph(g: LinearGroup, by: Display['group']): string {
  const first = g.issues[0]
  if (!first) return ''
  if (by === 'status') return statusIcon(first.state)
  if (by === 'priority') return priorityIcon(first.priority)
  if (by === 'project') return projectDot(g.key ? first.projectColor : '')
  return ''
}

/**
 * The Linear section, pinned under Up next: a header that folds it (Linear · team, with the count
 * and filter while folded), the Display button and the Mine / Team / Cycle switch, a chip that
 * clears a project filter, then the filter's issues in groups that fold; states the display leaves
 * out fold away at the end. Empty when Linear is not connected.
 */
export function linearSection(snap: Snapshot, ui: UiState, data: LinearData | null): string {
  if (!data) return ''
  const linked = rowsByIssue(snap.rows)
  const ids = new Set(linked.keys())
  const display = ui.linearDisplay
  const views = Object.fromEntries(FILTERS.map((f) => [f, viewOf(data, f, ids, display)])) as Record<LinearFilter, ReturnType<typeof viewOf>>
  const f = ui.linearFilter
  const view = views[f]
  const team = data.teams.length > 1 ? `${data.teams[0]} +${data.teams.length - 1}` : (data.teams[0] ?? '')
  const folded = ui.linearFolded
  const starting = Object.keys(data.sent).filter((id) => !linked.has(id) && data.sent[id].delivery !== 'unknown')
  const startingCoord = starting.length ? snap.coordinators.find((c) => c.key === data.sent[starting[0]].coordinator) : undefined
  const fold = `<button class="label lfold" data-lfold aria-expanded="${!folded}"${data.teams.length > 1 ? ` data-tip="${esc(data.teams.join(', '))}"` : ''}>${ICON.chev}${LINEAR_MARK}<span>Linear${team ? ` · ${esc(team)}` : ''}</span>${folded ? `<span class="fc">${view.count}</span>` : ''}</button>`
  const changed = !isDefaultDisplay(display)
  const displayButton = `<button class="icon ldisplay" data-ldisplay aria-haspopup="menu" aria-label="Display options${changed ? ' (changed)' : ''}" data-tip="Display">${SLIDERS}${changed ? '<span class="dot"></span>' : ''}</button>`
  const right = folded
    ? `<span class="foldsum">${starting.length ? `${startingCoord ? coordinatorCharacter(startingCoord, 13, 'working') : ''}<span>${starting.length} starting</span><span class="sepd">${FILTER_NAME[f]}</span>` : FILTER_NAME[f]}</span>`
    : `${displayButton}<span class="seg" role="group" aria-label="Filter">${FILTERS.map((k) => `<button data-lfilter="${k}" aria-pressed="${k === f}">${FILTER_NAME[k]} ${views[k].count}</button>`).join('')}</span>`
  const head = `<div class="sechead">${fold}${right}</div>`
  if (folded) return head
  // A project filter shows as one chip that clears it.
  const picked = display.projects
  const projectName = (key: string) => view.projects.find((p) => p.key === key)?.name ?? (key || 'No project')
  const chip = picked.length
    ? `<div class="pchips"><button class="pchip" data-lprojects-clear aria-label="Show all projects">${picked.length === 1 ? `${projectDot(view.projects.find((p) => p.key === picked[0])?.color ?? '')}${esc(projectName(picked[0]))}` : `${picked.length} projects`}${CROSS}</button></div>`
    : ''
  const rowsOf = (issues: LinearIssue[], moreKey: string) => {
    const all = ui.unfolded.has(moreKey)
    const rows = (all ? issues : issues.slice(0, LINEAR_ROWS)).map((i) => linearRow(i, snap, ui, data, linked)).join('')
    return issues.length > LINEAR_ROWS && !all ? `${rows}<button class="fold" data-lmore="${esc(moreKey)}" aria-expanded="false">${ICON.chev}${issues.length - LINEAR_ROWS} more</button>` : rows
  }
  const body = view.groups.map((g) => {
    if (display.group === 'none') return rowsOf(g.issues, 'linear-all')
    const key = `${display.group}:${g.key}`
    const open = !ui.linearGroupFolds.has(key)
    return `<button class="lgroup" data-lgroup="${esc(key)}" aria-expanded="${open}">${ICON.chev}${groupGlyph(g, display.group)}<span class="gl">${esc(g.label)}</span><span class="gc">${g.issues.length}</span></button>${open ? rowsOf(g.issues, `linear-all:${key}`) : ''}`
  }).join('')
  // A state the display leaves out folds away at the end and opens in place, so nothing is out of reach.
  const hidden = view.hidden.map(({ state, issues }) => {
    const key = `linear-hidden:${state}`
    const open = ui.unfolded.has(key)
    return `<button class="fold" data-lmore="${key}" aria-expanded="${open}">${ICON.chev}${issues.length} ${state === 'staging' ? 'on' : 'in'} ${STATE_NAME[state]}</button>${open ? rowsOf(issues, `linear-all:${key}`) : ''}`
  }).join('')
  const empty = view.count || view.hidden.length ? '' : `<div class="empty">Nothing open${picked.length ? ' in these projects' : f === 'cycle' && !data.cycles.length ? ': no active cycle found' : ''}</div>`
  return `${head}${chip}<div class="group">${body}${empty}${hidden}</div>`
}

// ---------- looks for new coordinators ----------

export const LOOK_SHAPES: LookShape[] = ['pentagon', 'hex', 'shield']

/** Every color and shape no coordinator uses yet; new coordinators are offered one of these. */
export function freeLooks(coordinators: Coordinator[]): Look[] {
  const taken = new Set(coordinators.map((c) => (c.look ? `${c.look.color}/${c.look.shape}` : '')))
  return PALETTE.flatMap((color) => LOOK_SHAPES.map((shape) => ({ color, shape }))).filter((l) => !taken.has(`${l.color}/${l.shape}`))
}
