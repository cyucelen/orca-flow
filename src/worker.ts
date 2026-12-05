// The plugin's own worker. Orca starts it on the panel's first plugin.request or on an event,
// and transpiles this file when it loads.
//
// The plugin API only reports agent status *changes*, so a fresh panel would show no status.
// `orca worktree ps --json` has the full live snapshot (agents, pinned, unread, last activity),
// so the worker reads that and re-reads it whenever Orca fires an agent or workspace event.
// It is the CLI's JSON, not the plugin API, so it falls back to `workspace.list` if it fails.
//
// Cards (coordinator's goal and priority) come from ~/.orca-flow/cards, written by `orca-flow set`.
// Summaries (end-of-turn status by Haiku) are written to ~/.orca-flow/agents by this worker when
// Orca reports a finished turn (src/summarize.ts). The worker watches that folder.
import { antigravityTurnRecorded, launchAntigravityCoordinator, requireAntigravity } from './antigravity.ts'
import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { costsOf, decide, DEFAULT_CONFIG, diskFreeOf, envSamples, FALLBACK, typicalEnv, updateEnvCosts, type Pressure } from './capacity.ts'
import { closeSessions, loadCockpit, remotePane, removeWorktree, sleepRemote } from './cockpit.ts'
import { assignCoordinators, coordinatorSession, COORDINATOR_HOME, OWNERS_FILE, deleteFolder, isCoordinatorHome, loadLineage, orcaRunner, readCoordinators, readLinearMemory, readOwners, rememberOwners, scaffoldCoordinator, validateName, updateCoordinatorSessions, writeLinearMemory, writeLook, writeOwners, writeCoordinatorSessions, type CoordinatorInfo, type Lineage } from './coordinators.ts'
import { applyGoalAction, assignNext, readGoals } from './goals.ts'
import { readCompleted } from './completed-goals.ts'
import { encodeLinear, linkedIssueOf, linkRows, loadLinear, pruneSent, sendIssue, teamsOf } from './linear.ts'
import { associateSession, chooseSession, conversationRows, currentRecipient, deliverCurrent, deliveryBlock, DeliveryUncertainError, exclusive, memberAgent, memberFrom, memberOf, memberRows, readMemberHistory, reconcileSessions, resumeExactMember, selectCurrent, sessionChoices, verifyConversation, wakeCoordinator, bindLaunched, launchedAgent, launchedTerminal, launchOnce, settlePending, terminalPane, resumeIdFor, withResumeId, conversationSaved, parseProcs, programRuns, providerMessage, askKey, resumeExact, ResumeRefusedError, ResumeRunningError, ResumeUnverifiedError, type Launch, type ListedAgent, type ResumeIo, type TerminalRecord } from './coordinator-sessions.ts'
import { askingRows, asleep, CHAT_KEYS, chatTargets, FOLDED_KEY, SLEEPING_OPEN_KEY, finishedAgents, freeLooks, localRows, NO_RESUME_ID, runSession, showable, type ChatTarget } from './view.ts'
import type { AgentInfo, AgentState, AgentSummary, Bot, Capacity, Coordinator, HostView, LinearData, LostLead, Priority, RestoreOutcome, SettingsState, Snapshot, WakeOutcome, WorkspaceRow, WorkstreamCard, CoordinatorSessions, AnalyticsView, AnalyticsWindow } from './protocol.ts'
import { claimsAsk, leadAgent, leadInWorktree, nextTarget } from './rank.ts'
import { createWriter } from './writer.ts'
import { configFile, configuredWriters, readSettings, writeSettings } from './config.ts'
import { settingsToSave, WRITER_PROVIDERS, type WriterStatus } from './settings.ts'
import { currentSummaryJobs, findTranscript, refreshStale, summaryMatches, summarizePane, summarizeRemote, summaryProviders, turnSummarizer, type Job } from './summarize.ts'
import { ensureOwnLinks, ensureOwnStopHook, ensureSeeds, linksFor, pluginDir, seedsFor, stopHookFor } from './install.ts'
import { bootstrapCoordinator, coordinatorPrompt } from './coordinator-bootstrap.ts'
import { coordinatorLaunchPlan, startCoordinator } from './coordinator-launch.ts'
import { choiceLabel, taskKind, type Availability, type ModelChoice } from './routing.ts'
import { discover, type Exec } from './model-discovery.ts'
import { codexHomeFromAccounts, resolveCli } from './writer.ts'
import { completeSelection, continueHandover, handoverPrompt, handoverStatus, readHandover, readHandoverContext, readOwnership, requireCoordinatorNavigation, saveHandover, transferPlan, type Handover } from './handover.ts'
import { splitRoots, projectSplit, readSplitEvidence, type SplitEvidence } from './split-coordinators.ts'
import { readHandoverProviders } from './handover-providers.ts'
import { keepLeadsOpen, newKeepState } from './keep-leads-open.ts'
import { classifyUnlinked, clearUnconfirmed, currentDispatch, factOf, linkedCandidates, markUnconfirmed, reattachNote, reattachPlan, sendReattachNote, findLostLeads, ledgerEntryOf, linkLedger, linkState, LOST_WINDOW_DAYS, lostScanSettled, leadsOfWorktree, markDismissed, markRestored, movedOn, ownRestored, placeAll, provisionalLeads, readLeads, readRecoveredLeads, readShown, relinkLead, rememberLeads, restoreFits, restoreLead, resumeRoute, runsNow, senderFor, SHOWN_FILE, unlinkedCandidates, writeLeads, writeShown, type Conversation, type DispatchFact, type FoundLead, type LeadLedger, type LiveAgent, type LiveProbe, type LostLeadRow, type RelinkMemory, type ShownLeads, type TaskFact, type UnlinkedCandidate, type UnlinkedLead } from './lost-leads.ts'
import { linkPanes, liveLeadsOf, readUmbrellas, refreshUmbrellas, UMBRELLAS_FILE, unlinkPane, updateUmbrellas, withUmbrellas, type Umbrellas } from './umbrella.ts'
import { coordinatorProviders, firstProvider, readInstalledProviders } from './coordinator-providers.ts'
import { cachedRead, refreshScheduler } from './refresh-schedule.ts'
import { checkForUpdates, readReleases, startUpdate, updateItem, updater, type InstalledPlugin, type UpdateCheck, type UpdateState } from './update.ts'
import { readFootprint, readProcs, startedGroups } from './started.ts'
import { backgroundReader } from './background.ts'
import { conversationOpener, ORCA_PROMPT, seenModel, type Opener, type SeenModel } from './transcripts.ts'
import { agentName, modelLabel, UNKNOWN } from './panel/models.ts'
import { buildBots, isBotRow, readBotFolders, type BotAutomation, type ListedBot } from './bots.ts'
import { reloadPlan, type ReloadScope } from './skill-reload.ts'
import { hostSessionStore, sessionLinks, type CardIdentity, type HostSessions } from './host-sessions.ts'
import { codexReloadReadiness, ensureOwnCodexHooks } from './codex-hooks.ts'
import { antigravityReloadReadiness, ensureOwnAntigravityHooks } from './antigravity-hooks.ts'
import { reloadStatus, skillHash, syncActive, writeRequest } from '../skills/orca-flow/scripts/skill-reload.mjs'
import { modelLabel as tsModelLabel, addNet, agentPids, isSpeedFile, logRoots, logsToRead, parseNettop, prune, readLogs, readSpeedStore, socketDelta, speedView, writeSpeedStore, type LogKind, type LogRoot, type SocketSnapshot, type TokenSpeedWire } from './token-speed.ts'
import { backfillSlice, flushUsage, openUsageStore, pruneUsage, readBackfill, readCoverage, readUsage, recordUsage, RETENTION_MS, startBackfill, writeBackfill, type BackfillRun, type Usage, type UsageStore } from './usage-store.ts'
import { appendLinks, dispatchInfo, paneBinding, readLinks, readRouteLines, snapshotLinks, type DispatchInfo, type LinkRecord } from './usage-links.ts'
import { ensureGoalsStub, ensureUsageStub, GOALS_PATH, USAGE_PATH } from './usage-open.ts'
import { parseTaskTitles, readTitles, runsMissingTitles, writeTitles, type Titles } from './usage-titles.ts'
import { analyticsView, analyticsWindow, buildModel, SUMMARY_DAYS, usageSummary, workstreamView, type AnalyticsModel } from './analytics.ts'
import { createHostPoller, turnTracker, type HostPoller, type HostRun, type RemoteHosts, type RemoteTurn } from './hosts.ts'
import { actionLine, automationArgv, createAutomationsPoller, unavailableLine, type AutomationsPoller } from './automations.ts'
import { hostKey, LOCAL_HOST, safeReason } from '../skills/orca-flow/scripts/hosts.mjs'

const background = backgroundReader()
/** Workaround for stablyai/orca#26192; remove with src/background.ts once Orca ships stablyai/orca#36164. */
const quietPane = (pane: string) => background.quiet(findTranscript(pane).path)
/** Who opened the agent's conversation, from its transcript's first prompt (see `titleOf`). */
const openedBy = (a: PsAgent): Opener | null => a.paneKey
  ? conversationOpener(findTranscript(a.paneKey, undefined, { orcaSession: a.orcaSessionId, provider: a.agentType }))
  : null

/**
 * Pure: the Orca CLI of the Orca that hosts this plugin, so a newer app on this Mac is never shadowed by a stale
 * /Applications/Orca.app. Order: an absolute executable ORCA_CLI_COMMAND, the CLI inside the .app containing
 * `execPath` (a helper process under Contents/Frameworks resolves to the same app), today's /Applications/Orca.app
 * path, then `orca` from PATH. `exists` is injected for tests.
 */
export function orcaBinOf(env: Record<string, string | undefined>, execPath: string, exists: (p: string) => boolean = existsSync): string {
  const cli = env.ORCA_CLI_COMMAND
  if (cli && cli.startsWith('/') && exists(cli)) return cli
  const app = /^(.*?\.app)\//.exec(execPath)?.[1]
  const own = app ? `${app}/Contents/Resources/bin/orca` : null
  if (own && exists(own)) return own
  const fixed = '/Applications/Orca.app/Contents/Resources/bin/orca'
  return exists(fixed) ? fixed : 'orca'
}
const ORCA_BIN = orcaBinOf(process.env, (process as unknown as { execPath?: string }).execPath ?? '')
const DATA_DIR = join(homedir(), '.orca-flow')

/** Most urgent first: what needs the person outranks what is running. */
const URGENCY: AgentState[] = ['blocked', 'waiting', 'working', 'done']

export type PsAgent = {
  address?: string | null
  paneKey?: string
  /** The agent's latest prompt and final message (a paired host's turn summary reads them: its transcript is on that host). */
  prompt?: string | null
  lastAssistantMessage?: string | null
  updatedAt?: number | null
  /** The pane that started this agent (a lead's or coordinator's), when Orca knows it. */
  parentPaneKey?: string | null
  /** Orca's id for the conversation; survives `claude --resume` in a new terminal. */
  orcaSessionId?: string | null
  toolName?: string | null
  toolInput?: string | null
  state?: string
  workingMode?: string | null
  /** The agent's own turn, apart from background work Orca folds into `state`. */
  mainAgent?: { state?: string } | null
  /** What Claude reports on its terminal: `working` while a shell or Monitor of its own still runs. */
  programStatus?: { state?: string } | null
  agentType?: string | null
  hasLivePty?: boolean
  structuredHostOwned?: boolean
  conversationName?: string | null
  taskTitle?: string | null
  displayName?: string | null
}

export type PsWorktree = {
  hostId?: string | null
  path?: string
  isMainWorktree?: boolean
  worktreeId?: string
  parentWorktreeId?: string | null
  identity?: { key?: string }
  displayName?: string
  repo?: string
  branch?: string | null
  isArchived?: boolean
  isPinned?: boolean
  unread?: boolean
  isActive?: boolean
  liveTerminalCount?: number
  workspaceStatus?: string | null
  lastActivityAt?: number | null
  sortOrder?: number
  linkedPR?: { number?: number; url?: string; state?: string; title?: string; checksStatus?: string | null; checksSummary?: { state?: string } | null } | null
  /** The Linear issue linked with `--linear-issue`: its identifier. */
  linkedLinearIssue?: string | null
  agents?: PsAgent[]
  /** Set on an Orca bot's workspace: the bot's name (`botHome` on its home folder). */
  bot?: string | null
  botHome?: boolean
  /**
   * Who created the workspace, on a paired host's rows (`worktree ps --environment`): `{kind:'host'}` on the host
   * itself, `{kind:'paired-device', deviceId}` by a paired client (this machine when the id is its `pairedDeviceId`
   * there). Absent on main worktrees and older rows. See ownedRemotePanes.
   */
  creatorProvenance?: { kind?: string; deviceId?: string | null } | null
}

function shortBranch(branch: string | null | undefined): string | null {
  return branch ? branch.replace(/^refs\/heads\//, '') : null
}

/** Files are keyed by the id with anything unsafe for a filename replaced, as orca-flow writes them. */
const fileKey = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, '_')

export type Store = { cards: Record<string, WorkstreamCard>; summaries: Record<string, AgentSummary> }

function readFolder<T>(dir: string): Record<string, T> {
  if (!existsSync(dir)) return {}
  const out: Record<string, T> = {}
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    try {
      out[file.slice(0, -5)] = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    } catch {
      // A file mid-write or hand-edited badly; the next change reads it again.
    }
  }
  return out
}

/**
 * ~/.orca-flow/routes.jsonl (written by `orca-flow dispatch`, one routed launch per line) as what a
 * row shows: dispatch id -> the logged reason ("normal task → Claude Sonnet · medium"), or for older lines "Claude Sonnet · medium — normal task" (or "— images task" for a typed one). Older lines name the kind `class`. The last line of a dispatch
 * wins (a retry or an escalation); a garbled line is skipped.
 */
export function routeLabels(text: string): Map<string, string> { return parseRoutes(text).labels }

/** routeLabels plus each dispatch's structured choice (the model it asked for), same last-line-wins rule. */
export function parseRoutes(text: string): { labels: Map<string, string>; choices: Map<string, ModelChoice> } {
  const out = new Map<string, string>(), choices = new Map<string, ModelChoice>()
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let r: any
    try { r = JSON.parse(line) } catch { continue }
    const c = r?.choice as ModelChoice | undefined
    if (typeof r?.dispatchId !== 'string' || !r.dispatchId || typeof c?.agent !== 'string' || !c.agent) continue
    choices.set(r.dispatchId, c)
    const kind = taskKind(r.kind ?? r.class)
    // The logged reason, as written, on one line; older lines without one are rebuilt.
    const logged = typeof r.reason === 'string' ? r.reason.replace(/\s+/g, ' ').trim() : ''
    if (logged) { out.set(r.dispatchId, logged.length > 100 ? `${logged.slice(0, 99)}…` : logged); continue }
    const why = typeof r.type === 'string' && r.type ? `${r.type} task${r.attempt > 0 ? ', retried' : ''}`
      : kind ? `${kind} task${r.risk === 'high' ? ', high risk' : ''}${r.attempt > 0 ? ', escalated' : ''}` : ''
    out.set(r.dispatchId, `${choiceLabel(c)}${why ? ` — ${why}` : ''}`)
  }
  return { labels: out, choices }
}

let routesSeen: { key: string; labels: Map<string, string>; choices: Map<string, ModelChoice> } = { key: '', labels: new Map(), choices: new Map() }
/** routeLabels of the file, read again only when its size or time changes; missing reads as empty. */
export function readRoutes(dir = DATA_DIR): Map<string, string> {
  const file = join(dir, 'routes.jsonl')
  let key = ''
  try { const st = statSync(file); key = `${st.size}:${st.mtimeMs}` } catch { return new Map() }
  if (key !== routesSeen.key) {
    try { routesSeen = { key, ...parseRoutes(readFileSync(file, 'utf8')) } } catch { return routesSeen.labels }
  }
  return routesSeen.labels
}
/** The structured choices of the file readRoutes last read (call it first); the same dispatch ids. */
export const readRouteChoices = (): Map<string, ModelChoice> => routesSeen.choices

/** Rows with each dispatched agent's routed model, by its dispatch id. */
export function withRoutes(rows: WorkspaceRow[], dispatchIdOf: Map<string, string> | undefined, labels: Map<string, string>): WorkspaceRow[] {
  if (!dispatchIdOf?.size || !labels.size) return rows
  return rows.map((row) => row.agents.some((a) => labels.has(dispatchIdOf.get(a.paneKey) ?? ''))
    ? { ...row, agents: row.agents.map((a) => { const r = labels.get(dispatchIdOf.get(a.paneKey) ?? ''); return r ? { ...a, route: r } : a }) }
    : row)
}

/** The model catalog Settings → Models last discovered, so a row names a model as Settings does. */
let catalog: Availability | undefined
const PROVIDERS = ['claude', 'codex']
const sameModel = (c: ModelChoice, id: string) => Boolean(c.model) && (c.model === id || (c.agent === 'claude' && id.includes(c.model!)))
/** A model id as Settings names it ("GPT-6 Luna", "Sonnet"), else as the sidebar does ("Opus 5.5", "GPT-5.6 Sol"). */
export function modelName(agent: string, id: string, avail: Availability | undefined = catalog): string {
  const named = modelLabel(agent, id, avail ?? UNKNOWN)
  return named !== id ? named : tsModelLabel(id)
}

/**
 * Each agent's row model, never the Settings default: the model of its latest reply (`seen`), else the
 * model its dispatch asked for (`asked`), else "default" when the route named no model, else nothing.
 * Claude logs no effort, so it comes from the route, and only when the route's model is the one seen.
 */
export function withModels(rows: WorkspaceRow[], dispatchIdOf: Map<string, string> | undefined, choices: Map<string, ModelChoice>, seenOf: (a: AgentInfo) => SeenModel | null, nameOf = modelName): WorkspaceRow[] {
  const modelOf = (a: AgentInfo): AgentInfo['model'] => {
    const provider = a.agentType
    const asked = choices.get(dispatchIdOf?.get(a.paneKey) ?? '')
    const seen = provider && PROVIDERS.includes(provider) ? seenOf(a) : null
    if (seen) {
      const effort = seen.effort ?? (asked && sameModel(asked, seen.model) ? asked.effort : undefined)
      return { name: nameOf(provider!, seen.model), ...(effort ? { effort } : {}), source: 'seen' }
    }
    if (!asked || (provider && asked.agent !== provider)) return undefined
    return asked.model
      ? { name: nameOf(asked.agent, asked.model), ...(asked.effort ? { effort: asked.effort } : {}), source: 'asked' }
      : { name: 'default', source: 'default', provider: agentName(asked.agent) }
  }
  return rows.map((row) => row.agents.length ? { ...row, agents: row.agents.map((a) => { const model = modelOf(a); return model ? { ...a, model } : a }) } : row)
}

export function readStore(dir = DATA_DIR): Store {
  return { cards: readFolder(join(dir, 'cards')), summaries: readFolder(join(dir, 'agents')) }
}

/** Orca's CI checks for a PR, as its worktree card reads them. */
function checksOf(pr: { checksStatus?: string | null; checksSummary?: { state?: string } | null }): 'success' | 'pending' | 'failure' | 'cancelled' | null {
  const s = pr.checksStatus ?? pr.checksSummary?.state ?? null
  return s === 'success' || s === 'pending' || s === 'failure' || s === 'cancelled' ? s : null
}

/** The first question of a pending AskUserQuestion call, from Orca's toolInput (JSON or plain text). */
export function questionOf(a: PsAgent): string | null {
  if (a.state !== 'waiting' || a.toolName !== 'AskUserQuestion' || !a.toolInput) return null
  try {
    const input = JSON.parse(a.toolInput)
    const q = input?.questions?.[0]?.question ?? input?.question
    if (typeof q === 'string' && q.trim()) return q.trim()
  } catch {}
  const m = /"question"\s*:\s*"([^"]+)/.exec(a.toolInput)
  return m ? m[1] : null
}

/**
 * Orca's state, except that an agent whose turn is done and whose only running background work is
 * an artifact watch is done, not monitoring (src/background.ts, until Orca ships stablyai/orca#36164).
 * Both must agree: Claude's terminal status says nothing of its own runs (it reports a shell or a
 * Monitor, of any kind, but not a session cron), and its transcript shows a watch, every shell and
 * Monitor ended, and no cron or scheduled wake-up.
 */
function stateOf(a: PsAgent, quiet: (pane: string) => boolean): { state: AgentState; workingMode: string | null } {
  const idleWatcher = a.agentType !== 'antigravity' && a.state === 'working' && a.workingMode === 'monitoring' && a.mainAgent?.state === 'done'
    && a.programStatus?.state === 'done' && !!a.paneKey && quiet(a.paneKey)
  return idleWatcher ? { state: 'done', workingMode: null } : { state: a.state as AgentState, workingMode: a.workingMode ?? null }
}

/** A title candidate: shows no ids, hashes or paths, and is not Orca's prompt text (ORCA_PROMPT). */
const titleOk = (t: string | null | undefined): t is string => !!t && showable(t) && !ORCA_PROMPT.test(t)

/**
 * The summary's title, then for a conversation Orca opened (its first prompt is Orca's dispatch
 * preamble or a lead/coordinator start prompt) the task title: the provider names a conversation from
 * its first prompt, and from Orca's preamble it makes generic names ("Generate concise task title").
 * A conversation the user opened keeps its own name even when later handed a task. Skip ids
 * (worker-task_…) and Orca's raw prompt text. Who opened it is read only when the names differ; with
 * no transcript, a summary's lead or worker role says Orca did.
 */
function titleOf(a: PsAgent, summary: AgentSummary | null, opened: (a: PsAgent) => Opener | null): string {
  if (titleOk(summary?.title)) return summary.title
  const task = [a.taskTitle, a.displayName].find(titleOk)
  if (task && titleOk(a.conversationName) && a.conversationName !== task) {
    const opener = opened(a) ?? (summary?.role === 'lead' || summary?.role === 'worker' ? 'orca' : null)
    if (opener === 'orca') return task
  }
  return [a.conversationName, a.taskTitle, a.displayName].find(titleOk) || a.agentType || 'Agent'
}

function toAgent(a: PsAgent, store: Store, quiet: (pane: string) => boolean, opened: (a: PsAgent) => Opener | null): AgentInfo | null {
  if (!URGENCY.includes(a.state as AgentState)) return null
  const { state, workingMode } = stateOf(a, quiet)
  const saved = (a.paneKey && store.summaries[fileKey(a.paneKey)]) || null
  const summary = saved && summaryMatches(saved, { orcaSession: a.orcaSessionId, provider: a.agentType }) ? saved : null
  return {
    paneKey: a.paneKey ?? '',
    workingMode,
    coordinator: 'you',
    leadPane: null,
    parentPane: a.parentPaneKey ?? null,
    orcaSession: a.orcaSessionId ?? null,
    dispatch: null,
    terminal: null,
    question: questionOf(a),
    state,
    title: titleOf(a, summary, opened),
    task: a.taskTitle ?? a.displayName ?? null,
    agentType: a.agentType ?? null,
    live: a.hasLivePty === true || a.structuredHostOwned === true,
    summary
  }
}

const highest = (levels: (Priority | undefined)[]) =>
  (levels.filter(Boolean) as Priority[]).sort()[0] ?? null

/**
 * A workspace's plugin id: its identity key, or (folder workspaces have none) the id the plugin API lists for its path.
 * A paired host's row (re-keyed by relabelWorktrees: its hostId is not `local`) has no plugin id: it gets
 * `remote:<its re-keyed worktree id>`, unique per host and never derived from its name, branch or path.
 */
const workspaceId = (w: PsWorktree, idByPath: Map<string, string>) =>
  w.hostId && w.hostId !== LOCAL_HOST ? (w.worktreeId ? `remote:${w.worktreeId}` : null)
  : w.identity?.key ? `identity:${w.identity.key}` : (w.path && idByPath.get(w.path)) || null

/**
 * `quiet(pane)`: the pane's only running background work is an artifact watch (see `stateOf`).
 * `opened(agent)`: who opened the agent's conversation, Orca or the user, or null if unknown (see `titleOf`).
 */
export function fromPs(worktrees: PsWorktree[], store: Store = { cards: {}, summaries: {} }, idByPath = new Map<string, string>(), quiet: (pane: string) => boolean = () => false, opened: (a: PsAgent) => Opener | null = () => null): WorkspaceRow[] {
  const idOf = new Map(worktrees.map((w) => [w.worktreeId, workspaceId(w, idByPath)]))
  return worktrees
    .filter((w) => !w.isArchived && workspaceId(w, idByPath))
    .map((w) => {
      const agents = (w.agents ?? []).map((a) => toAgent(a, store, quiet, opened)).filter((a): a is AgentInfo => a !== null)
      const state = URGENCY.find((s) => agents.some((a) => a.state === s)) ?? null
      const card = w.identity?.key ? (store.cards[fileKey(w.identity.key)] ?? null) : null
      return {
        id: workspaceId(w, idByPath)!,
        name: w.displayName ?? '',
        branch: shortBranch(w.branch),
        repo: w.repo ?? '',
        path: w.path ?? null,
        main: Boolean(w.isMainWorktree),
        agents,
        state,
        priority: card?.priority ?? highest(agents.map((a) => a.summary?.priority)),
        card,
        parentId: (w.parentWorktreeId && idOf.get(w.parentWorktreeId)) || (card?.parent ? `identity:${card.parent}` : null),
        liveTerminals: w.liveTerminalCount ?? 0,
        pinned: !!w.isPinned,
        unread: !!w.unread,
        active: !!w.isActive,
        workspaceStatus: w.workspaceStatus ?? null,
        lastActivityAt: w.lastActivityAt ?? null,
        createdAt: w.sortOrder ?? 0,
        pr: w.linkedPR?.number && w.linkedPR.url ? { number: w.linkedPR.number, url: w.linkedPR.url, state: w.linkedPR.state ?? '', title: w.linkedPR.title ?? '', checks: checksOf(w.linkedPR) } : null,
        linearIssue: linkedIssueOf(w.linkedLinearIssue),
        ...(w.bot ? { bot: w.bot } : {})
      }
    })
}

/**
 * Pure: the lineage with each worker verified on a paired host (lineage.hostDispatchOf, keyed by the
 * host's terminal handle) joined to that host's agent: exactly one agent of that host whose `address`
 * is the handle, as its re-keyed pane. Zero or several agents with that address link nothing (the worker
 * stays with 'you'); never title, branch, workspace name, path, peer prefix or a sole session.
 * A worker whose handle no agent of that host lists any more (its terminal closed) is joined instead to the one agent
 * there that carries the Orca session `sessions` recorded for that handle (src/host-sessions.ts sessionLinks), so the
 * same conversation reopened in a new pane keeps its dispatcher; a direct link by handle always wins.
 */
export function hostLinked(remote: RemoteHosts | null, lineage: Lineage, sessions: HostSessions = {}): Lineage {
  if (!lineage.hostDispatchOf?.size) return lineage
  const dispatcherOf = new Map(lineage.dispatcherOf)
  const dispatchOf = new Map(lineage.dispatchOf ?? [])
  for (const { host, worktrees } of remote?.worktrees ?? []) {
    const agents = worktrees.flatMap((w) => w.agents ?? []).filter((a) => typeof a.address === 'string' && a.address && a.paneKey)
    const count = new Map<string, number>()
    for (const a of agents) count.set(a.address!, (count.get(a.address!) ?? 0) + 1)
    for (const a of agents) {
      const link = count.get(a.address!) === 1 ? lineage.hostDispatchOf.get(hostKey(host.id, a.address!)) : undefined
      if (!link) continue
      dispatcherOf.set(a.paneKey!, link.dispatcher)
      if (dispatchOf.get(a.paneKey!) !== 'open') dispatchOf.set(a.paneKey!, link.state)
    }
  }
  for (const [pane, link] of sessionLinks(remote, lineage, sessions)) {
    if (dispatcherOf.has(pane)) continue
    dispatcherOf.set(pane, link.dispatcher)
    if (dispatchOf.get(pane) !== 'open') dispatchOf.set(pane, link.state)
  }
  return { ...lineage, dispatcherOf, dispatchOf }
}

/** Pure: Orca on that host records this machine (`deviceId`: its `pairedDeviceId` there) as the workspace's creator. */
export const createdHere = (w: Pick<PsWorktree, 'creatorProvenance'>, deviceId: string | null | undefined): boolean =>
  !!deviceId && w.creatorProvenance?.kind === 'paired-device' && w.creatorProvenance.deviceId === deviceId

/**
 * Pure: the paired-host agent panes that belong to this machine, the only ones the sidebar shows. Per host,
 * by host-qualified panes only (a pane without that host's prefix is never shown), an agent is shown when:
 * 1. the lineage links it to a dispatcher here (`linked`: hostLinked's result, so remoteWorkerPane or the host's own
 *    record joined by address), or it was so linked before while its pane stayed listed (`verified`); or
 * 2. its parent pane on that host (`parentPaneKey`, re-keyed by relabelWorktrees) is listed there and shown:
 *    descendants follow their root, so a hidden chat's helpers stay hidden too; or
 * 3. it is a root (no parent pane, or one that host does not list) not linked by the lineage, in a worktree whose
 *    `creatorProvenance` is `paired-device` with this machine's own `pairedDeviceId` on that host (Orca's own rule
 *    for "not someone else's workspace"). Missing provenance or an unknown device id shows nothing: a host's main
 *    worktree has no provenance, and that is where its own chats live.
 * Everything else is the host's own (its pre-existing chats, chats opened there, its own automations) and is hidden.
 * Never by title, repo, worktree name, path, branch or host name.
 */
export function ownedRemotePanes(remote: RemoteHosts | null, linked: Pick<Lineage, 'dispatcherOf'>, verified: ReadonlySet<string> = new Set()): Set<string> {
  const shown = new Set<string>()
  for (const { host, worktrees, pairedDeviceId } of remote?.worktrees ?? []) {
    const prefix = `${host.id}|`
    const byPane = new Map<string, { a: PsAgent; w: PsWorktree }>()
    for (const w of worktrees) for (const a of w.agents ?? []) if (a.paneKey?.startsWith(prefix)) byPane.set(a.paneKey, { a, w })
    const memo = new Map<string, boolean>()
    const decide = (pane: string, path: Set<string>): boolean => {
      const known = memo.get(pane)
      if (known !== undefined) return known
      if (path.has(pane)) return false // a parent loop with no linked agent in it has no root of ours
      path.add(pane)
      const { a, w } = byPane.get(pane)!
      const parent = a.parentPaneKey && a.parentPaneKey !== pane && byPane.has(a.parentPaneKey) ? a.parentPaneKey : null
      const ok = linked.dispatcherOf.has(pane) || verified.has(pane) || (parent ? decide(parent, path) : createdHere(w, pairedDeviceId))
      memo.set(pane, ok)
      return ok
    }
    for (const pane of byPane.keys()) if (decide(pane, new Set())) shown.add(pane)
  }
  return shown
}

/**
 * Pure: the paired hosts' inventory with only this machine's agents (ownedRemotePanes). A worktree with none of them
 * left is left out (the host's own, and an idle one with host, another device's or no provenance), except one Orca
 * records as created by this machine (createdHere), which stays even idle, as Orca's own other-client rule keeps it.
 * A host with no worktree left is left out of `worktrees`.
 * Applied before the rows are built, so the tree, Up next, every count and badge see the same agents. The host
 * list (`hosts`) is untouched: each host stays listed, with its own worktree count (HostView.worktreeCount).
 */
export function ownedRemote(remote: RemoteHosts | null, linked: Pick<Lineage, 'dispatcherOf'>, verified: ReadonlySet<string> = new Set()): RemoteHosts | null {
  if (!remote) return remote
  const shown = ownedRemotePanes(remote, linked, verified)
  return {
    ...remote,
    worktrees: remote.worktrees.flatMap((h) => {
      const worktrees = h.worktrees.flatMap((w) => {
        const agents = (w.agents ?? []).filter((a) => a.paneKey && shown.has(a.paneKey))
        return agents.length || createdHere(w, h.pairedDeviceId) ? [{ ...w, agents }] : []
      })
      return worktrees.length ? [{ ...h, worktrees }] : []
    })
  }
}

/**
 * Pure: the paired hosts' rows, through the same fromPs path as this machine's, each carrying its host
 * (`host`). Nothing local is read for them: no summary or card files, no transcript (`quiet`, `opened`),
 * no plugin workspace ids. Ownership is assignCoordinators over this machine's rows (`local`, as fromPs
 * gave them) plus these with their path and Orca session left out, so a remote agent nests only under a
 * lead or coordinator the lineage names for its re-keyed pane (remoteWorkerPane, or the host's own record of it joined by terminal address, hostLinked), or under its own
 * host's parent pane, and is never joined to a local row, folder or remembered owner. Not focused here
 * (Orca's focus is on this machine), never a bot. `linked`: the host links, when the caller made them from the full
 * inventory before ownedRemote left the host's own agents out (so an address another agent there shares stays
 * ambiguous); by default from `remote` itself.
 */
export function remoteRowsOf(remote: RemoteHosts | null, local: WorkspaceRow[], coordinators: CoordinatorInfo[], lineage: Lineage, owners: ReturnType<typeof readOwners> = {}, summaries: Store['summaries'] = {}, listed: ListedWorkspace[] = [], linked: Lineage = hostLinked(remote, lineage)): WorkspaceRow[] {
  const rows = (remote?.worktrees ?? []).flatMap(({ host, worktrees }) => fromPs(worktrees).map((r): WorkspaceRow => {
    const { bot: _bot, ...row } = r
    const openId = remoteOpenId(listed, host.id, r.path)
    // The host's terminal handle sits in the ps agent's `address`; it is only a flag here (the click resolves it fresh).
    const withHandle = new Set(worktrees.flatMap((w) => w.agents ?? []).filter((a) => a.paneKey && typeof a.address === 'string' && a.address).map((a) => a.paneKey))
    const agents = r.agents.map((a0) => {
      const a = withHandle.has(a0.paneKey) ? { ...a0, hostTerminal: true } : a0
      const summary = remoteSummary(summaries, host.id, a)
      // A card written without the task Orca dispatched this agent with named it from one turn: Orca's name stands.
      const named = !a.task || (summary as { task?: string } | null)?.task === a.task
      return summary ? { ...a, summary, title: named && titleOk(summary.title) ? summary.title : a.title } : a
    })
    return { ...row, agents, priority: highest(agents.map((a) => a.summary?.priority)), active: false, host, ...(openId ? { openId } : {}) }
  }))
  if (!rows.length) return rows
  const hidden = rows.map((r) => ({ ...r, path: null, agents: r.agents.map((a) => ({ ...a, orcaSession: null })) }))
  const assigned = assignCoordinators([...local, ...hidden], coordinators, linked, owners).slice(local.length)
  return rows.map((r, i) => ({ ...r, agents: assigned[i].agents.map((a, j) => ({ ...a, orcaSession: r.agents[j].orcaSession })) }))
}

/** How long a just-seen paired-host agent waits for an ownership read before it shows anyway. */
export const REMOTE_HOLD_MS = 30_000
/** Tests: a snapshot test that does not exercise the hold sets `ms` to 0. */
export const remoteHold: { ms: number; /** Tests: a fake clock. */ now: () => number; /** Tests: a fake scheduler; returns a cancel. */ later: (fn: () => void, ms: number) => () => void } = {
  ms: REMOTE_HOLD_MS,
  now: () => Date.now(),
  later: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return () => clearTimeout(t) }
}
/** Tests: what runs the lineage's `orca` reads (null: the real CLI) and where the coordinators are read from. */
export const lineageSeam: { run: ReturnType<typeof orcaRunner> | null; coordinatorRoot: string; /** Called when a pass has stored its result. */ passed: (() => void) | null; /** Where snapshot() reads and saves the remembered owners. */ ownersFile: string } = { run: null, coordinatorRoot: COORDINATOR_HOME, passed: null, ownersFile: OWNERS_FILE }

/** Pure: the re-keyed panes of every agent on the paired hosts' rows. */
export const remotePaneKeys = (remote: RemoteHosts | null): string[] =>
  (remote?.worktrees ?? []).flatMap(({ worktrees }) => worktrees.flatMap((w) => (w.agents ?? []).map((a) => a.paneKey).filter((k): k is string => !!k)))

/** Pure: some pane is not among those the last lineage read saw (a new one may be a freshly started worker). */
export const hasUnseenPane = (panes: string[], known: ReadonlySet<string>): boolean => panes.some((p) => !known.has(p))

/**
 * Pure: the paired-host panes to keep out of the snapshot for now. An agent first seen at `firstSeen`
 * is held until a lineage pass that started after that moment has completed (`lineageStartedAt`: when
 * the last completed pass started, 0 before any), or `REMOTE_HOLD_MS` from first seen. An agent already
 * visible (first seen before the last completed pass started) is never held again. A pass that started in
 * the same millisecond as the first sighting counts as after it (refreshLineage runs right after).
 */
export function heldRemotePanes(panes: string[], firstSeen: ReadonlyMap<string, number>, lineageStartedAt: number, now: number, holdMs = REMOTE_HOLD_MS): Set<string> {
  const held = new Set<string>()
  for (const p of panes) {
    const at = firstSeen.get(p)
    if (at !== undefined && lineageStartedAt < at && now - at < holdMs) held.add(p)
  }
  return held
}

/** Pure: the rows without the held agents; a row whose agents are all held is left out, one with some shows the rest. */
export function withoutHeld(rows: WorkspaceRow[], held: ReadonlySet<string>): WorkspaceRow[] {
  if (!held.size) return rows
  return rows.flatMap((r) => {
    const agents = r.agents.filter((a) => !held.has(a.paneKey))
    return agents.length === r.agents.length ? [r] : agents.length ? [{ ...r, agents }] : []
  })
}

/**
 * Pure: a paired host's agent's card (summarizeRemote): only one written for that host from what its ps
 * said (`remote`), for the same Orca conversation. A local card never shows on a remote agent.
 */
export function remoteSummary(summaries: Store['summaries'], hostId: string, a: Pick<AgentInfo, 'paneKey' | 'orcaSession'>): AgentSummary | null {
  const card = summaries[fileKey(a.paneKey)] as (AgentSummary & { remote?: { hostId?: string }; orcaSession?: string }) | undefined
  if (!card || card.remote?.hostId !== hostId) return null
  return !card.orcaSession || !a.orcaSession || card.orcaSession === a.orcaSession ? card : null
}

/** Pure: the plugin workspace id a paired host's row (by its `remote:` id) opens by, when Orca lists it; else null. */
export const remoteOpenTarget = (rows: WorkspaceRow[], workspaceId: string): string | null =>
  (workspaceId.startsWith('remote:') && rows.find((r) => r.host && r.id === workspaceId)?.openId) || null

/**
 * Pure: which terminal handle on a paired host an exact click switches to, from that host's FRESH `worktree ps` rows
 * (not re-keyed). `pane` is the agent's pane on that host (the re-keyed paneKey without the host prefix), `session` the
 * Orca session id the clicked row carried. Only an exact match opens: the pane is still listed once, still the same Orca
 * session, still has a live PTY, and its `address` is not shared with another agent on that host (handles are unique per
 * host, not across hosts, and a repeated one cannot say which tab is meant). Never another pane of the same workspace.
 * `closed`: the session is gone or changed (say so, open nothing); `unclear`: it cannot be told apart (say so).
 */
export type RemoteOpenPlan = { ok: true; address: string } | { ok: false; kind: 'closed' | 'unclear'; why: string }
export function remoteOpenAddress(worktrees: PsWorktree[], pane: string, session: string | null | undefined): RemoteOpenPlan {
  const all = worktrees.flatMap((w) => w.agents ?? [])
  const hits = all.filter((a) => a.paneKey === pane)
  if (!hits.length) return { ok: false, kind: 'closed', why: 'its pane is no longer there' }
  if (hits.length > 1) return { ok: false, kind: 'unclear', why: 'its pane is listed more than once' }
  const a = hits[0]
  if ((a.orcaSessionId ?? null) !== (session ?? null)) return { ok: false, kind: 'closed', why: 'that conversation has changed' }
  if (a.hasLivePty !== true) return { ok: false, kind: 'closed', why: 'it has no live terminal' }
  const address = typeof a.address === 'string' && a.address ? a.address : null
  if (!address) return { ok: false, kind: 'unclear', why: 'Orca gave it no terminal handle' }
  if (all.filter((b) => b.address === address).length !== 1) return { ok: false, kind: 'unclear', why: 'its terminal handle is shared by another agent there' }
  return { ok: true, address }
}

/**
 * Opens one paired host's agent tab here, exactly: re-reads that host's `worktree ps` at click time (by environment id,
 * never by name), resolves with remoteOpenAddress, then `terminal switch --environment <id> --terminal <address>`,
 * with `--here`, opened only when Orca reports `focus.navigated` and `focus.revealedHere` both true. Navigation only: never `workspace.open` after a miss, never
 * another pane, never a launch or resume. `reason` is the toast.
 */
export async function openRemoteAgent(
  io: { hosts: { host: { id: string; name: string; environmentId: string } }[]; run: (args: string[], options?: { timeoutMs?: number }) => Promise<any>; log?: (line: string) => void },
  input: { pane: string; session?: string | null }
): Promise<{ opened: boolean; reason?: string }> {
  const bar = input.pane.indexOf('|')
  const hostId = input.pane.startsWith('runtime:') && bar > 0 ? input.pane.slice(0, bar) : null
  const pane = hostId ? input.pane.slice(bar + 1) : ''
  const target = hostId ? io.hosts.find((h) => h.host.id === hostId)?.host : undefined
  if (!target || !pane) return { opened: false, reason: "That host is not paired here any more. Open it in Orca's sidebar." }
  const where = `Open it in Orca's sidebar, under ${target.name}.`
  let ps: any
  try { ps = await io.run(['worktree', 'ps', '--environment', target.environmentId], { timeoutMs: 10_000 }) }
  catch (e) { return { opened: false, reason: `${target.name} did not answer (${safeReason(e)}). ${where}` } }
  const plan = remoteOpenAddress(Array.isArray(ps?.worktrees) ? ps.worktrees : [], pane, input.session)
  if (!plan.ok) {
    return { opened: false, reason: plan.kind === 'closed' ? `That session is closed on ${target.name} (${plan.why}).` : `Orca Flow cannot tell which tab on ${target.name} that is (${plan.why}). ${where}` }
  }
  try {
    // `--here` is the opt-in that reveals the tab on THIS Mac. Without it Orca navigates the host's own window (and
    // answers navigated:true), which changes nothing here. Never send a switch without it.
    const res = await io.run(['terminal', 'switch', '--environment', target.environmentId, '--terminal', plan.address, '--here'], { timeoutMs: 20_000 })
    if (res?.focus?.navigated === true && res?.focus?.revealedHere === true) return { opened: true }
    return { opened: false, reason: `Orca did not show ${target.name}'s tab on this Mac. ${where}` }
  } catch (e) {
    io.log?.(`terminal switch on ${target.name} failed: ${safeReason(e)}`)
    const code = (e as { code?: unknown } | null)?.code
    if (code === 'invalid_argument' && /--here/.test(String((e as Error)?.message ?? ''))) {
      // No released Orca takes `--here` yet, so updating would not help: say it can't, not that it is old.
      return { opened: false, reason: `Orca can't open ${target.name}'s tab here yet. ${where}` }
    }
    return { opened: false, reason: `Orca could not switch to ${target.name}'s tab (${safeReason(e)}). ${where}` }
  }
}

/** Why a paired host's listed workspace did not open here, and where it opens instead (safe to show). */
export function remoteOpenFailed(rows: WorkspaceRow[], workspaceId: string, e: unknown, hostName?: string): string {
  const name = hostName ?? rows.find((r) => r.id === workspaceId)?.host?.name ?? 'That host'
  const code = (e as { code?: unknown } | null)?.code
  return `Orca could not open it here (${typeof code === 'string' && code ? code : safeReason(e)}). Open it in Orca's sidebar, under ${name}.`
}

/**
 * Pure: the panes of one host's fresh rows whose turns may be summarized: the ones the sidebar shows (ownedRemotePanes,
 * with the lineage as last loaded). A hidden pane's turn is left unrecorded (turnTracker `want`), so it is taken by the
 * first probe after the pane becomes shown (a lead that lineage links later), never lost, never spent on a host's own chat.
 */
export function shownRemoteTurnPanes(host: { id: string; name: string; pairedDeviceId?: string | null }, worktrees: PsWorktree[], lineage: Lineage, verified: ReadonlySet<string> = new Set(), sessions: HostSessions = {}): Set<string> {
  const one: RemoteHosts = { hosts: [], worktrees: [{ host: { id: host.id, name: host.name, stale: false, seenAt: null }, worktrees, pairedDeviceId: host.pairedDeviceId ?? null }] }
  return ownedRemotePanes(one, hostLinked(one, lineage, sessions), verified)
}

/** A paired host's finished turn as a summary job: no transcript (summarizeRemote reads only the turn). */
export const remoteSummaryJob = (t: RemoteTurn): Job => ({ pane: t.pane, transcript: '', worktreeId: t.worktreeId, remote: { hostId: t.hostId, prompt: t.prompt, lastAssistant: t.lastAssistant, at: t.at, key: t.key, orcaSession: t.orcaSession, task: t.task } })

/** A workspace as the plugin API's `workspace.list` gives it; `hostId` is absent on an Orca that lists only its own. */
export type ListedWorkspace = { id: string; path: string; hostId?: string | null }
/** This machine's workspace in that list (no host id, or `local`). */
export const isLocalWorkspace = (w: ListedWorkspace) => !w.hostId || w.hostId === LOCAL_HOST

/**
 * A listed workspace's host id as hosts.mjs names it (`hostIdOf`): Orca's provisional contract
 * (host API 1.11, not in Orca 1.4.263) encodes the environment id (`runtime:` + encodeURIComponent).
 */
export const listedHostId = (hostId: string | null | undefined): string | null => {
  if (!hostId) return null
  try { return decodeURIComponent(hostId) } catch { return hostId }
}

/**
 * Pure: the plugin workspace id of a paired host's worktree, when an Orca that lists paired hosts'
 * workspaces names exactly one with that host's id and that exact path; else null. Never by name or
 * branch, and never a workspace of this machine or another host, whatever its path.
 */
export function remoteOpenId(listed: ListedWorkspace[], hostId: string, path: string | null): string | null {
  if (!path || hostId === LOCAL_HOST) return null
  const hits = listed.filter((w) => listedHostId(w.hostId) === hostId && w.path === path)
  return hits.length === 1 ? hits[0].id : null
}

/** A paired host's row id (`remote:<host id>|…`) or agent pane (`runtime:<environment id>|…`, see hostKey). */
export const isRemoteId = (id: unknown): boolean => typeof id === 'string' && (id.startsWith('remote:') || /^runtime:[^|]*\|/.test(id))

/**
 * Why a panel request that acts on a workspace or terminal by id is refused for a paired host's row or
 * agent (none of them is a plugin workspace or this machine's terminal), or null when every id is local.
 * Checked on caca: `orca worktree activate --environment caca` marks the worktree active in caca's own
 * Orca and does not bring it up in this window, so Flow cannot open one; Orca's own sidebar shows the
 * host's worktrees under their project with the host's chip, which is where the reason points.
 */
export function remoteRefusal(ids: unknown[], rows: WorkspaceRow[], hosts: HostView[] = []): string | null {
  const id = ids.find(isRemoteId) as string | undefined
  if (!id) return null
  const row = rows.find((r) => r.host && (r.id === id || r.agents.some((a) => a.paneKey === id)))
  const hostId = id.startsWith('remote:') ? id.slice('remote:'.length).split('|')[0] : id.split('|')[0]
  const name = row?.host?.name ?? hosts.find((h) => h.id === hostId)?.name ?? 'That host'
  return `${name}'s worktrees open from Orca's own sidebar`
}

/** This machine as a host: always reachable; its memory is the local capacity data. */
export function localHost(facts: MemoryFacts, at: number, name = (globalThis as { process?: { platform?: string } }).process?.platform === 'darwin' ? 'This Mac' : 'This computer'): HostView {
  const memory = facts.totalGB != null && facts.availableGB != null ? { totalGB: Math.round(facts.totalGB * 10) / 10, availableGB: Math.round(facts.availableGB * 10) / 10, at: at || null } : null
  return { id: LOCAL_HOST, name, kind: 'local', state: 'reachable', stale: false, checkedAt: at || null, seenAt: at || null, version: null, reason: null, memory, agents: null, remoteWorkers: null }
}

/** Orca's code while a terminal it just started is still attaching to its surface: transient, not a failure. */
export const TERMINAL_ATTACHING = 'terminal_surface_ownership_unavailable'
const attaching = (e: unknown) => (e as { code?: unknown } | null)?.code === TERMINAL_ATTACHING || new RegExp(TERMINAL_ATTACHING).test(String((e as Error | null)?.message ?? ''))

/**
 * `orca terminal list`. While a launched terminal is still attaching, Orca refuses the whole list
 * with TERMINAL_ATTACHING; that one code is retried for about `budgetMs` with backoff (250 ms,
 * doubling, at most 1 s), then thrown as before. Any other error is thrown at once. It only reads.
 */
export async function listTerminals(run: (args: string[]) => Promise<any>, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), budgetMs = 5_000): Promise<TerminalRecord[]> {
  for (let waited = 0, delay = 250; ; delay = Math.min(delay * 2, 1_000)) {
    try { return (await run(['terminal', 'list']))?.terminals ?? [] }
    catch (e) {
      if (!attaching(e) || waited >= budgetMs) throw e
      const step = Math.min(delay, budgetMs - waited)
      await wait(step)
      waited += step
    }
  }
}

/**
 * Waits for the agent of the exact launched terminal (launchedAgent) for up to `timeoutMs`: never the
 * newest pane, never a second launch. Null when Orca has not listed it yet.
 */
export async function awaitLaunched(launch: Launch, io: { terminals: () => Promise<TerminalRecord[]>; row: () => Promise<WorkspaceRow | undefined>; wait?: (ms: number) => Promise<void>; now?: () => number }, timeoutMs = 15_000): Promise<{ row: WorkspaceRow; agent: AgentInfo } | null> {
  const now = io.now ?? Date.now
  const wait = io.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const deadline = now() + timeoutMs
  for (;;) {
    const terminals = await io.terminals()
    const row = await io.row()
    const agent = launchedAgent(launch, terminals, row)
    if (row && agent) return { row, agent }
    if (now() > deadline) return null
    await wait(1000)
  }
}

/**
 * Whether `terminal` is a non-current coordinator member's recorded terminal whose chat is no longer
 * open: its read-only history route, which never opens. A non-current member still open (its agent
 * is live in that terminal) is answerable and opens like any chat; so does a terminal no member
 * records, or the current member's.
 */
export function closedMemberTerminal(coordinators: Pick<Coordinator, 'sessions' | 'members'>[], workspaceId: string, terminal: string): boolean {
  return coordinators.some((c) => c.sessions?.members.some((m) => {
    if (m.id === c.sessions?.current || m.workspaceId !== workspaceId || !m.terminals.includes(terminal)) return false
    const open = c.members?.find((x) => x.id === m.id)?.agent
    return !(open && open.live !== false && open.terminal === terminal)
  }))
}

/**
 * Shows an agent's session: its workspace, then its own tab. `workspace.open` alone lands on
 * whichever tab was last active there, so every agent of a worktree would open its lead's tab. The
 * host API has no call to focus a tab, so the CLI switches to it. With no terminal (a session that
 * slept) or when the switch fails, the workspace alone is shown.
 */
export async function openAgent(
  orca: Pick<OrcaWorkerApi, 'host' | 'log'>,
  run: (args: string[]) => Promise<unknown>,
  input: { workspaceId: string; terminal?: string }
): Promise<{ opened: boolean }> {
  if (input.terminal) {
    try { await run(['terminal', 'switch', '--terminal', input.terminal]) }
    catch (e) { orca.log(`terminal switch failed: ${(e as Error).message}`); return { opened: false } }
  }
  await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
  return { opened: true }
}

/**
 * Option+N: opens the nth chat through the path a click on its row takes (a coordinator wakes or
 * shows its session; an agent shows its workspace and its own tab). Says why when nothing opened.
 */
export async function openNthChat(
  targets: ChatTarget[],
  n: number,
  open: { coordinator: (key: string) => Promise<{ ok: boolean; error?: string }>; chat: (input: { workspaceId: string; terminal?: string; remote?: { pane: string; session?: string | null } }) => Promise<unknown> }
): Promise<string | undefined> {
  const t = targets[n - 1]
  if (!t) return `Orca Flow has no chat ${n}`
  if ('coordinator' in t) {
    const r = await open.coordinator(t.coordinator)
    return r.ok ? undefined : r.error
  }
  const opened = await open.chat(t.remote ? { workspaceId: t.workspaceId, remote: t.remote } : t.terminal ? { workspaceId: t.workspaceId, terminal: t.terminal } : { workspaceId: t.workspaceId }) as { opened?: boolean; reason?: string } | undefined
  return opened?.opened === false ? opened.reason : undefined
}

function runPs(): Promise<PsWorktree[]> {
  return new Promise((resolve, reject) => {
    execFile(ORCA_BIN, ['worktree', 'ps', '--json'], { maxBuffer: 32 * 1024 * 1024, timeout: 10_000 }, (err, stdout) => {
      if (err) return reject(err)
      try {
        const parsed = JSON.parse(stdout)
        if (!parsed.ok) return reject(new Error(parsed.error?.message ?? 'orca worktree ps failed'))
        resolve(parsed.result.worktrees)
      } catch (e) {
        reject(e)
      }
    })
  })
}

async function fromApi(orca: OrcaWorkerApi): Promise<WorkspaceRow[]> {
  const { workspaces } = await orca.host.call('workspace.list')
  // A paired host's workspaces (an Orca that lists them) are no rows of this machine.
  return workspaces.filter((w) => isLocalWorkspace(w)).map((w) => ({
    id: w.id,
    name: w.name,
    branch: shortBranch(w.branch),
    repo: w.path.split('/').filter(Boolean).at(-1) ?? w.path,
    path: w.path,
    main: false,
    agents: [],
    state: null,
    priority: null,
    card: null,
    parentId: null,
    liveTerminals: 0,
    pinned: false,
    unread: false,
    active: false,
    workspaceStatus: null,
    lastActivityAt: null,
    createdAt: 0,
    pr: null
  }))
}

function pressureLevel(): Pressure {
  try {
    const level = Number(execFileSync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8' }).trim())
    return level >= 4 ? 'critical' : level >= 2 ? 'warn' : 'normal'
  } catch {
    return 'unknown'
  }
}

/** What capacity is computed from; refreshed in the background so a snapshot never waits on it. */
export type MemoryFacts = { availableGB: number | null; totalGB: number | null; agentGB: number; envGB: Record<string, number>; diskFreeGB?: number | null }
let memory: MemoryFacts = { availableGB: null, totalGB: null, agentGB: FALLBACK.agentGB, envGB: {} }
let memoryAt = 0
let envAt = 0
let memoryLoading = false

/** Orca's memory report every 15 s; what each project's environment costs every 5 min (a process scan). */
function refreshMemory(rows: WorkspaceRow[], onLoaded: () => void): void {
  const now = Date.now()
  if (memoryLoading || now - memoryAt < 15_000) return
  memoryLoading = true
  const run = orcaRunner(ORCA_BIN)
  ;(async () => {
    const mem = await run(['diagnostics', 'memory'])
    const sessions: { paneKey: string; memory: number; pid?: number }[] = (mem?.worktrees ?? []).flatMap((w: any) => w.sessions ?? [])
    const agentPanes = new Set(rows.flatMap((r) => r.agents.map((a) => a.paneKey)))
    const gb = (b: number) => b / 1024 ** 3
    let envGB = memory.envGB
    if (now - envAt >= 5 * 60_000) {
      const [procs, footprint] = await Promise.all([readProcs(), readFootprint()])
      const pids = sessions.map((s) => s.pid).filter((p): p is number => typeof p === 'number')
      // Priced by what the started processes keep hot in RAM, not their footprint (see started.ts Mem).
      const started = startedGroups(procs, footprint, pids, rows).map((g) => ({ path: g.path, repo: g.repo, gb: g.hotMB / 1024 }))
      const checkouts = rows.filter((r) => r.path && r.agents.length > 0 && !isCoordinatorHome(r.path)).map((r) => ({ path: r.path!, repo: r.repo }))
      envGB = updateEnvCosts(DATA_DIR, envSamples(started, checkouts))
      envAt = now
    }
    const df = await new Promise<string>((resolve) => execFile('df', ['-k', '-P', homedir()], { timeout: 5000 }, (_e, out) => resolve(String(out ?? ''))))
    memory = {
      diskFreeGB: diskFreeOf(df),
      availableGB: mem?.host?.availableMemory ? gb(mem.host.availableMemory) : null,
      totalGB: mem?.host?.totalMemory ? gb(mem.host.totalMemory) : null,
      agentGB: costsOf(sessions.filter((s) => agentPanes.has(s.paneKey)).map((s) => gb(s.memory)), []).agentGB,
      envGB
    }
    memoryAt = now
    onLoaded()
  })()
    .catch(() => {})
    .finally(() => (memoryLoading = false))
}

/** ~/.orca-flow/config.json, the user's settings; empty when it is missing or broken. */
function readConfig(dir = DATA_DIR): Record<string, unknown> {
  try {
    const c = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
    return c && typeof c === 'object' ? c : {}
  } catch {
    return {}
  }
}

/** The same decision `orca-flow capacity` makes, from facts the worker keeps. */
export function capacityOf(rows: WorkspaceRow[], pressure: Pressure, facts: MemoryFacts = memory, dir = DATA_DIR, isHome: (path: string | null) => boolean = isCoordinatorHome): Capacity {
  const config = { ...DEFAULT_CONFIG, ...readConfig(dir) }
  // In general, "can a new workstream start?" prices the typical environment of the projects here.
  const envGB = typicalEnv(facts.envGB)
  const { verdict, freeGB } = decide({ availableGB: facts.availableGB, pressure, config, agentGB: facts.agentGB, envGB })
  const checkouts = rows.filter((r) => r.liveTerminals > 0 && !isHome(r.path))
  return {
    verdict,
    freeGB,
    marginGB: config.marginGB,
    measuring: facts === memory && memoryAt === 0,
    diskFreeGB: facts.diskFreeGB ?? null,
    agentGB: facts.agentGB,
    envGB,
    pressure,
    // The same finished sessions "Sleep all" puts to sleep (an open PR's owner is still at work).
    finishedOpen: finishedAgents(checkouts).length
  }
}

/**
 * Pure: the coordinator's own session among the agents of its folder's row (see coordinatorSession):
 * what its row's face shows, what a click on it brings to the front, and where a message to it is typed.
 */
export const sessionIn = (row: WorkspaceRow): AgentInfo | null =>
  coordinatorSession(row.agents, (pane) => row.agents.some((a) => a.paneKey === pane && a.dispatch !== null))

/**
 * A coordinator's own workspace is its row in the panel, not a worktree in the tree: its session
 * (see coordinatorSession) drives the coordinator's face and ask, and each other agent there becomes
 * a row of its own (folderRows). Fills each coordinator's workspace, focus and session in place;
 * `dirs[i]` is `coordinators[i]`'s folder. Returns the rows the panel shows.
 */
export function foldCoordinatorFolders(all: WorkspaceRow[], coordinators: Coordinator[], dirs: string[]): WorkspaceRow[] {
  const index = new Map(dirs.map((d, i) => [d, i]))
  return all.flatMap((row) => {
    const i = row.path ? index.get(row.path) : undefined
    if (i === undefined) return [row]
    const c = coordinators[i]
    const members = c.sessions?.members.map((m) => { const a = memberAgent(m, all); return { ...m, agent: a?.live === false ? null : a } })
    const current = members?.find((m) => m.id === c.sessions?.current)
    const session = members ? current?.agent ?? null : sessionIn(row)
    c.members = members
    if (!session && !c.sessions) c.sessionNotice = 'No unambiguous coordinator session. Use Sessions to explicitly associate a member and make it current.'
    c.workspaceId = row.id
    c.active = row.active
    c.session = session && (session.live ?? row.liveTerminals > 0) ? session : null
    // A conversation can be awake without a unique pane to open or message.
    c.sessionPanes = current && !session ? memberRows(current, [row]).filter((a) => a.live === true) : []
    // Every row of a member's conversation, so a pane left from before a restart is no duplicate row.
    const memberPanes = new Set((c.sessions ? c.sessions.members.flatMap((m) => memberRows(m, [row])) : session ? conversationRows(row.agents, session) : []).map((a) => a.paneKey))
    return folderRows({ ...row, agents: row.agents.filter((a) => !memberPanes.has(a.paneKey)) }, null, c.key)
  })
}

/**
 * Pure: a row for each agent in a coordinator's folder other than its session (a lead or worker the
 * coordinator started in a tab there), so it shows under the coordinator like a worktree's lead and
 * its ask reaches Up next. No branch or PR: the folder is no worktree, and it is never removed.
 *
 * The folder's open terminals belong to whichever conversations run there, so each row is open only
 * when Orca says its own pane is (`live`). A closed conversation is one row however many panes Orca
 * kept of it (closedRows), and none while the same conversation runs in another pane here.
 */
export function folderRows(row: WorkspaceRow, session: AgentInfo | null, coordinator: string): WorkspaceRow[] {
  const agents = row.agents.filter((a) => a !== session)
  const base = { ...row, branch: null, pr: null, folderOf: coordinator }
  const open = agents.filter((a) => a.live !== false).map((a) => ({
    ...base,
    agents: [a],
    state: a.state,
    priority: row.card?.priority ?? a.summary?.priority ?? null,
    liveTerminals: 1
  }))
  return [...open, ...closedRows(base, row.agents, agents.filter((a) => a.live === false))]
}

/**
 * Pure: one row per closed conversation (its Orca conversation id and agent; a pane without one is
 * its own), standing for its newest pane, with `resumeId` only when exactly one provider id is bound
 * to it (resumeIdOf). Nothing for a conversation that still runs in another pane among `all`.
 */
function closedRows(base: WorkspaceRow, all: AgentInfo[], closed: AgentInfo[]): WorkspaceRow[] {
  const groups = new Map<string, AgentInfo[]>()
  for (const a of closed) {
    if (conversationRows(all, a).some((x) => x.live !== false)) continue
    const key = a.orcaSession ? JSON.stringify([a.orcaSession, a.agentType]) : JSON.stringify([a.paneKey])
    groups.set(key, [...(groups.get(key) ?? []), a])
  }
  return [...groups.values()].map((panes) => {
    // Its newest summary carries the latest title; this picks what the row shows, never the resume id.
    const a = panes.reduce((x, y) => ((y.summary?.updatedAt ?? 0) > (x.summary?.updatedAt ?? 0) ? y : x))
    const resumeId = resumeIdOf(panes)
    return { ...base, agents: [a], state: a.state, priority: base.card?.priority ?? a.summary?.priority ?? null, liveTerminals: 0, ...(resumeId ? { resumeId } : {}) }
  })
}

/**
 * Pure: the provider id to resume a closed conversation by, from the summaries of its panes: each
 * must be bound to the pane's own Orca conversation and agent (its orcaSession and providerSession,
 * as the summarizer read them from that conversation's transcript). Several different ids, or none,
 * give nothing: never the newest, the only file or Orca's own conversation id.
 */
export function resumeIdOf(panes: AgentInfo[]): string | undefined {
  const ids = new Set(panes.flatMap((a) => {
    const s = a.summary
    return a.orcaSession && a.agentType && s?.orcaSession === a.orcaSession && s.providerSession?.provider === a.agentType && s.providerSession.id
      ? [s.providerSession.id] : []
  }))
  const [id] = ids
  return ids.size === 1 && id !== panes[0].orcaSession ? id : undefined
}

/**
 * Resumes a closed conversation of a coordinator's folder (its Asleep row, found again in `rows`) by
 * its exact provider id, and shows the exact terminal the resume returned. It reads and writes no
 * coordinator membership, current member or run routing, and closes or switches no other session.
 * `pending`, per conversation: the terminal a click resumed it in; while that terminal lives, a click
 * adopts it and resumes nothing again.
 */
export async function resumeFolderConversation(rows: WorkspaceRow[], target: { workspaceId: string; pane: string }, io: ResumeIo & { open: (workspaceId: string, terminal: string) => Promise<boolean>; terminals: () => Promise<TerminalRecord[]> }, pending: Map<string, Launch>): Promise<{ ok: boolean; error?: string; starting?: boolean }> {
  const row = rows.find((r) => r.id === target.workspaceId && r.folderOf && r.agents[0]?.paneKey === target.pane)
  const a = row?.agents[0]
  if (!row || !a) return { ok: false, error: 'That conversation is no longer in this coordinator folder. Nothing was launched.' }
  if (!asleep(row)) return a.terminal && await io.open(row.id, a.terminal) ? { ok: true } : { ok: false, error: 'This conversation is open again; nothing was launched.' }
  if (!row.resumeId || !a.agentType) return { ok: false, error: `${NO_RESUME_ID}. Nothing was launched.` }
  const key = askKey(row, a)
  const known = pending.get(key)
  if (known && (known.sessionId !== row.resumeId || !launchedTerminal(await io.terminals(), known.terminalId))) pending.delete(key)
  let bound: Awaited<ReturnType<typeof resumeExact>>
  try { bound = await resumeExact({ workspaceId: row.id, agent: a.agentType, sessionId: row.resumeId }, io, pending.get(key)) }
  catch (e) {
    if (e instanceof ResumeRunningError) { pending.set(key, e.launch); return { ok: true, starting: true, error: e.message } }
    pending.delete(key)
    if (e instanceof ResumeRefusedError || e instanceof ResumeUnverifiedError) return { ok: false, error: e.message }
    return { ok: false, error: `The conversation could not be resumed: ${(e as Error).message}` }
  }
  const terminal = bound.agent.terminal!
  pending.set(key, { workspaceId: row.id, terminalId: terminal, agent: a.agentType, sessionId: row.resumeId })
  return await io.open(row.id, terminal) ? { ok: true } : { ok: false, error: 'The conversation resumed, but its terminal could not be shown.' }
}

/** Every row of the last snapshot, coordinator workspaces included (the panel's rows leave them out). */
let allRows: WorkspaceRow[] = []

/** Summary targets include every live member, independently of which member receives messages.
 * Never read persisted lastAgent history as live inventory. A contradictory pane is unavailable,
 * not an invitation to choose the first member, current recipient, or provider.
 */
export function summaryAgents(snap: Pick<Snapshot, 'rows' | 'coordinators'> & Pick<Partial<Snapshot>, 'bots'>): { agent: AgentInfo; worktreeId?: string }[] {
  const candidates = [
    // A paired host's agents have no transcript, summary or terminal here.
    ...localRows(snap.rows).flatMap((r) => r.agents.map((agent) => ({ agent, worktreeId: r.id }))),
    // A bot's chats are summarized like any agent's, so a bot that asks reaches Up next the same way.
    ...(snap.bots ?? []).flatMap((b) => b.chats.map(({ agent, workspaceId }) => ({ agent, worktreeId: workspaceId }))),
    ...(snap.coordinators ?? []).flatMap((c) => c.members !== undefined
      ? c.members.flatMap((m) => m.agent && m.agent.orcaSession === m.orcaSession && m.agent.agentType === m.agentType
        ? [{ agent: m.agent, worktreeId: m.workspaceId }] : [])
      : c.session ? [{ agent: c.session, worktreeId: c.workspaceId ?? undefined }] : [])
  ]
  const panes = new Map<string, { agent: AgentInfo; worktreeId?: string } | null>()
  for (const target of candidates) {
    const a = target.agent
    if (!a.paneKey || a.live === false) continue
    if (!panes.has(a.paneKey)) { panes.set(a.paneKey, target); continue }
    const previous = panes.get(a.paneKey)
    if (previous && (previous.worktreeId !== target.worktreeId || previous.agent.orcaSession !== a.orcaSession
      || previous.agent.agentType !== a.agentType || previous.agent.state !== a.state)) panes.set(a.paneKey, null)
  }
  return [...panes.values()].filter((target): target is { agent: AgentInfo; worktreeId?: string } => target !== null)
}

/** With `idle`, only panes whose own turn is not running. */
export function livePanes(snap: Pick<Snapshot, 'rows' | 'coordinators'> & Pick<Partial<Snapshot>, 'bots'>, idle = false): string[] {
  return summaryAgents(snap).filter(({ agent }) => !idle || agent.state === 'done' || agent.state === 'waiting').map(({ agent }) => agent.paneKey)
}

/** A coordinator's workspace has a live session: an open terminal with an agent in it. */
export function isLive(dir: string, rows = allRows): boolean {
  return rows.some((r) => r.path === dir && r.liveTerminals > 0 && r.agents.length > 0)
}

/** The last lineage loaded; refreshed in the background so a snapshot never waits on it. `pending` until the first pass lands. */
let lineage: Lineage = { dispatcherOf: new Map(), paneOf: new Map(), pending: true }
let splitEvidence: SplitEvidence | undefined
let lineageAt = 0
let lineageLoading = false
/**
 * The first lineage pass has ended (landed or failed). The lost-lead scan waits for it: both read every run, and the
 * lineage is what places the live rows, so it gets Orca's CLI first. Not reset by a forced re-read (lineageAt = 0).
 */
let lineageTried = false
/** When the last completed lineage pass started (0 before the first): what a paired-host agent's first sighting is compared with. */
let lineageStartedAt = 0
/** When each paired-host agent pane was first seen (heldRemotePanes); entries of panes that are gone are dropped. */
const remoteFirstSeen = new Map<string, number>()
/**
 * Paired-host panes the lineage once linked to a dispatcher here (ownedRemotePanes rule 1), kept while the host still
 * lists them: a pass that misses a run (a failed worker-list) does not hide this machine's lead. Not saved: after a
 * restart a pane shows again once a pass links it.
 */
const remoteVerified = new Set<string>()
/**
 * Which Orca session each of this machine's paired-host dispatches runs (src/host-sessions.ts), saved across restarts:
 * what keeps a dispatch linked when the host reopens its conversation in a new pane. Tests swap `file` and `run`.
 */
export const hostSessionSeam: { file: string | undefined; run: ReturnType<typeof orcaRunner> | null } = { file: undefined, run: null }
let hostSessions: ReturnType<typeof hostSessionStore> | null = null
const hostSessionsOf = () => (hostSessions ??= hostSessionStore({ file: hostSessionSeam.file, run: () => hostSessionSeam.run ?? lineageSeam.run ?? orcaRunner(ORCA_BIN), cards: () => readFolder<CardIdentity>(join(DATA_DIR, 'agents')) }))
/** Records the host panes `linked` names and forgets those no longer listed (`panes`); returns the set. */
function verifyRemote(linked: Pick<Lineage, 'dispatcherOf'>, panes: readonly string[]): ReadonlySet<string> {
  const listed = new Set(panes)
  for (const p of [...remoteVerified]) if (!listed.has(p)) remoteVerified.delete(p)
  for (const p of panes) if (linked.dispatcherOf.has(p)) remoteVerified.add(p)
  return remoteVerified
}
/** The redraw due when the oldest held agent's cap runs out (heldRemotePanes), so it shows at once. */
let holdRedraw: { at: number; cancel: () => void } | null = null
/** A lineage pass started before a reset must not land after it. */
let lineageGen = 0

/** Schedules `onLoaded` for the earliest cap deadline among `held` (nothing held: cancels); one timer at a time. */
function scheduleHoldRedraw(held: ReadonlySet<string>, onLoaded: () => void): void {
  let at = Infinity
  for (const p of held) at = Math.min(at, (remoteFirstSeen.get(p) ?? Infinity) + remoteHold.ms)
  if (holdRedraw && holdRedraw.at === at) return
  holdRedraw?.cancel()
  holdRedraw = null
  if (at === Infinity) return
  const cancel = remoteHold.later(() => { holdRedraw = null; onLoaded() }, Math.max(0, at - remoteHold.now()))
  holdRedraw = { at, cancel }
}

/** Tests: forget the lineage, first sightings and the pending redraw. */
export function resetRemoteHold(): void {
  lineageGen++
  lineage = { dispatcherOf: new Map(), paneOf: new Map(), pending: true }
  splitEvidence = undefined
  lineageAt = 0
  keptAt = 0
  lineageLoading = false
  lineageTried = false
  lineageStartedAt = 0
  lineagePanes = new Set()
  remoteFirstSeen.clear()
  remoteVerified.clear()
  hostSessions = null
  holdRedraw?.cancel()
  holdRedraw = null
}

/** Agent panes that existed when the lineage last loaded: a new one may be a freshly started worker. */
let lineagePanes = new Set<string>()

/** The paired hosts' poller (src/hosts.ts), made by activate; null before. */
let hostPoller: HostPoller | null = null

/** Tests: the `worktree ps` read and the CLI runner activate() uses, and the refresh timing. Null: the real CLI. */
export const refreshSeam: { ps: (() => Promise<PsWorktree[]>) | null; run: ReturnType<typeof orcaRunner> | null; waitMs: number; maxWaitMs: number; providersMs: number } = { ps: null, run: null, waitMs: 300, maxWaitMs: 1000, providersMs: 5 * 60_000 }
/**
 * When the poller's first `environment list` runs (hosts.json shows the last-known hosts at once) and
 * what runs its commands. Orca is busy right after a start, and a mounted test worker (gone within
 * seconds) never reaches the real Orca for a host; tests swap `run` for a fake.
 */
export const hostPolling: { startAfterMs: number; run: HostRun | null; /** Tests: stands in for Settings → Features → Paired hosts. */ on: (() => boolean) | null } = { startAfterMs: 10_000, run: null, on: null }

/**
 * The automations poller's seam, like hostPolling: when its first read runs, what runs its commands (reads, and the
 * pane's Run now / Turn on / Turn off), and (tests) what stands in for Settings → Features → Automations.
 */
export const automationPolling: { startAfterMs: number; run: HostRun | null; on: (() => boolean) | null; /** Tests: where the last-known data goes instead of ~/.orca-flow/automations.json. */ file: string | null; /** Tests: false reads this Mac's list itself instead of reusing the bots read's. */ reuseBotsList: boolean } = { startAfterMs: 12_000, run: null, on: null, file: null, reuseBotsList: true }

function refreshLineage(orca: OrcaWorkerApi, onLoaded: () => void, panes: string[], roots: ReturnType<typeof splitRoots>, includeRemote = false): void {
  const unseen = hasUnseenPane(panes, lineagePanes)
  if (lineageLoading || remoteHold.now() - lineageAt < (unseen ? 10_000 : 60_000)) return
  lineageLoading = true
  const startedAt = remoteHold.now()
  const gen = lineageGen
  const seen = new Set(panes)
  const run = lineageSeam.run ?? orcaRunner(ORCA_BIN)
  Promise.all([loadLineage(run, Date.now(), false, { includeRemote }), readSplitEvidence(run, roots).catch(() => undefined)])
    .then(([next, split]) => {
      if (gen !== lineageGen) return
      splitEvidence = split
      lineagePanes = seen
      lineage = next
      lineageAt = remoteHold.now()
      lineageStartedAt = startedAt
      lineageTried = true
      onLoaded()
      lineageSeam.passed?.()
    })
    .catch((e: Error) => {
      // A failed first pass still lets the lost-lead scan start (refreshLostLeads waits for one to end).
      const first = gen === lineageGen && !lineageTried
      if (first) lineageTried = true
      const hadSplit = splitEvidence !== undefined
      splitEvidence = undefined
      if (first || hadSplit) onLoaded()
      orca.log(`coordinator lineage failed: ${e.message}`)
    })
    .finally(() => { if (gen === lineageGen) lineageLoading = false })
}

/**
 * Leads Orca abandoned in a restart (src/lost-leads.ts), as last read: Orca's CLI is read in the
 * background every few minutes (and at once after a Restore), so a snapshot never waits on it.
 * `restoredHere`: leads restored since that read, left out until the next one confirms it.
 */
let lostFound: FoundLead[] = []
let lostAt = 0
let lostLoading = false
const restoredHere = new Set<string>()
/** The lost leads of the last snapshot before any was hidden (lostWhileRemoving): what a removal dismisses. */
let lostPlaced: LostLead[] = []

/**
 * A worktree whose removal runs (sidebar.removeWorktree). Removal closes its sessions first and runs a
 * slow archive hook, so for a minute the leads in it would show as "Asleep · Restore" (Orca records a
 * closed terminal as a failed worker) and the row the person clicked would be gone, with its
 * "Removing…" status. `shown` holds the lost leads already on screen when it started (they stay, and
 * show its progress); `row` is the worktree's row from then, kept on screen until the removal ends.
 */
export type Removal = { id: string; path: string | null; shown: Set<string>; row: WorkspaceRow }
const removals = new Map<string, Removal>()

/** Pure: the lost leads, without the ones that appeared in a worktree being removed (those that were shown before stay). */
export function lostWhileRemoving<L extends LostLead>(lost: L[], removing: Iterable<Pick<Removal, 'id' | 'path' | 'shown'>>): L[] {
  const mine = [...removing]
  return mine.length ? lost.filter((l) => !mine.some((r) => !r.shown.has(l.dispatchId) && leadInWorktree(l, r))) : lost
}

/**
 * Pure: the rows with each worktree being removed as it was when the removal began: the agents whose
 * sessions the removal closed stay on screen (as they were) until it ends, so their rows can show
 * "Removing…" and, when it fails, why. Rows of other worktrees are untouched.
 */
export function withRemoving(rows: WorkspaceRow[], removing: Iterable<Pick<Removal, 'id' | 'row'>>): WorkspaceRow[] {
  let out = rows
  for (const { id, row: before } of removing) {
    const now = out.find((r) => r.id === id)
    if (!now) { out = [...out, before]; continue }
    const have = new Set(now.agents.map((a) => a.paneKey))
    const closed = before.agents.filter((a) => !have.has(a.paneKey))
    if (closed.length) out = out.map((r) => r === now ? { ...now, agents: [...now.agents, ...closed] } : r)
  }
  return out
}
const LOST_RECHECK_MS = 5 * 60_000
/** While Orca's inventory is still settling after a start (lostScanSettled), the scan runs again this soon. */
const LOST_RETRY_MS = 15_000
/** A run still missing from Orca's run list this long after the first snapshot is gone, not late. */
const LOST_SETTLE_MS = 2 * 60_000
/** The last completed scan: when, and the runs Orca listed for it. */
let lostScan: { at: number; runs: string[] } | null = null
/** Whether the last snapshot found Orca's inventory settled; until then the scan retries every LOST_RETRY_MS. */
let lostSettled = false
/** When this worker took its first snapshot (the settle window starts there). */
let firstSnapshotAt = 0
/** A scan started before a reset must not land after it. */
let lostGen = 0
/**
 * Tests: what the lost-lead scan runs (null: the real CLI), the clock, where the shown leads are kept,
 * and how long the settle window and retry are.
 */
export const lostSeam: { run: ReturnType<typeof orcaRunner> | null; now: () => number; shownFile: string; settleMs: number; retryMs: number } = { run: null, now: () => Date.now(), shownFile: SHOWN_FILE, settleMs: LOST_SETTLE_MS, retryMs: LOST_RETRY_MS }

/** Tests: forget the lost-lead scan and the settle window, as a fresh worker starts. */
export function resetLostLeads(): void {
  lostGen++
  lostFound = []
  lostAt = 0
  lostLoading = false
  lostScan = null
  lostSettled = false
  firstSnapshotAt = 0
  restoredHere.clear()
  lostConversations.clear()
}

/**
 * Keeps a lead's reopened dispatch open (src/keep-leads-open.ts): once for each lineage read, in the
 * background, so a snapshot never waits on Orca. What it kept, and what failed and when, is remembered.
 */
const keepState = newKeepState()
let keptAt = 0
let keeping = false

function keepLeadsRetained(orca: OrcaWorkerApi, ledger: LeadLedger): void {
  if (keeping || lineageAt === 0 || lineageAt === keptAt || !lineage.attemptOf?.size) return
  keeping = true
  keptAt = lineageAt
  keepLeadsOpen(lineageSeam.run ?? orcaRunner(ORCA_BIN), [...lineage.attemptOf.values()], ledger, keepState)
    .then(({ kept, warnings }) => {
      for (const id of kept) orca.log(`kept lead dispatch ${id} open`)
      for (const w of warnings) orca.log(w)
    })
    .catch((e: Error) => orca.log(`keeping leads open failed: ${e.message}`))
    .finally(() => (keeping = false))
}

function refreshLostLeads(orca: OrcaWorkerApi, onLoaded: () => void): void {
  const now = lostSeam.now()
  // Lineage first: the scan (dozens of reads) starts once the first lineage pass has ended, so it never delays it.
  if (!lineageTried || lostLoading || now - lostAt < (lostSettled ? LOST_RECHECK_MS : lostSeam.retryMs)) return
  lostLoading = true
  const gen = lostGen
  const seen = { runs: [] as string[] }
  findLostLeads(lostSeam.run ?? orcaRunner(ORCA_BIN), readLeads(), readRecoveredLeads(), Date.now(), seen)
    .then((found) => {
      if (gen !== lostGen) return
      const changed = JSON.stringify(found) !== JSON.stringify(lostFound) || !lostScan
      lostFound = found
      lostAt = lostSeam.now()
      lostScan = { at: lostAt, runs: seen.runs }
      restoredHere.clear()
      lostConversations.clear()
      if (changed) onLoaded()
    })
    .catch((e: Error) => { if (gen === lostGen) lostAt = lostSeam.now(); orca.log(`lost leads failed: ${e.message}`) })
    .finally(() => { if (gen === lostGen) lostLoading = false })
}

/**
 * Pure: the lost leads as the snapshot carries them. Before the first lineage pass (`pending`) a lead placed under
 * 'you' may still belong to a coordinator the runs name, so it is marked provisional and the panel holds it back.
 */
export function withProvisionalLost<L extends LostLead>(leads: L[], pending: boolean): L[] {
  return pending ? leads.map((l) => (l.coordinator === 'you' ? { ...l, provisional: true } : l)) : leads
}

/** A coordinator's name as the sidebar shows it ('you' is You). */
export const nameOfCoordinator = (snap: Pick<Snapshot, 'coordinators'>, key: string) => (key === 'you' ? 'You' : snap.coordinators.find((c) => c.key === key)?.name ?? key)

/**
 * Pure: the snapshot's lost leads: placed under their coordinators, each with the live terminal its
 * Restore sends from. Left out: dismissed and continued ones (the ledger: a scan read before a Restore
 * landed still lists it), `skip`, and any whose conversation runs now (`live`: one row per lead).
 */
export function lostLeadsOf(found: FoundLead[], ctx: Parameters<typeof placeAll>[1], skip: Set<string> = new Set(), live: LiveAgent[] = []): LostLeadRow[] {
  return placeAll(found.filter((f) => {
    const kept = ctx.ledger[f.dispatchId]
    if (skip.has(f.dispatchId) || kept?.dismissedAt || kept?.restoredAs) return false
    if (live.some((a) => a.dispatch === f.dispatchId)) return false
    return !kept || !runsNow(kept, live, ctx.ledger)
  }), ctx)
}

/**
 * Pure: the lost leads across an Orca restart (`settled` false while Orca's inventory still answers
 * late or partially): what the scan found, plus each lead the sidebar showed before (`shown`) that
 * the scan has not confirmed yet, as `checking` under its ledger coordinator. Once settled, only the
 * scan's leads show: a lead it did not find is gone (finished, removed), never shown twice.
 */
export function restartLeadsOf(found: FoundLead[], ctx: Parameters<typeof placeAll>[1] & { shown: ShownLeads; agents: LiveAgent[]; settled: boolean; listedRuns?: string[] }, skip: Set<string> = new Set()): LostLeadRow[] {
  const pending = ctx.settled ? [] : provisionalLeads(ctx.shown, ctx.ledger, ctx.agents, new Set(found.map((f) => f.dispatchId)), ctx.listedRuns)
  return lostLeadsOf([...found, ...pending], ctx, skip, ctx.agents)
}

/**
 * Pure: the lost lead a Restore or Reattach click names, unless it was brought back already: restored
 * here since the last scan (`restored`), or continued in the ledger (restoredAs, which Restore writes
 * before the next snapshot drops the row). A second click, or Restore all over a lead restored a moment
 * ago, so never sends twice.
 */
export function stillLost(id: string, lost: LostLeadRow[], restored: ReadonlySet<string>, ledger: LeadLedger): LostLeadRow | undefined {
  if (restored.has(id) || ledger[id]?.restoredAs) return undefined
  return lost.find((l) => l.dispatchId === id)
}

/** Each lost lead's provider conversation found from its transcript (by its old pane and Orca session), read once per scan. */
const lostConversations = new Map<string, Conversation | null>()

/**
 * The lost leads with their provider conversation filled in from their transcript when the ledger
 * did not record it: a transcript (or its provider id) is what lets Restore continue the conversation
 * (`resumable`). `find` stands in for the transcript lookup in tests.
 */
export function withConversations(found: FoundLead[], find: (f: FoundLead) => Conversation | null = transcriptOfLost): FoundLead[] {
  return found.map((f) => {
    if (f.conversation) return f
    if (!lostConversations.has(f.dispatchId)) lostConversations.set(f.dispatchId, find(f))
    const conversation = lostConversations.get(f.dispatchId)
    return conversation ? { ...f, conversation } : f
  })
}

function transcriptOfLost(f: FoundLead): Conversation | null {
  if (!f.agentType || (!f.paneKey && !f.orcaSession)) return null
  const found = findTranscript(f.paneKey ?? '', undefined, { orcaSession: f.orcaSession, provider: f.agentType })
  const p = found.path ? found.source?.providerSession : null
  return p?.id && p.provider === f.agentType ? { agent: f.agentType, id: p.id } : null
}

/** Pure: the runs a settled lost-lead scan must list: those of the leads still to confirm, and of the ledger's recent leads. */
export function expectedRuns(shown: ShownLeads, ledger: LeadLedger, today: string): string[] {
  const since = new Date(Date.parse(today) - LOST_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10)
  const ids = new Set([...shown.live, ...shown.lost])
  return [...new Set(Object.values(ledger).filter((e) => e && !e.restoredAs && !e.dismissedAt && (ids.has(e.dispatchId) || e.seen >= since)).map((e) => e.runId))]
}

/**
 * Pure: the leads on screen now, by dispatch: live leads the ledger follows (each at its current
 * dispatch) and the lost ones. A lead shown before (`prev`) whose run Orca has not listed in both the
 * lost-lead scan and the lineage (`listed`) is kept as it was: settling by time must not forget a lead
 * whose run Orca still has to list.
 */
export function shownNow(ledger: LeadLedger, live: LiveAgent[], lost: Pick<LostLeadRow, 'dispatchId' | 'checking'>[], prev: ShownLeads = { live: [], lost: [] }, listed: (runId: string) => boolean = () => true): ShownLeads {
  const liveIds = new Set(live.map((a) => a.dispatch).filter((d): d is string => Boolean(d)))
  const followed = (id: string) => Boolean(ledger[id]) && !ledger[id].restoredAs && !ledger[id].dismissedAt
  const leads = Object.values(ledger).filter((e) => e && followed(e.dispatchId) && liveIds.has(currentDispatch(e.dispatchId, ledger))).map((e) => e.dispatchId)
  const carried = (ids: string[]) => ids.filter((id) => followed(id) && !listed(ledger[id].runId) && !runsNow(ledger[id], live, ledger))
  return { live: [...new Set([...leads, ...carried(prev.live)])], lost: [...new Set([...lost.map((l) => l.dispatchId), ...carried(prev.lost)])] }
}

/**
 * Relink (src/lost-leads.ts): a lead running again without its dispatch is found on every scan, from
 * the ledger and Orca's lineage. What Orca says about its dead dispatch and its run's tasks is read in
 * the background (a snapshot never waits on it); `relinks` holds each conversation's attempts.
 */
const linkFacts = new Map<string, { fact: DispatchFact | null; at: number }>()
const runTasks = new Map<string, { tasks: TaskFact[]; at: number }>()
const relinks = new Map<string, RelinkMemory>()
/** The unlinked leads of the last scan, by pane: what Reattach acts on. */
let lastUnlinked = new Map<string, UnlinkedLead>()
let linkLoading = false
/** What Orca said about an unlinked lead's dispatch and its run's tasks is read again after this. */
const LINK_FACT_MS = 60_000

function refreshLinkFacts(orca: OrcaWorkerApi, onLoaded: () => void, candidates: UnlinkedCandidate[], now = Date.now()): void {
  if (linkLoading || !candidates.length) return
  // A dead dispatch stays dead, but its task can move on (a retry): both are read again each minute.
  const stale = (at: number | undefined) => at === undefined || now - at > LINK_FACT_MS
  const ids = [...new Set(candidates.map((c) => c.entry.dispatchId))].filter((id) => stale(linkFacts.get(id)?.at))
  const runIds = [...new Set(candidates.map((c) => linkFacts.get(c.entry.dispatchId)?.fact?.runId ?? c.entry.runId))].filter((id) => stale(runTasks.get(id)?.at))
  if (!ids.length && !runIds.length) return
  linkLoading = true
  const run = orcaRunner(ORCA_BIN)
  void (async () => {
    for (const id of ids) {
      const shown = await run(['orchestration', 'worker-show', '--dispatch', id, '--full']).catch(() => undefined)
      if (shown === undefined) continue
      const fact = factOf(shown)
      // The latest dispatch of its task: a retry or follow-up there means the task moved on (movedOn).
      if (fact?.taskId) fact.latestOfTask = (await run(['orchestration', 'dispatch-show', '--task', fact.taskId, '--full']).catch(() => null))?.dispatch?.id ?? null
      linkFacts.set(id, { fact, at: Date.now() })
    }
    for (const id of runIds) {
      const listed = await run(['orchestration', 'task-list', '--run', id]).catch(() => undefined)
      if (Array.isArray(listed?.tasks)) runTasks.set(id, { tasks: listed.tasks, at: Date.now() })
    }
  })().catch((e: Error) => orca.log(`relink reads failed: ${e.message}`)).finally(() => { linkLoading = false; onLoaded() })
}

/**
 * Pure: the provider conversation a live agent runs: from its summary when that is bound to its own
 * Orca conversation (as resumeIdOf reads it), else from its transcript source (`source`), else none.
 */
export function conversationOfAgent(a: AgentInfo, source: (a: AgentInfo) => { provider: string; id: string } | null | undefined = () => null): Conversation | null {
  const s = a.summary
  if (a.agentType && s?.providerSession?.provider === a.agentType && (!a.orcaSession || s.orcaSession === a.orcaSession) && s.providerSession.id && s.providerSession.id !== a.orcaSession) return { agent: a.agentType, id: s.providerSession.id }
  const found = a.agentType ? source(a) : null
  return found?.id && found.provider === a.agentType ? { agent: a.agentType, id: found.id } : null
}

/** Pure: the live agents with a terminal and no dispatch bound to their pane: who may be an unlinked lead. */
export function liveProbes(rows: WorkspaceRow[], attemptOf: Map<string, unknown> | undefined, conversationOf: (a: AgentInfo) => Conversation | null): LiveProbe[] {
  return rows.flatMap((r) => r.agents.filter((a) => a.live !== false && a.terminal && !attemptOf?.has(a.paneKey))
    .map((a) => ({ paneKey: a.paneKey, terminal: a.terminal, orcaSession: a.orcaSession, agentType: a.agentType, conversation: conversationOf(a), state: a.state, coordinator: a.coordinator, title: a.title })))
}

/** Pure: the rows with each unlinked lead marked on its agent, and placed under its coordinator when nothing else placed it. */
export function withUnlinked(rows: WorkspaceRow[], unlinked: UnlinkedLead[]): WorkspaceRow[] {
  if (!unlinked.length) return rows
  const byPane = new Map(unlinked.map((u) => [u.agent.paneKey, u]))
  return rows.map((r) => r.agents.some((a) => byPane.has(a.paneKey)) ? { ...r, agents: r.agents.map((a) => {
    const u = byPane.get(a.paneKey)
    return u ? { ...a, unlinked: u.unlinked, coordinator: a.coordinator === 'you' ? u.entry.coordinator : a.coordinator } : a
  }) } : r)
}

/** Writes the ledger as `change` leaves it (null or the same ledger: nothing changed, nothing written). */
function saveLeads(orca: OrcaWorkerApi, change: (ledger: LeadLedger) => LeadLedger | null): void {
  try {
    const ledger = readLeads()
    const next = change(ledger)
    if (next && next !== ledger) writeLeads(next)
  } catch (e) { orca.log(`saving leads failed: ${(e as Error).message}`) }
}

/** Records a relink: the old dispatch continues as the new one, with the conversation's history; the lead's pane is its coordinator's. */
function recordRelink(orca: OrcaWorkerApi, u: UnlinkedLead, restored: { dispatchId: string; taskId: string; terminal: string; delivery: string }): void {
  try {
    const here = restored.terminal === u.agent.terminal
    writeLeads(linkLedger(readLeads(), u.entry.dispatchId, {
      dispatchId: restored.dispatchId, taskId: restored.taskId, runId: u.fact.runId ?? u.entry.runId, title: u.agent.title,
      paneKey: here ? u.agent.paneKey : '', orcaSession: here ? u.agent.orcaSession : u.entry.orcaSession,
      ...((u.agent.conversation ?? u.entry.conversation) ? { conversation: (u.agent.conversation ?? u.entry.conversation)! } : {})
    }))
    if (here) writeOwners(ownRestored(readOwners(), u.entry.coordinator, [u.agent.paneKey, u.agent.orcaSession]))
  } catch (e) { orca.log(`recording relinked lead ${u.entry.dispatchId} failed: ${(e as Error).message}`) }
}

/**
 * Relinks one unlinked lead in the background, one attempt per conversation at a time (`relinks`):
 * mails its dead dispatch from its coordinator (relinkLead), records the result in the ledger, and on
 * failure remembers why, so relinkDecision waits before the same sender tries again. An unclear result
 * (`unconfirmed`) is remembered here and in the ledger (relinkUnconfirmed, so a restart does not resend
 * it): relinkDecision then never mails that dispatch again on its own while the lead runs in that pane.
 */
function startRelink(orca: OrcaWorkerApi, u: UnlinkedLead, onLoaded: () => void): void {
  const prev = relinks.get(u.key)
  if (prev?.inFlight || !u.sender || !u.agent.terminal) return
  relinks.set(u.key, { failures: prev?.failures ?? 0, at: prev?.at ?? 0, sender: prev?.sender ?? null, code: prev?.code ?? '', error: prev?.error ?? '', inFlight: true })
  const fail = (code: string, error: string) => relinks.set(u.key, { failures: (prev?.failures ?? 0) + 1, at: Date.now(), sender: u.sender, code, error })
  orca.log(`relinking lead ${u.entry.dispatchId} (${u.agent.title}) in ${u.agent.terminal} from ${u.sender}`)
  relinkLead(orcaRunner(ORCA_BIN), { dispatchId: u.entry.dispatchId, runId: u.fact.runId ?? u.entry.runId, taskId: u.fact.taskId ?? u.entry.taskId, coordinator: u.entry.coordinator, agentType: u.entry.agentType, terminal: u.agent.terminal, pane: u.agent.paneKey }, u.sender)
    .then((o) => {
      if (o.restored) recordRelink(orca, u, o.restored)
      orca.log(o.ok ? (o.restored ? `relinked lead ${u.entry.dispatchId} as ${o.restored.dispatchId}${o.warnings?.length ? ` (${o.warnings.join(' ')})` : ''}` : `lead ${u.entry.dispatchId} is linked after all (checked after an unclear receipt)`) : `relinking lead ${u.entry.dispatchId} ${o.code === 'unconfirmed' ? 'is unconfirmed, not sent again on its own' : 'failed'}: ${o.error}`)
      if (o.ok) {
        relinks.delete(u.key)
        if (!o.restored) saveLeads(orca, (l) => clearUnconfirmed(l, [u.entry.dispatchId]))
      } else if (o.code === 'unconfirmed') {
        const error = o.error ?? 'Orca did not confirm a new link'
        relinks.set(u.key, { failures: (prev?.failures ?? 0) + 1, at: Date.now(), sender: u.sender, code: 'unconfirmed', error, dispatchId: u.entry.dispatchId, paneKey: u.agent.paneKey })
        saveLeads(orca, (l) => markUnconfirmed(l, u.entry.dispatchId, { at: new Date().toISOString(), paneKey: u.agent.paneKey, error }))
      } else fail(o.code === 'unbound' ? 'consumer_fenced' : o.code ?? 'failed', o.error ?? 'Orca refused it')
    })
    .catch((e: Error) => fail('failed', e.message))
    .finally(() => { lineageAt = 0; linkFacts.delete(u.entry.dispatchId); onLoaded() })
}

/**
 * What Orca said about bots at the last read: `orca bot list` (null until it answered once) and
 * `orca automations list`. Both are slow-ish CLI calls, so they are read in the background at most
 * once a minute and a snapshot never waits on them; a failed read keeps the last good one.
 */
let botData: { listed: ListedBot[] | null; automations: BotAutomation[] } = { listed: null, automations: [] }
let botDataAt = 0
/** When the bots read's `automations list` last answered: the automations poller reuses that list while it is fresh. */
let botAutomationsAt = 0
let botDataLoading = false
let botsWereOn = true
/** The last duplicate adoptions logged, so each is logged once, not at every snapshot. */
let botDuplicatesLogged = ''

function refreshBotData(orca: OrcaWorkerApi, onLoaded: () => void): void {
  if (botDataLoading || Date.now() - botDataAt < 60_000) return
  botDataLoading = true
  const run = orcaRunner(ORCA_BIN)
  Promise.all([
    run(['bot', 'list'], { timeoutMs: 10_000 }).then((r) => (Array.isArray(r?.bots) ? (r.bots as ListedBot[]) : null)).catch((e: Error) => { orca.log(`orca bot list failed: ${e.message}`); return undefined }),
    run(['automations', 'list'], { timeoutMs: 10_000 }).then((r) => (Array.isArray(r?.automations) ? (r.automations as BotAutomation[]) : [])).catch(() => undefined)
  ])
    .then(([listed, automations]) => {
      const next = { listed: listed === undefined ? botData.listed : listed, automations: automations ?? botData.automations }
      if (automations !== undefined) botAutomationsAt = Date.now()
      const changed = JSON.stringify(next) !== JSON.stringify(botData)
      botData = next
      botDataAt = Date.now()
      if (changed) onLoaded()
    })
    .finally(() => (botDataLoading = false))
}

/** Pure: the snapshot's bots from the bot workspaces and what Orca said; logs a bot two coordinators adopted. */
export function botsOf(botRows: WorkspaceRow[], coordinators: Coordinator[], data: { listed: ListedBot[] | null; automations: BotAutomation[] }, log: (line: string) => void = () => {}, folders = readBotFolders(), now = Date.now()): Bot[] | null {
  if (data.listed === null && botRows.length === 0) return null
  const { bots, duplicates } = buildBots({ listed: data.listed, folders, automations: data.automations, botRows, coordinators, now })
  const said = duplicates.map((d) => `bot ${d.bot} is listed by ${[d.kept, ...d.also].join(', ')}; it shows under ${d.kept}`).join('\n')
  if (said && said !== botDuplicatesLogged) log(said)
  botDuplicatesLogged = said
  return bots
}

/**
 * Rows whose agents carry the pane of their live umbrella. With the lineage loaded (`loaded`), the
 * links first roll forward to each lead's current dispatch and session, and stale ones go (written
 * only on change); before that the store is only read.
 */
export function umbrellaRows(rows: WorkspaceRow[], dispatchIdOf: Map<string, string> | undefined, ledger: LeadLedger, loaded: boolean, path = UMBRELLAS_FILE, log: (line: string) => void = () => {}): WorkspaceRow[] {
  let store: Umbrellas
  try {
    store = loaded ? updateUmbrellas(path, (s) => refreshUmbrellas(s, liveLeadsOf(rows, dispatchIdOf), ledger)) : readUmbrellas(path)
  } catch (e) {
    log(`saving umbrella links failed: ${(e as Error).message}`)
    store = readUmbrellas(path)
  }
  return withUmbrellas(rows, store, dispatchIdOf, ledger)
}

export async function snapshot(
  orca: OrcaWorkerApi,
  ps: () => Promise<PsWorktree[]> = runPs,
  onLineage: () => void = () => {},
  /** Settings → Features → Bots. Off: `orca bot list` is not read and the snapshot carries no bots. */
  botsOn = true,
  /** The paired hosts as last polled (src/hosts.ts); never probes. Null: no paired host, no `hosts` and no remote rows. */
  remote: () => RemoteHosts | null = () => hostPoller?.view() ?? null
): Promise<Snapshot> {
  const onDisk = readCoordinators(lineageSeam.coordinatorRoot)
  if (!firstSnapshotAt) firstSnapshotAt = lostSeam.now()
  const coordinators: Coordinator[] = onDisk.map(({ key, name, repos, look, linearTeams, bots, sessions, sessionNotice, dir }) => ({ key, name, repos, look, linearTeams, bots, sessions, sessionNotice, handover: handoverStatus(dir), members: sessions?.members.map((m) => ({ ...m, agent: null })), workspaceId: null as string | null, session: null as AgentInfo | null, active: false }))
  try {
    refreshMemory(allRows, onLineage)
    // Switching Bots on reads at once, not at the next minute; the cached read may be old by then.
    if (botsOn) {
      if (!botsWereOn) botDataAt = 0
      refreshBotData(orca, onLineage)
    }
    botsWereOn = botsOn
    // Lost leads are read from Orca's runs, not from ps: also while ps is not answering yet.
    refreshLostLeads(orca, onLineage)
    const worktrees = await ps()
    const roots = splitRoots(worktrees, onDisk.map(c => c.dir))
    const paired = remote()
    const remotePanes = remotePaneKeys(paired)
    const seenAt = remoteHold.now()
    for (const p of remotePanes) if (!remoteFirstSeen.has(p)) remoteFirstSeen.set(p, seenAt)
    for (const p of [...remoteFirstSeen.keys()]) if (!remotePanes.includes(p)) remoteFirstSeen.delete(p)
    refreshLineage(orca, onLineage, [...allRows.flatMap(r => r.agents.map(a => a.paneKey)), ...remotePanes], roots, paired !== null)
    // Folder workspaces (your coordinators live in them) have no identity key; ask the plugin API for their ids.
    // Only this machine's: an Orca that lists paired hosts' workspaces too may have the same path on one.
    // While a paired host has rows, the same list says which of them Orca can open here (remoteOpenIds).
    const idByPath = new Map<string, string>()
    // This machine's agents on the paired hosts only (ownedRemotePanes): the host's own chats never reach a row,
    // so the tree, Up next, counts and badges below never see them. Links come from the full inventory.
    const linked = hostLinked(paired, lineage, hostSessionsOf().observe(paired, lineage, onLineage))
    const owned = ownedRemote(paired, linked, verifyRemote(linked, remotePanes))
    const remoteListed = owned?.worktrees.some((h) => h.worktrees.length) ?? false
    let listed: ListedWorkspace[] = []
    if (worktrees.some((w) => !w.identity?.key) || remoteListed) {
      listed = (await orca.host.call('workspace.list').catch(() => null))?.workspaces ?? []
      for (const w of listed) if (isLocalWorkspace(w)) idByPath.set(w.path, w.id)
    }
    const owners = readOwners(lineageSeam.ownersFile)
    const store = readStore()
    const localPs = fromPs(worktrees, store, idByPath, quietPane, openedBy)
    const routed = withRoutes(assignCoordinators(localPs, onDisk, lineage, owners), lineage.dispatchIdOf, readRoutes())
    const modeled = withModels(routed, lineage.dispatchIdOf, readRouteChoices(), (a) => a.paneKey ? seenModel(findTranscript(a.paneKey, undefined, { orcaSession: a.orcaSession, provider: a.agentType })) : null)
    // Each live agent's provider conversation (Claude session, Codex thread): the same in every terminal it is resumed in.
    const transcriptConversation = (a: AgentInfo) => { const f = findTranscript(a.paneKey, undefined, { orcaSession: a.orcaSession, provider: a.agentType }); return f.path ? f.source?.providerSession ?? null : null }
    // Read once per agent per snapshot: the ledger, relink and the lost-lead dedupe below all ask.
    const conversations = new Map<string, Conversation | null>()
    const conversationOf = (a: AgentInfo) => {
      if (!conversations.has(a.paneKey)) conversations.set(a.paneKey, conversationOfAgent(a, transcriptConversation))
      return conversations.get(a.paneKey) ?? null
    }
    // Record every live lead's coordinator, run and conversation, so a lead whose process exits is placed, restored and relinked (src/lost-leads.ts).
    const ledger = readLeads()
    const leads = lineageAt > 0 ? rememberLeads(modeled, lineage, ledger, undefined, conversationOf) : null
    if (leads) try { writeLeads(leads) } catch (e) { orca.log(`saving leads failed: ${(e as Error).message}`) }
    const ledgerNow: LeadLedger = leads ?? ledger
    keepLeadsRetained(orca, ledgerNow)
    // A lead running again in a terminal with no dispatch: marked on its row, and relinked once it is idle.
    const candidates = lineageAt > 0 ? unlinkedCandidates(liveProbes(modeled, lineage.attemptOf, conversationOf), ledgerNow, lineage.attemptOf) : []
    refreshLinkFacts(orca, onLineage, candidates)
    const facts = new Map([...linkFacts].map(([id, f]) => [id, f.fact]))
    const unlinked = classifyUnlinked(candidates, {
      facts, tasks: new Map([...runTasks].map(([id, t]) => [id, t.tasks])),
      live: lineage.paneOf, runs: lineage.runs ?? [], ledger: ledgerNow, coordinators: onDisk, memory: relinks, nameOf: (key) => nameOfCoordinator({ coordinators }, key)
    })
    // Linked after all (its dispatch is bound to its pane under a new terminal handle): an unclear relink mark of it goes.
    const verified = linkedCandidates(candidates, facts, lineage.paneOf).filter((id) => ledgerNow[id]?.relinkUnconfirmed)
    if (verified.length) saveLeads(orca, (l) => clearUnconfirmed(l, verified))
    for (const u of unlinked) if (u.decision.relink) startRelink(orca, u, onLineage)
    lastUnlinked = new Map(unlinked.map((u) => [u.agent.paneKey, u]))
    const marked = withUnlinked(modeled, unlinked)
    // Remember who each agent works for, so it keeps its coordinator if resumed in a new terminal.
    const remembered = rememberOwners(marked, owners)
    if (remembered) try { writeOwners(remembered, lineageSeam.ownersFile) } catch (e) { orca.log(`saving owners failed: ${(e as Error).message}`) }
    // A lead that runs again is relinked, not restored: its lost row goes.
    const running = new Set(candidates.map((c) => c.entry.dispatchId))
    // Each lead's live umbrella, so the tree can draw it under that lead (src/umbrella.ts).
    const all = umbrellaRows(marked, lineage.dispatchIdOf, ledgerNow, lineageAt > 0, UMBRELLAS_FILE, (line) => orca.log(line))
    // Across an Orca restart: until Orca's inventory settles, a lead shown before stays, as checking; once settled, what was shown is saved for the next start.
    // Each carries its provider conversation, so a lead running again under a new Orca session and pane (a resume in
    // another terminal, pane bound to a dispatch or not) never also shows as an Asleep row: one row per lead.
    const liveAgents: LiveAgent[] = marked.flatMap((r) => r.agents.filter((a) => a.live !== false).map((a) => ({ dispatch: lineage.dispatchIdOf?.get(a.paneKey) ?? null, orcaSession: a.orcaSession, paneKey: a.paneKey, conversation: lineageAt > 0 ? conversationOf(a) : null })))
    const shown = readShown(lostSeam.shownFile)
    const settled = lineageAt > 0 && lostScanSettled(lostScan, expectedRuns(shown, ledgerNow, new Date().toISOString().slice(0, 10)), firstSnapshotAt, lostSeam.now(), lostSeam.settleMs)
    lostSettled = settled
    lostPlaced = restartLeadsOf(withConversations(lostFound), { ledger: ledgerNow, owners: remembered ?? owners, coordinators: onDisk, runs: lineage.runs ?? [], live: lineage.paneOf, shown, agents: liveAgents, settled, listedRuns: lostScan?.runs ?? [] }, new Set([...restoredHere, ...running]))
    // A worktree being removed: the leads its closed sessions turn into lost ones stay hidden until it ends.
    const lostLeads = lostWhileRemoving(lostPlaced, removals.values())
    const lineageRuns = new Set((lineage.runs ?? []).map((r) => r.id))
    if (settled) try { writeShown(shownNow(ledgerNow, liveAgents, lostLeads, shown, (runId) => Boolean(lostScan?.runs.includes(runId)) && lineageRuns.has(runId)), lostSeam.shownFile) } catch (e) { orca.log(`saving the shown leads failed: ${(e as Error).message}`) }
    allRows = all
    for (let i = 0; i < onDisk.length; i++) {
      const c = onDisk[i]
      const folder = all.filter((r) => r.path === c.dir)
      let saved = c.sessions
      let migrated: CoordinatorSessions | undefined
      if (!saved && lineageAt > 0 && folder.length === 1) {
        const a = sessionIn(folder[0])
        // Record once from established unambiguous membership, never elect a replacement.
        if (a?.orcaSession && a.terminal && a.live && lineagePanes.has(a.paneKey)) {
          const member = memberFrom(folder[0], a)
          saved = migrated = { version: 1, current: member.id, members: [member] }
        }
      }
      if (saved) {
        saved = reconcileSessions(saved, all)
        if (JSON.stringify(saved) !== JSON.stringify(c.sessions)) {
          // Refreshes overlap, and c.sessions was read before this one awaited ps: reconcile what is
          // on disk now, so a refresh or selection that wrote meanwhile is kept, not a swap failure.
          try { saved = updateCoordinatorSessions(c.dir, (disk) => { const base = disk ?? migrated; return base && reconcileSessions(base, all) }) } catch (e) {
            orca.log(`saving coordinator membership failed: ${(e as Error).message}`)
            saved = readCoordinators().find((other) => other.key === c.key)?.sessions
            coordinators[i].sessionNotice = 'Membership could not be saved or changed during refresh. The saved selection is preserved.'
          }
        }
        c.sessions = saved
        coordinators[i].sessions = saved
      }
      if (!saved) {
        coordinators[i].sessions = { version: 1, current: null, members: [] }
        coordinators[i].sessionNotice = 'No verified unambiguous membership. Explicitly associate a session in Sessions, then make it current.'
      }
      const routes = (lineage.runs ?? []).filter((r) => saved?.members.some((m) => m.terminals.includes(r.terminal)))
      const current = saved?.members.find((m) => m.id === saved.current)
      const currentAgent = current ? memberAgent(current, all) : null
      coordinators[i].routing = !lineageAt ? 'Run routing unverified.' : !routes.length ? 'No verified run route. Selecting current does not claim a run.' : routes.some((r) => r.terminal !== currentAgent?.terminal) ? 'Some runs still route to a previous member. Pending asks keep their source; changing current does not rebind runs.' : 'Existing runs route to the current terminal.'
    }
    // A bot's workspaces show in the Bots section only: not in the tree or search.
    const botRows = all.filter((r) => isBotRow(r))
    const rows = withRemoving(foldCoordinatorFolders(all.filter((r) => !isBotRow(r)), coordinators, onDisk.map((c) => c.dir)), removals.values())
    for (const c of coordinators) {
      c.split = projectSplit(c, all, roots, splitEvidence)
      if (c.split) c.routing = 'Main and auxiliary conversations receive reports for the runs shown under their names.'
    }
    // Off: no bots at all, so the section, bot chats in Up next, the counts and summaries see none (bot rows stay out of `rows`).
    const bots = botsOn ? botsOf(botRows, coordinators, botData, (line) => orca.log(line)) : undefined
    // Paired hosts' rows come after this machine's; everything above (owners, sessions, bots, capacity) saw local rows only.
    const held = heldRemotePanes(remotePanes, remoteFirstSeen, lineageStartedAt, remoteHold.now(), remoteHold.ms)
    scheduleHoldRedraw(held, onLineage)
    const remoteRows = withoutHeld(remoteRowsOf(owned, localPs, onDisk, lineage, owners, store.summaries, listed, linked), held)
    return {
      rows: remoteRows.length ? [...rows, ...remoteRows] : rows, source: 'cli', capacity: capacityOf(all, pressureLevel()), coordinators, ready: lineageAt > 0, ...(bots !== undefined ? { bots } : {}),
      ...(paired ? { hosts: [localHost(memory, memoryAt), ...paired.hosts] } : {}), ...(lostLeads.length ? { lostLeads: withProvisionalLost(lostLeads, lineage.pending === true) } : {})
    }
  } catch (e) {
    orca.log(`orca worktree ps failed, using workspace.list: ${(e as Error).message}`)
    // Orca's CLI is not ready (a cold start): the leads shown before, and any the scan found, stay in the tree meanwhile.
    let lostLeads: LostLeadRow[] = []
    try {
      lostLeads = lostWhileRemoving(restartLeadsOf(withConversations(lostFound), { ledger: readLeads(), owners: readOwners(lineageSeam.ownersFile), coordinators: onDisk, runs: lineage.runs ?? [], live: lineage.paneOf, shown: readShown(lostSeam.shownFile), agents: [], settled: lostSettled, listedRuns: lostScan?.runs ?? [] }, restoredHere), removals.values())
    } catch (err) { orca.log(`lost leads while Orca starts failed: ${(err as Error).message}`) }
    return { rows: (await fromApi(orca)).filter((r) => !isBotRow(r)), source: 'api', capacity: null, coordinators, ...(lostLeads.length ? { lostLeads: withProvisionalLost(lostLeads, lineage.pending === true) } : {}) }
  }
}

/**
 * Pure: the snapshot with focus moved to the workspace Orca just reported, so the panel's border
 * follows at once instead of after the next CLI read. A workspace matches by one of its agents'
 * terminals, else by name and branch.
 */
export function withFocus(snap: Snapshot, context: { branch: string; displayName: string; terminals: { id: string }[] } | null): Snapshot {
  const ids = new Set((context?.terminals ?? []).map((t) => t.id))
  const branchOf = (b: string) => b.replace(/^refs\/heads\//, '')
  const focused = (name: string, branch: string | null, agents: AgentInfo[]) =>
    !!context && (agents.some((a) => a.terminal !== null && ids.has(a.terminal)) || (name === context.displayName && branchOf(branch ?? '') === branchOf(context.branch)))
  return {
    ...snap,
    rows: snap.rows.map((r) => ({ ...r, active: !r.host && focused(r.name, r.branch, r.agents) })),
    coordinators: snap.coordinators.map((c) => ({ ...c, active: focused(c.name, null, c.session ? [c.session] : []) || (!!context && c.name === context.displayName) }))
  }
}

/** What an `agent.status.changed` event says of one pane: the only fields withStatus applies. */
export type StatusChange = { paneKey: string; state: AgentState; mainAgent?: { state: AgentState } }

/**
 * Pure: the snapshot with one agent's status as Orca just reported it, so the panel shows it at once instead of after
 * the next CLI read (as withFocus does for focus). The next read stays the source of truth. Only what the event carries
 * changes: that agent's state, and its row's most urgent state. Monitoring is not in the event: Orca shows it only while
 * working, so a state other than working drops it, and working keeps what the last read said. Left to the next read
 * (the same snapshot back): an unknown state, a pane in no local row or coordinator session (a paired host's panes are
 * host-qualified and never match), and working with the turn itself done, which stateOf may show as done from fields
 * the event lacks (an idle artifact watch).
 */
export function withStatus(snap: Snapshot, change: StatusChange): Snapshot {
  if (!URGENCY.includes(change.state)) return snap
  if (change.state === 'working' && change.mainAgent?.state === 'done') return snap
  const apply = (a: AgentInfo): AgentInfo =>
    a.paneKey !== change.paneKey || a.state === change.state ? a : { ...a, state: change.state, workingMode: change.state === 'working' ? a.workingMode : null }
  let hit = false
  const rows = snap.rows.map((r) => {
    if (r.host || !r.agents.some((a) => a.paneKey === change.paneKey && a.state !== change.state)) return r
    hit = true
    const agents = r.agents.map(apply)
    return { ...r, agents, state: URGENCY.find((s) => agents.some((a) => a.state === s)) ?? r.state }
  })
  const coordinators = snap.coordinators.map((c) => {
    const session = c.session && apply(c.session)
    const members = c.members?.map((m) => (m.agent && apply(m.agent) !== m.agent ? { ...m, agent: apply(m.agent) } : m))
    const sessionPanes = c.sessionPanes?.map(apply)
    const same = <X>(a: X[] | undefined, b: X[] | undefined) => (a ?? []).every((x, i) => x === b![i])
    if (session === c.session && same(members, c.members) && same(sessionPanes, c.sessionPanes)) return c
    hit = true
    return { ...c, session, ...(members ? { members } : {}), ...(sessionPanes ? { sessionPanes } : {}) }
  })
  return hit ? { ...snap, rows, coordinators } : snap
}

/** A pane tree inside one tab, and tab groups split side by side, as `orca terminal list --include-visual-layouts` gives them. */
type LayoutPane = { type?: string; tabId?: string; leafId?: string; first?: LayoutPane; second?: LayoutPane }
type LayoutNode = { type?: string; activeTabId?: string | null; tabs?: { tabId?: string; activeLeafId?: string | null; panes?: LayoutPane }[]; first?: LayoutNode; second?: LayoutNode }
export type VisualLayout = { worktreeId?: string; root?: LayoutNode }

/**
 * Pure: the pane in front in each tab group: the group's active tab, and that tab's active pane, as
 * `<tabId>:<leafId>` (the agents' paneKey). No Orca event or host call names the focused tab, and
 * Orca does not say which of several side-by-side groups has focus, so each group's front pane counts.
 */
export function focusedPanes(layouts: VisualLayout[] | undefined): string[] {
  const leaves = (p?: LayoutPane): LayoutPane[] =>
    !p ? [] : p.type === 'pane-split' ? [...leaves(p.first), ...leaves(p.second)] : p.type === 'terminal' ? [p] : []
  const front = (n?: LayoutNode): string[] => {
    if (!n) return []
    if (n.type === 'split') return [...front(n.first), ...front(n.second)]
    const tab = n.tabs?.find((t) => t.tabId === n.activeTabId)
    const pane = leaves(tab?.panes).find((l) => l.leafId === tab?.activeLeafId)
    return pane?.tabId && pane.leafId ? [`${pane.tabId}:${pane.leafId}`] : []
  }
  return (layouts ?? []).flatMap((l) => front(l.root))
}

/**
 * Every workspace's front panes, or null when Orca could not say (then only the focused workspace's
 * lead is marked). Which workspace is focused comes from Orca's own flag on the rows, so the panel
 * marks only that one's. Not `--worktree active`: the CLI resolves it from the current directory,
 * and this worker runs in `/`, so it always failed and every worktree marked its lead.
 */
export async function readFocus(run: (args: string[], options?: { timeoutMs?: number }) => Promise<any>): Promise<string[] | null> {
  try {
    const listed = await run(['terminal', 'list', '--include-visual-layouts'], { timeoutMs: 5000 })
    return focusedPanes(listed?.visualLayouts)
  } catch {
    return null
  }
}

const samePanes = (a: string[] | null, b: string[] | null) => (a === null || b === null ? a === b : a.length === b.length && a.every((p) => b.includes(p)))

const LEVEL_WORD: Record<Priority, string> = { P0: 'now', P1: 'today', P2: 'soon', P3: 'someday' }

/** The status bar item: how much is waiting, how urgent the top is, and whether there is room. */
export function statusOf(snap: Snapshot) {
  const { capacity } = snap
  const queue = askingRows(snap)
  const top = queue[0]
  const full = capacity && (capacity.verdict === 'full' || capacity.verdict === 'pressure')
  const ask = top?.agents.find(claimsAsk)?.summary?.glance
  const lines = [
    top ? `Next: ${top.repo}/${top.name}${top.priority ? ` (${top.priority} ${LEVEL_WORD[top.priority]})` : ''}` : 'Nothing is waiting on you',
    ask,
    capacity?.freeGB != null && `${capacity.freeGB} GB free (after a ${capacity.marginGB} GB margin)${capacity.pressure === 'warn' || capacity.pressure === 'critical' ? ` · memory pressure ${capacity.pressure}` : ''}`
  ]
  return {
    id: 'queue',
    text: `${queue.length ? `${queue.length} waiting` : 'clear'}${full ? ' · memory full' : ''}`,
    tone: (top?.priority === 'P0' ? 'danger' : top?.priority === 'P1' || full ? 'warning' : 'neutral') as 'danger' | 'warning' | 'neutral',
    tooltip: lines.filter(Boolean).join('\n')
  }
}

/**
 * An installed copy lives at <plugins>/<key>/<content hash> (`current` there is a file naming the
 * active one); a development folder has no key and no updates.
 */
export function installedKey(dir: string | null): string | null {
  return dir ? (/\/plugins\/([^/]+)\/(?:current|[0-9a-f]{64})$/.exec(dir)?.[1] ?? null) : null
}

const UPDATE_DIR = join(DATA_DIR, 'update')
const UPDATE_CHECK_MS = 15 * 60_000

/**
 * The update item and the panel's update button: hidden until a newer release exists. The status
 * bar item asks for a second click; the panel asks with its own confirm and calls sidebar.update.
 * Both start `orca plugin update` outside this worker through one path (updater in update.ts).
 * When the new version starts, it finds the result left behind and says how it went.
 */
function updates(orca: OrcaWorkerApi, dir: string | null, changed: (state: UpdateState) => void, onCheck: () => void = () => {}): { check: () => Promise<UpdateCheck>; last: () => UpdateCheck | null } {
  const key = installedKey(dir)
  let current = ''
  try {
    current = JSON.parse(readFileSync(join(dir ?? '', 'orca-plugin.json'), 'utf8')).version ?? ''
  } catch {}
  const timers: ReturnType<typeof setTimeout>[] = []
  disposers.push(() => timers.forEach(clearTimeout))
  const update = updater({
    key,
    current,
    dir: UPDATE_DIR,
    show: (state) => {
      changed(state)
      void orca.host.call('statusBar.update', updateItem(state)).catch((e: Error) => orca.log(`statusBar.update failed: ${e.message}`))
    },
    start: (version, approve) => startUpdate(ORCA_BIN, key!, version, UPDATE_DIR, approve),
    later: (fn, ms) => void timers.push(setTimeout(fn, ms)),
    log: (m) => orca.log(m)
  })
  update.show({ kind: 'none' })

  orca.commands.register('flow.update', () => update.click())
  orca.panels.handle('sidebar.update', async () => update.now())
  // The only caller of --approve: the panel's explicit Approve and update click, with the fingerprint its dialog showed.
  orca.panels.handle('sidebar.approveUpdate', async (data) => update.approve(String((data as { fingerprint?: string } | undefined)?.fingerprint ?? '')))

  // One check for the timer and Settings' Check for Updates. Where Orca installed this copy from
  // (`orca plugin list`) decides whether it can update to a release at all (cannotUpdate).
  const run = orcaRunner(ORCA_BIN)
  let plugin: InstalledPlugin | undefined
  const installed = async (): Promise<InstalledPlugin> => {
    if (plugin !== undefined) return plugin
    const list = await run(['plugin', 'list']).catch(() => null)
    const found = (list?.plugins as { pluginKey?: string }[] | undefined)?.find((p) => p.pluginKey === key) as InstalledPlugin | undefined
    if (found) plugin = found
    return found ?? null
  }
  let last: UpdateCheck | null = null
  let checking: Promise<UpdateCheck> | null = null
  const check = (): Promise<UpdateCheck> => (checking ??= checkForUpdates({ key, current, releases: () => readReleases(), plugin: installed })
    .then((result) => {
      last = result
      // The status bar item and the panel's update button follow the same answer.
      update.found(result.kind === 'available' ? result.version : null)
      if (result.kind === 'failed') orca.log(`update check failed: ${result.reason}`)
      return result
    })
    .finally(() => { checking = null }))
  orca.panels.handle('sidebar.checkUpdates', () => check())
  const api = { check, last: () => last }
  if (!key || !current) {
    orca.log(`update checks off: ${key ? 'no version in the manifest' : `not an installed copy (${dir})`}`)
    void check()
    return api
  }
  update.settle()

  const periodic = () => {
    onCheck()
    // Offline or no git: logged once per check, never a nag.
    void check().finally(() => void timers.push(setTimeout(periodic, UPDATE_CHECK_MS)))
  }
  timers.push(setTimeout(periodic, 10_000))
  return api
}

/** Things that keep the process alive; deactivate ends them so Orca (and tests) can stop it. */
const disposers: (() => void)[] = []

export default function activate(orca: OrcaWorkerApi): void {
  const dir = pluginDir(import.meta.url)
  const installed = installedKey(dir) !== null
  // Later checks only repair a missing or dangling link (say its worktree was removed).
  // The message-format Stop hook goes in with the first link, under the same rule; a hook the user
  // removed comes back only at the next start.
  const linkSkill = (repairOnly: boolean) => {
    if (!dir) return
    for (const line of ensureOwnLinks(linksFor(dir), installed, { repairOnly })) orca.log(line)
    if (!repairOnly) for (const line of ensureOwnStopHook(stopHookFor(), installed)) orca.log(line)
    // Codex: our reload hooks in ~/.codex/hooks.json, which Orca merges into every Orca-managed Codex
    // account when it starts Codex (it rebuilds those homes' hooks.json); never trust state or auth.
    if (!repairOnly) for (const line of ensureOwnCodexHooks(installed)) orca.log(line)
    // Antigravity: our "orca-flow-reload" definition next to Orca's "orca-status" in ~/.gemini/config/hooks.json.
    if (!repairOnly) for (const line of ensureOwnAntigravityHooks(installed)) orca.log(line)
  }
  if (!dir) orca.log(`plugin folder not found from ${import.meta.url}; skill and coordinator CLAUDE.md not set up`)
  else {
    linkSkill(false)
    if (installed) {
      for (const line of ensureSeeds(seedsFor(dir))) orca.log(line)
      for (const c of readCoordinators()) for (const line of bootstrapCoordinator(c.dir)) orca.log(line)
    }
  }

  let latest: Snapshot | null = null
  // The panel's update button reads the update state from every snapshot it gets.
  let updateState: UpdateState = { kind: 'none' }
  // The panes in front in every workspace; only the focused workspace's agents among them wear the current border.
  let focus: string[] | null = null
  let handoverProviders: Snapshot['handoverProviders'] = null
  /** Agent ids `orca agent installed` listed at the last refresh; the Settings dialog shows a never-used writer's CLI by it. */
  let installedAgents: string[] | null = null
  let firstProviders: Snapshot['coordinatorProviders'] = null
  const shared = (snap: Snapshot): Snapshot => ({ ...snap, update: updateState, summaryFailure: writer.lastFailure(), focusedPanes: focus, handoverProviders, coordinatorProviders: firstProviders })
  const run = refreshSeam.run ?? orcaRunner(ORCA_BIN)
  // `orca agent installed` changes only when the person installs or removes an agent CLI: read once, then at most every
  // few minutes, and again after a Settings save and before a coordinator's first launch (freshSession).
  const installedProviders = cachedRead(() => readInstalledProviders(run), refreshSeam.providersMs)
  // The selected Codex account's home, looked up every 5 minutes (the installed copy then puts back
  // our hooks in ~/.codex/hooks.json if they went missing); readiness is read from files on every snapshot.
  let codexHome: string | null = null
  let codexHomeAt = 0
  const codexReady = (): Snapshot['codexReload'] => {
    if (Date.now() - codexHomeAt > 5 * 60_000) {
      codexHomeAt = Date.now()
      void run(['account', 'list', '--agent', 'codex'], { timeoutMs: 10_000 }).then((result) => {
        codexHome = codexHomeFromAccounts({ ok: true, result })
        if (installed) for (const line of [...ensureOwnCodexHooks(true), ...ensureOwnAntigravityHooks(true)]) if (!line.startsWith('left ')) orca.log(line)
      }).catch(() => { codexHome = null })
    }
    if (!codexHome) return undefined
    const r = codexReloadReadiness(codexHome)
    return { ready: r.state === 'ready', reason: r.reason, ...(r.state === 'needs-approval' || r.state === 'not-merged' || r.state === 'disabled' ? { approval: true } : {}) }
  }
  /** Antigravity: read from ~/.gemini/config/hooks.json on every snapshot (a few hundred bytes). */
  const antigravityReady = (): Snapshot['antigravityReload'] => {
    const r = antigravityReloadReadiness()
    return { ready: r.state === 'ready', reason: r.reason, ...(r.state === 'disabled' ? { approval: true } : {}) }
  }
  /** Why an action on a paired host's row or agent is refused (see remoteRefusal), from the latest snapshot. */
  const refusedRemote = (...ids: unknown[]) => remoteRefusal(ids, latest?.rows ?? [], latest?.hosts ?? [])
  // Paired hosts: polled on their own timer (src/hosts.ts); a change redraws, a redraw never probes.
  // A paired host's finished turns are summarized from the rows its 60 s probe already read (no remote
  // read of its own), once per (pane, final message), through the same queue and writer as local turns.
  let turns: ReturnType<typeof turnTracker> | null = null
  const onRemoteRows = (host: { id: string; name: string; pairedDeviceId?: string | null }, worktrees: PsWorktree[], at: number) => {
    turns ??= turnTracker({ file: join(DATA_DIR, 'remote-turns.json'), log: (line) => orca.log(line) })
    const shown = shownRemoteTurnPanes(host, worktrees, lineage, remoteVerified, hostSessionsOf().current())
    for (const t of turns.take(host.id, worktrees, at, (pane) => shown.has(pane))) void summarizer.enqueue(remoteSummaryJob(t))
  }
  // Settings → Features → Paired hosts (off by default). Off: no poller exists, so no probe runs and hosts.json is not
  // read or shown (the file stays). Read from the settings file on each refresh, so a save starts or stops polling
  // without a restart.
  let hostsStart: ReturnType<typeof setTimeout> | undefined
  let hostsFirst = true
  let mine: HostPoller | null = null
  const stopHosts = () => { clearTimeout(hostsStart); mine?.stop(); if (hostPoller === mine) hostPoller = null; mine = null }
  let hostsDisposed = false
  const syncHosts = (on: boolean) => {
    if (hostsDisposed || on === !!mine) return
    if (!on) return stopHosts()
    const poller = mine = hostPoller = createHostPoller({ run: hostPolling.run ?? run, file: join(DATA_DIR, 'hosts.json'), onChange: () => refreshSoon(), onRows: onRemoteRows, log: (line) => orca.log(line) })
    hostsStart = setTimeout(() => poller.start(), hostsFirst ? hostPolling.startAfterMs : 0)
    hostsFirst = false
    ;(hostsStart as unknown as { unref?: () => void }).unref?.()
  }
  disposers.push(() => { hostsDisposed = true; stopHosts() }) // a refresh still in flight must not start polling again
  const hostsOn = (features: { hosts: boolean }) => hostPolling.on ? hostPolling.on() : features.hosts
  syncHosts(hostsOn(readSettings(DATA_DIR).settings.features))
  // Settings → Features → Automations (off by default). Off: no poller exists, so nothing new is read and
  // automations.json is not read or shown (the bots read's own `automations list` is not part of this). On: this
  // Mac's automations, and with Paired hosts on also the reachable paired hosts' (the host poller's targets).
  let automationsStart: ReturnType<typeof setTimeout> | undefined
  let automationsFirst = true
  let automations: AutomationsPoller | null = null
  let automationsDisposed = false
  let pairedOn = false
  const stopAutomations = () => { clearTimeout(automationsStart); automations?.stop(); automations = null }
  const syncAutomations = (on: boolean) => {
    if (automationsDisposed || on === !!automations) return
    if (!on) return stopAutomations()
    const poller = automations = createAutomationsPoller({
      run: automationPolling.run ?? run, file: automationPolling.file ?? join(DATA_DIR, 'automations.json'), onChange: () => refreshSoon(), log: (line) => orca.log(line),
      targets: () => (pairedOn ? hostPoller?.targets() ?? [] : null),
      localList: () => (automationPolling.reuseBotsList && botAutomationsAt ? { automations: botData.automations, at: botAutomationsAt } : null)
    })
    automationsStart = setTimeout(() => poller.start(), automationsFirst ? automationPolling.startAfterMs : 0)
    automationsFirst = false
    ;(automationsStart as unknown as { unref?: () => void }).unref?.()
  }
  disposers.push(() => { automationsDisposed = true; stopAutomations() })
  const automationsOn = (features: { automations: boolean }) => automationPolling.on ? automationPolling.on() : features.automations
  pairedOn = hostsOn(readSettings(DATA_DIR).settings.features)
  syncAutomations(automationsOn(readSettings(DATA_DIR).settings.features))
  let localVersion: string | null | undefined
  // Orca's status events since the read a refresh draws: applied over it (withStatus), so a read that began before an
  // event never draws the old state again. Dropped once a read that began after them lands.
  let statusSeq = 0
  const statusSince = new Map<string, { seq: number; change: StatusChange }>()
  // Full snapshots also catch missing/stale summaries, with bounded retries below.
  const refreshOnce = async (): Promise<Snapshot> => {
    // When the coordinator lineage finishes loading, draw again with it.
    const features = readSettings(DATA_DIR).settings.features
    features.hosts = hostsOn(features)
    features.automations = automationsOn(features)
    pairedOn = features.hosts
    const readFrom = statusSeq
    const [read, front, installed] = await Promise.all([snapshot(orca, refreshSeam.ps ?? runPs, () => void refresh(), features.bots, () => (features.hosts ? hostPoller?.view() ?? null : null)), readFocus(run), installedProviders.get()])
    let snap = read
    if (snap.source === 'cli') for (const [pane, s] of statusSince) {
      if (s.seq <= readFrom) statusSince.delete(pane)
      else snap = withStatus(snap, s.change)
    }
    syncHosts(features.hosts)
    syncAutomations(features.automations)
    snap.features = { goals: features.goals, linear: features.linear, tokenSpeed: features.tokenSpeed, hosts: features.hosts, automations: features.automations }
    // The automations as last read (never read here); owners from the coordinators' repos and folders.
    if (features.automations && automations) snap.automations = automations.view(readCoordinators().map(({ key, name, repos, dir }) => ({ key, name, repos, dir })))
    snap.skillReload = readSkillReload()
    snap.codexReload = codexReady()
    snap.antigravityReload = antigravityReady()
    handoverProviders = installed ? installed.filter((a) => a.id === 'claude' || a.id === 'codex').map((a) => a.id as 'claude' | 'codex') : null
    installedAgents = installed ? installed.map((a) => a.id) : null
    firstProviders = coordinatorProviders(installed)
    if (snap.hosts?.[0]?.kind === 'local') {
      // This machine's Orca version for the Hosts card: read once (local `orca status`), only while a host is paired.
      if (localVersion === undefined) { localVersion = null; void run(['status'], { timeoutMs: 10_000 }).then((r) => { localVersion = typeof r?.runtime?.appVersion === 'string' ? r.runtime.appVersion : null }).catch(() => { localVersion = undefined }) }
      snap.hosts[0] = { ...snap.hosts[0], agents: installedAgents, version: localVersion ?? null }
    }
    latest = snap
    focus = front
    if (latest.source === 'cli') refreshOldSummaries(latest)
    orca.panels.post('sidebar.changed', shared(latest))
    postGoals() // refresh the live agents on each goal
    void orca.host.call('statusBar.update', statusOf(latest)).catch((e: Error) => orca.log(`statusBar.update failed: ${e.message}`))
    // Members bound without a resume id (a migrated one, a picked one) get it from their exact terminal.
    if (latest.source === 'cli') void captureResumeIds()
    return shared(latest)
  }
  // One refresh at a time: one asked for while one runs is the single one after it. Agent events arrive in bursts:
  // refreshSoon waits for a pause (300 ms), but never more than a second, so a steady stream still refreshes.
  const schedule = refreshScheduler(refreshOnce, { waitMs: refreshSeam.waitMs, maxWaitMs: refreshSeam.maxWaitMs, onError: (e) => orca.log(`refresh failed: ${(e as Error).message}`) })
  disposers.push(() => schedule.dispose())
  const refresh = () => schedule.now()
  const refreshSoon = () => schedule.soon()
  // Goals: one file each under DATA_DIR/goals. An agent's `orca-flow goal` and the panel's edits change them; the
  // panel gets the list (with the live agents on each goal) on open, after its own edit, and whenever a file changes.
  // Goals match rows by path and pane: this machine's only (a paired host may have the same path).
  const goalRows = () => (latest ? localRows(latest.rows) : allRows)
  // Settings → Features → Goals, read from the file each time so a save applies at once. Off: no goal is read or posted, and the panel's edits are refused. The files are never touched by the switch.
  const goalsOn = () => readSettings(DATA_DIR).settings.features.goals
  const postGoals = () => {
    if (!goalsOn()) return
    try { orca.panels.post('sidebar.goalsChanged', readGoals(goalRows(), DATA_DIR)) } catch (e) { orca.log(`reading goals failed: ${(e as Error).message}`) }
  }
  let goalsTimer: ReturnType<typeof setTimeout> | null = null
  disposers.push(() => goalsTimer && clearTimeout(goalsTimer))
  const goalsSoon = () => {
    if (goalsTimer) clearTimeout(goalsTimer)
    goalsTimer = setTimeout(() => { goalsTimer = null; postGoals(); orca.panels.post('goals.changed', null) }, 120)
  }
  orca.panels.handle('sidebar.goals', () => (goalsOn() ? readGoals(goalRows(), DATA_DIR) : []))
  orca.panels.handle('sidebar.goalAction', (input) => {
    if (!goalsOn()) return { ok: false, error: 'Goals is off in Settings → Features', goals: [] }
    const result = applyGoalAction(input, goalRows(), DATA_DIR)
    if (result.ok) { postGoals(); orca.panels.post('goals.changed', null) }
    return result
  })
  // Assign to coordinator: the goal's exact Next step goes to the chosen coordinator's current live session, the way
  // a Linear send does (deliverCurrent re-checks the exact terminal and conversation before it types). The store
  // (goals.mjs beginAssign / finishAssign) refuses a second send of the same step and drops a late answer for a
  // step that changed meanwhile.
  const liveSession = (key: string) => {
    const c = readCoordinators().find((x) => x.key === key)
    if (!c) throw new Error(`No coordinator ${key}`)
    const { agent, recipient } = currentRecipient(c, allRows)
    return { c, session: { workspaceId: recipient.workspaceId, terminal: recipient.terminal, paneKey: agent.paneKey, orcaSession: recipient.orcaSession, agentType: recipient.agentType, member: recipient.member } }
  }
  const sessionOf = (r: import('./protocol.ts').DeliveryRecipient) => ({ workspaceId: r.workspaceId, terminal: r.terminal, orcaSession: r.orcaSession, agentType: r.agentType, member: r.member })
  orca.panels.handle('sidebar.goalAssign', async (input) => {
    if (!goalsOn()) return { ok: false, error: 'Goals is off in Settings → Features', goals: [] }
    try { await refresh() } catch (e) { orca.log(`goal assign: refresh failed: ${(e as Error).message}`) }
    return assignNext(input, {
      rows: goalRows,
      data: DATA_DIR,
      target: (key) => { const { c, session } = liveSession(key); return { name: c.name, session } },
      stillOn: (a) => { try { liveSession(a.coordinator); return true } catch { return false } },
      deliver: async (key, message) => {
        const current = readCoordinators().find((x) => x.key === key)
        if (!current) throw new Error('Coordinator no longer exists.')
        const before = current.sessions?.members.find((m) => m.id === current.sessions?.current)
        try {
          const recipient = await deliverCurrent(current, allRows, message, run, () => {
            const now = readCoordinators().find((x) => x.key === key)?.sessions
            const after = now?.members.find((m) => m.id === now.current)
            return Boolean(before && after && before.id === after.id && before.orcaSession === after.orcaSession && before.paneKey === after.paneKey)
          })
          return { session: sessionOf(recipient) }
        } catch (e) {
          if (e instanceof DeliveryUncertainError) return { session: sessionOf(e.recipient), uncertain: true }
          throw e
        }
      },
      changed: postGoals
    })
  })
  // The Completed goals tab (src/editor/goals-main.ts): the completed goals, and its Reopen and Undo. A change reaches the sidebar
  // (the goal appears, or leaves, in the active list) and the tab itself.
  orca.panels.handle('goals.completed', () => (goalsOn() ? { on: true, goals: readCompleted(goalRows(), DATA_DIR) } : { on: false, goals: [] }))
  const tabAction = (action: Parameters<typeof applyGoalAction>[0]) => {
    if (!goalsOn()) return { ok: false, error: 'Goals is off in Settings → Features' }
    const { ok, error } = applyGoalAction(action, goalRows(), DATA_DIR)
    if (ok) {
      postGoals()
      if (action.action === 'reopen') orca.panels.post('sidebar.goalFlash', { id: action.id })
      orca.panels.post('goals.changed', null)
    }
    return { ok, ...(error ? { error } : {}) }
  }
  orca.panels.handle('goals.reopen', (input) => tabAction({ action: 'reopen', id: String(input?.id ?? '') }))
  orca.panels.handle('goals.restore', (input) => tabAction({ action: 'restore', id: String(input?.id ?? ''), ...(typeof input?.doneAt === 'number' ? { doneAt: input.doneAt } : {}), ...(typeof input?.proposedBy === 'string' ? { proposedBy: input.proposedBy } : {}) }))
  orca.panels.handle('goals.openCompleted', () => openStubTab(orca, 'Completed goals', ensureGoalsStub, GOALS_PATH))
  orca.panels.handle('sidebar.list', () => refresh())

  // "Reload skills": the targets are checked again against the latest snapshot, then written as one
  // request with the hash of the skill files agents read (through the Claude profile's link).
  orca.panels.handle('sidebar.reloadSkills', async ({ scope }) => {
    const snap = latest ?? await refresh()
    try {
      const r = requestReload(snap, scope, skillFolder(dir))
      void refresh()
      return { ok: r.asked > 0, ...r, ...(r.asked ? {} : { error: 'No running Claude Code session to reload' }) }
    } catch (e) {
      return { ok: false, error: (e as Error).message, asked: 0, unsupported: 0, skipped: { finished: 0, asleep: 0 } }
    }
  })

  // ⌘⇧N and the status bar item: open the next workspace waiting on the person.
  let lastJump: { id: string; at: number } | null = null
  orca.commands.register('sidebar.next', async () => {
    // A paired host's ask shows in Up next, but opens only from Orca's own sidebar: ⌘⇧N skips it.
    const target = nextTarget(askingRows(latest ?? (await refresh())).filter((r) => !r.host || r.openId), lastJump, Date.now())
    if (!target) return 'Nothing is waiting on you.'
    lastJump = { id: target.queueKey ?? target.id, at: Date.now() }
    const terminal = leadAgent(target)?.terminal
    // The current session's closed chat has no terminal: ⌘⇧N wakes the coordinator, as its tree row does.
    if (target.coordinator && target.coordinatorMember && target.liveTerminals === 0) {
      const woke = await openCoordinator(target.coordinator)
      return woke.ok ? `${target.repo}/${target.name}` : woke.error ?? 'The coordinator could not be woken.'
    }
    if (target.coordinator && !terminal) return 'The exact asking session is unavailable.'
    const opened = await openChat(terminal ? { workspaceId: target.id, terminal } : { workspaceId: target.id })
    if (!opened.opened) return opened.reason ?? 'The exact source session is unavailable or is now read-only history.'
    return `${target.repo}/${target.name}`
  })
  // The status bar item keeps this worker running, so it can fill the item in right away.
  void refresh()
  const upd = updates(orca, dir, (state) => {
    updateState = state
    if (latest) orca.panels.post('sidebar.changed', shared(latest))
  }, () => linkSkill(true))

  // No Orca event reports a tab switch inside a workspace, so the panel asks every few seconds while
  // it is visible; the border moves only when the front pane changed.
  let focusReading: Promise<{ changed: boolean }> | null = null
  const rereadFocus = () =>
    (focusReading ??= readFocus(run)
      .then((front) => {
        if (samePanes(front, focus)) return { changed: false }
        focus = front
        if (latest) orca.panels.post('sidebar.changed', shared(latest))
        return { changed: true }
      })
      .finally(() => (focusReading = null)))
  orca.panels.handle('sidebar.focus', () => rereadFocus())

  // The opened cockpit and its two actions. Each action redraws the panel afterwards.
  orca.panels.handle('sidebar.cockpit', async () => {
    // Its merged-worktree check runs git on each row's path: this machine's rows only.
    const stats = await loadCockpit(run, localRows((latest ?? (await refresh())).rows))
    // The top bar and the opened details read the same Orca report, so they show the same numbers.
    if (stats.ram) {
      memory = { ...memory, availableGB: stats.ram.totalGB - stats.ram.usedGB }
      memoryAt = Date.now()
      refreshSoon()
    }
    return stats
  })
  orca.panels.handle('sidebar.closeSessions', async ({ panes }) => {
    const refused = refusedRemote(...panes)
    if (refused) return { closed: 0, reason: refused }
    const result = await closeSessions(run, panes)
    refreshSoon()
    return result
  })
  // A paired host's agent: one terminal, decided from a fresh snapshot (closeSessions stays local-only).
  orca.panels.handle('sidebar.sleepRemote', async ({ pane }) => {
    const snap = await refresh()
    const result = await sleepRemote(hostPolling.run ?? run, snap.rows, snap.hosts ?? [], [pane])
    if (result.closed) {
      refreshSoon()
      // The rows come from the host's own Orca: ask for one prompt re-probe instead of waiting a minute.
      const host = remotePane(pane)?.hostId
      if (host) hostPoller?.probeSoon(host)
    }
    return result
  })
  // The sidebar menu's Put under… and Remove from…: a lead's umbrella link (src/umbrella.ts), written by pane.
  orca.panels.handle('sidebar.umbrella', ({ pane, umbrella }) => {
    const ctx = { rows: allRows, dispatchIdOf: lineage.dispatchIdOf, ledger: readLeads() }
    const result = umbrella ? linkPanes(UMBRELLAS_FILE, pane, umbrella, ctx) : unlinkPane(UMBRELLAS_FILE, pane, ctx)
    if (result.ok) refreshSoon()
    return result.ok ? { ok: true } : result
  })
  // ---------- restoring leads Orca abandoned in a restart ----------
  /**
   * One Restore click (a lead, or a coordinator's Restore all): checks that every lead asked for
   * still is lost and that they all fit in memory (nothing starts otherwise), then restores them one
   * at a time from their run's live coordinator (src/lost-leads.ts restoreLead). A restored lead is
   * remembered as its coordinator's at once, and the lineage and lost leads are read again.
   */
  const restoringLeads = new Set<string>()
  orca.panels.handle('sidebar.restoreLeads', ({ dispatchIds }) => exclusive(restoringLeads, 'restore', async (): Promise<{ ok: boolean; error?: string; outcomes: RestoreOutcome[] }> => {
    const snap = latest?.source === 'cli' ? latest : await refresh()
    // A second click, or Restore all over a lead restored a moment ago: never sent twice (restoredHere and the ledger say so before the next snapshot does).
    const kept = readLeads()
    const leads = (dispatchIds ?? []).map((id) => stillLost(id, snap.lostLeads ?? [], restoredHere, kept))
    const missing = (dispatchIds ?? []).filter((_, i) => !leads[i])
    const outcomes: RestoreOutcome[] = missing.map((id) => ({ dispatchId: id, ok: false, code: 'failed', error: 'It is no longer listed as lost: it may have been restored already. Nothing was sent.' }))
    // Shown from before Orca restarted, not yet listed by Orca again: nothing to restore from yet.
    for (const l of leads.filter((l): l is LostLeadRow => Boolean(l?.checking))) outcomes.push({ dispatchId: l.dispatchId, ok: false, code: 'failed', error: 'Orca is still loading its records of this lead after starting: try again in a moment. Nothing was sent.' })
    const found = leads.filter((l): l is LostLeadRow => Boolean(l) && !l!.checking)
    // A lead whose coordinator has no live session cannot be restored yet: its coordinator opens first.
    const asleep = found.filter((l) => !l.sender)
    for (const l of asleep) outcomes.push({ dispatchId: l.dispatchId, ok: false, code: 'asleep', coordinator: l.coordinator, error: `Open ${nameOfCoordinator(snap, l.coordinator)} first: Restore sends from the coordinator that runs this lead. Nothing was sent.` })
    // A lead whose task moved on is the user's to Reattach, never Restore's.
    for (const l of found.filter((l) => l.movedOn && l.sender)) outcomes.push({ dispatchId: l.dispatchId, ok: false, code: 'failed', error: `Not restored: ${l.movedOn!.detail}. Reattach it instead, or leave it to its coordinator. Nothing was sent.` })
    const ready = found.filter((l) => l.sender && !l.movedOn)
    const fits = restoreFits(snap.capacity, ready.length)
    if (!fits.ok) return { ok: false, error: fits.error, outcomes: [...outcomes, ...ready.map((l) => ({ dispatchId: l.dispatchId, ok: false, code: 'capacity' as const, error: fits.error }))] }
    for (const l of ready) {
      const outcome = await restoreLead(run, l, l.sender!, nameOfCoordinator(snap, l.coordinator))
      outcomes.push(outcome)
      if (!outcome.restored) continue
      restoredHere.add(l.dispatchId)
      try {
        writeLeads(markRestored(readLeads(), l, outcome.restored.dispatchId))
        const shown = await run(['terminal', 'show', '--terminal', outcome.restored.terminal]).catch(() => null)
        const pane = terminalPane(shown?.terminal)
        const kept = readLeads()[l.dispatchId]
        writeOwners(ownRestored(readOwners(), l.coordinator, [pane, kept?.orcaSession]))
      } catch (e) { orca.log(`recording restored lead ${l.dispatchId} failed: ${(e as Error).message}`) }
    }
    // Draw the restored leads under their coordinators now; Orca's own records follow.
    lineageAt = 0
    lostAt = 0
    refreshSoon()
    const failed = outcomes.filter((o) => !o.ok)
    return { ok: failed.length === 0, ...(failed.length ? { error: failed.length === 1 ? failed[0].error : `${failed.length} of ${outcomes.length} leads did not come back` } : {}), outcomes }
  }, () => ({ ok: false, error: 'Another Restore is still running; wait for it to finish.', outcomes: [] })))
  /** Dismiss: takes lost leads out of the sidebar without restoring them (recorded in the ledger, so it lasts). */
  const dismissLeads = (leads: Pick<LostLead, 'dispatchId' | 'runId' | 'taskId' | 'coordinator' | 'title' | 'agentType' | 'path'>[]) => {
    if (!leads.length) return
    writeLeads(markDismissed(readLeads(), leads))
    for (const l of leads) restoredHere.add(l.dispatchId)
  }
  orca.panels.handle('sidebar.dismissLead', ({ dispatchId }) => {
    try {
      dismissLeads((latest?.lostLeads ?? []).filter((l) => l.dispatchId === dispatchId))
    } catch (e) { return { ok: false, error: `Could not save the dismissal: ${(e as Error).message}` } }
    refreshSoon()
    return { ok: true }
  })
  /**
   * Reattach (the user's click on a lead whose task moved on): mails its dead dispatch from its
   * coordinator as Relink does (follow_up into the terminal it runs in; reopened if it runs nowhere),
   * so it continues as a new task in that run. Its old task stays as it is. Then the ledger, and a
   * note to the coordinator that two agents now hold that work (sendReattachNote).
   */
  const reattaching = new Set<string>()
  orca.panels.handle('sidebar.reattachLead', ({ pane, dispatchId }) => exclusive(reattaching, pane ?? dispatchId ?? '', async (): Promise<{ ok: boolean; error?: string; warnings?: string[] }> => {
    const snap = latest?.source === 'cli' ? latest : await refresh()
    const u = pane ? lastUnlinked.get(pane) : undefined
    const l = !u && dispatchId ? snap.lostLeads?.find((x) => x.dispatchId === dispatchId) : undefined
    const moved = u?.movedOn ?? l?.movedOn ?? null
    const coordinator = u?.entry.coordinator ?? l?.coordinator ?? 'you'
    const coordinatorName = nameOfCoordinator(snap, coordinator)
    if (!u && !l) return { ok: false, error: 'It is no longer listed as unlinked or lost. Nothing was sent.' }
    if (l && !stillLost(l.dispatchId, [l], restoredHere, readLeads())) return { ok: false, error: 'It was brought back already. Nothing was sent.' }
    if ((l as LostLeadRow | undefined)?.checking) return { ok: false, error: 'Orca is still loading its records of this lead after starting: try again in a moment. Nothing was sent.' }
    const plan = reattachPlan({ movedOn: moved, sender: u?.sender ?? l?.sender ?? null, memory: u ? relinks.get(u.key) : null, coordinatorName })
    if (!plan.ok) return { ok: false, error: `Can't reattach: ${plan.why}. Nothing was sent.` }
    if (l && !restoreFits(snap.capacity, 1).ok) return { ok: false, error: (restoreFits(snap.capacity, 1) as { error: string }).error }
    const target = u
      ? { dispatchId: u.entry.dispatchId, runId: u.fact.runId ?? u.entry.runId, taskId: u.fact.taskId ?? u.entry.taskId, coordinator, agentType: u.entry.agentType, terminal: u.agent.terminal }
      : { dispatchId: l!.dispatchId, runId: l!.runId, taskId: l!.taskId, coordinator, agentType: l!.agentType, terminal: null }
    const o = await relinkLead(run, target, plan.sender, coordinatorName, { reattach: moved! })
    if (o.restored) {
      if (u) recordRelink(orca, u, o.restored)
      else {
        restoredHere.add(l!.dispatchId)
        try { writeLeads(markRestored(readLeads(), l!, o.restored.dispatchId)) } catch (e) { orca.log(`recording reattached lead ${l!.dispatchId} failed: ${(e as Error).message}`) }
      }
    }
    lineageAt = 0
    lostAt = 0
    refreshSoon()
    if (!o.ok || !o.restored) {
      if (u && o.code === 'unbound') relinks.set(u.key, { failures: (relinks.get(u.key)?.failures ?? 0) + 1, at: Date.now(), sender: plan.sender, code: 'consumer_fenced', error: o.error ?? '' })
      return { ok: false, error: o.error ?? 'Orca refused it.', ...(o.warnings?.length ? { warnings: o.warnings } : {}) }
    }
    const note = reattachNote({ title: u?.entry.title ?? l!.title, newTask: o.restored.taskId, oldTask: target.taskId, movedOn: moved! })
    const told = await sendReattachNote(run, note, { leadTerminal: o.restored.terminal, sender: plan.sender, runId: target.runId })
    const warnings = [...(o.warnings ?? []), ...(told ? [told] : [])]
    orca.log(`reattached lead ${target.dispatchId} as ${o.restored.dispatchId}${warnings.length ? ` (${warnings.join(' ')})` : ''}`)
    return { ok: true, ...(warnings.length ? { warnings } : {}) }
  }, () => ({ ok: false, error: 'This lead is already being reattached.' })))
  orca.panels.handle('sidebar.removeWorktree', async ({ workspaceId, force }) => {
    const refused = refusedRemote(workspaceId)
    if (refused) return { removed: false, reason: refused }
    const { rows } = await refresh()
    const row = rows.find((r) => r.id === workspaceId)
    // The leads that ran here, now: they are dismissed once it is gone, and told of it if it is not.
    const here = row ? leadsOfWorktree(lostPlaced, readLeads(), row).map((l) => l.dispatchId) : []
    if (row) removals.set(workspaceId, { id: workspaceId, path: row.path, shown: new Set((latest?.lostLeads ?? []).filter((l) => leadInWorktree(l, row)).map((l) => l.dispatchId)), row })
    let result: Awaited<ReturnType<typeof removeWorktree>>
    try { result = await removeWorktree(run, row, force === true) } finally { removals.delete(workspaceId) }
    // The worktree is gone, so its leads can no longer be restored: drop the ones already lost in it, and
    // the live ones the ledger knows there (removing closes their terminal, which Orca records as a failed
    // worker, so they would come back as "Asleep" rows with no worktree). Best effort; the removal stands.
    if (result.removed) try {
      if (row) dismissLeads(leadsOfWorktree(lostPlaced, readLeads(), row))
    } catch (e) { orca.log(`dismissing leads of ${workspaceId} failed: ${(e as Error).message}`) }
    // Kept: its sessions may be closed by now, so its leads are lost ones to find again soon, and the
    // panel shows the reason on their rows, which are the ones left to see.
    else lostAt = 0
    refreshSoon()
    return result.removed || !here.length ? result : { ...result, leads: here }
  })

  // ---------- coordinators: create and open ----------
  /** The coordinator's workspace id, adding its folder to Orca first if it is not there yet. */
  async function workspaceFor(dir: string): Promise<string | null> {
    const find = async () => (await orca.host.call('workspace.list')).workspaces.find((w) => isLocalWorkspace(w) && w.path === dir)?.id ?? null
    let id = await find()
    if (!id) {
      await run(['repo', 'add', '--path', dir, '--kind', 'folder'])
      for (let i = 0; i < 10 && !id; i++) {
        id = await find()
        if (!id) await new Promise((r) => setTimeout(r, 500))
      }
    }
    return id
  }

  // Launched conversations whose binding is not verified yet, per coordinator: adopted, never relaunched.
  const launches = new Map<string, Launch>()
  // A terminal still attaching makes Orca refuse the list for a moment: retried briefly (listTerminals).
  const terminalsNow = (): Promise<TerminalRecord[]> => listTerminals(run)

  // What this machine can run, for Settings → Models and coordinator models. Settings never waits
  // for it: the dialog gets what is cached, and a fresh lookup is pushed as sidebar.settingsChanged.
  const models = availabilityCache(() => discovery.run(run), (fresh) => {
    catalog = fresh
    void settingsState().then((s) => orca.panels.post('sidebar.settingsChanged', s)).catch((e: Error) => orca.log(`settings refresh failed: ${e.message}`))
  })
  const availability = (maxAgeMs = AVAIL_MAX_MS) => models.get(maxAgeMs)

  /**
   * Fresh means a new explicitly associated member; it never closes an older member. agent.launch
   * starts it in the background, with no tab: it is shown, then bound by that exact terminal's pane
   * once Orca lists its agent. Until then it stays pending and a later start adopts it.
   */
  async function freshSession(c: CoordinatorInfo, agent?: string): Promise<{ ok: boolean; error?: string; bound?: boolean }> {
    settlePending(launches, c.key, await terminalsNow(), readCoordinators().find((x) => x.key === c.key)?.sessions)
    // Shared guard for normal clicks, explicit fresh/restart and any shortcut. An unbound launch
    // is always adopted, even if that harness has since been disabled in Settings.
    const view = latest?.coordinators.find((x) => x.key === c.key)
    if (!c.sessions?.members.length && !launches.has(c.key) && !(view && sessionChoices(view, allRows).length)) {
      // Checked against what Orca has enabled now, not the cached list the picker drew from.
      installedProviders.invalidate()
      const verified = await refresh()
      const choice = firstProvider(verified.coordinatorProviders ?? null, agent)
      if (choice.kind !== 'start') return { ok: false, error: choice.error }
      const latestView = verified.coordinators.find((x) => x.key === c.key)
      const disk = readCoordinators().find((x) => x.key === c.key)
      if (!disk || disk.sessions?.members.length || (latestView && sessionChoices(latestView, allRows).length)) return { ok: false, error: 'The coordinator changed while choosing a provider. Open it again to select its conversation.' }
      agent = choice.agent
    }
    agent ??= 'claude'
    const skill = join(dir!, 'skills/orca-flow')
    bootstrapCoordinator(c.dir)
    const workspaceId = await workspaceFor(c.dir)
    if (!workspaceId) return { ok: false, error: 'Orca did not add the folder' }
    const { launch } = await launchOnce(launches, c.key, workspaceId, agent, async () => {
      if (agent === 'antigravity') {
        return launchAntigravityCoordinator(workspaceId, c.dir, dir, run, (input) => orca.host.call('agent.launch', input))
      }
      // Settings → Models' coordinator model, for this new conversation only; none set: as before.
      const routing = readSettings(DATA_DIR).settings.routing
      const plan = coordinatorLaunchPlan(routing, agent!, routing.coordinator?.model ? await availability() : null)
      return startCoordinator(plan, { workspaceId, agent: agent!, dir: c.dir, prompt: coordinatorPrompt(skill) }, {
        host: (input) => orca.host.call('agent.launch', input), run, terminals: terminalsNow, log: (line) => orca.log(line),
        record: (entry) => { mkdirSync(DATA_DIR, { recursive: true }); appendFileSync(join(DATA_DIR, 'routes.jsonl'), `${JSON.stringify(entry)}\n`) }
      })
    })
    await orca.host.call('terminal.focus', { terminalId: launch.terminalId }).catch(async (e: Error) => {
      // A CLI launch's terminal Orca did not list yet is known by its handle: switch to it by that.
      if (launch.terminalId.startsWith('term_')) { if (await run(['terminal', 'switch', '--terminal', launch.terminalId]).then(() => true, () => false)) return }
      orca.log(`showing the launched terminal failed: ${e.message}`)
    })
    // Agents take seconds to start and report a conversation id; wait for it, not for the newest pane.
    // A list refused while the terminal attaches is retried; if it still fails, the launch stays
    // pending and the next click adopts it.
    const found = await awaitLaunched(launch, { terminals: terminalsNow, row: async () => { await refresh(); return allRows.find((r) => r.id === workspaceId) } })
    if (found) {
      const { row, agent: a } = found
      const resumeSessionId = await resumeIdOf(workspaceId, [launch.terminalId, a.terminal ?? undefined], a.agentType)
      if (launch.agent === 'antigravity') {
        const history = await orca.host.call('agent.listSessions', { workspaceId, limit: 200 }).catch(() => null)
        if (!a.live || resumeSessionId === a.orcaSession || !antigravityTurnRecorded(history?.sessions ?? [], workspaceId, resumeSessionId)) {
          return { ok: false, bound: false, error: 'Antigravity opened. Check its terminal for sign-in or workspace trust. After its first response, select the conversation in Sessions.' }
        }
        await verifyConversation(memberFrom(row, a), run)
      }
      updateCoordinatorSessions(c.dir, (disk) => {
        if (launch.agent === 'antigravity' && (disk?.current ?? null) !== (c.sessions?.current ?? null)) throw new Error('The main conversation changed during Antigravity startup. Select the new conversation in Sessions.')
        return bindLaunched(disk ?? { version: 1, current: null, members: [] }, row, a, resumeSessionId)
      })
      launches.delete(c.key)
      refreshSoon()
      return { ok: true }
    }
    return { ok: true, bound: false, error: 'The new conversation is running and shown; it becomes the main conversation once Orca lists it. Clicking the coordinator again adopts it; nothing is launched again.' }
  }

  // Lookups per member and terminal: done once found, given up after a few misses (an agent still
  // starting has no id yet; a provider without resume ids never will), unless it was just bound.
  const resumeChecked = new Map<string, number>()
  let capturing: Promise<void> | null = null

  /**
   * Records the provider resume id of each live member that lacks one, read from agents.list for the
   * exact terminal it is bound to, so a coordinator that sleeps resumes that same conversation.
   * `just`: a member just bound or resumed, whose id is read again and may replace the old one.
   */
  function captureResumeIds(just?: { key: string; member: string }): Promise<void> {
    const job = (capturing ?? Promise.resolve()).then(async () => {
      let terminals: TerminalRecord[] | null = null
      const listed = new Map<string, ListedAgent[]>()
      for (const c of readCoordinators()) {
        if (just && c.key !== just.key) continue
        for (const m of c.sessions?.members ?? []) {
          const forced = just?.member === m.id
          if (m.resumeSessionId && !forced) continue
          const a = memberAgent(m, allRows)
          if (!a?.terminal || a.live !== true) continue
          const tag = JSON.stringify([m.id, a.terminal])
          if ((resumeChecked.get(tag) ?? 0) >= 5 && !forced) continue
          terminals ??= await terminalsNow()
          if (!listed.has(m.workspaceId)) listed.set(m.workspaceId, (await orca.host.call('agents.list', { workspaceId: m.workspaceId }).catch(() => null))?.agents ?? [])
          const id = resumeIdFor(m, a.terminal, terminals, listed.get(m.workspaceId)!)
          resumeChecked.set(tag, id ? Infinity : (resumeChecked.get(tag) ?? 0) + 1)
          if (id) updateCoordinatorSessions(c.dir, (disk) => withResumeId(disk, m.id, a.terminal!, id, forced))
        }
      }
    }).catch((e: Error) => orca.log(`recording a resume id failed: ${e.message}`))
    capturing = job
    return job
  }

  async function resumeIdOf(workspaceId: string, terminalId: string | (string | undefined)[], agentType: string | null): Promise<string | undefined> {
    const ids = new Set([terminalId].flat().filter(Boolean))
    const listed = await orca.host.call('agents.list', { workspaceId }).catch(() => null)
    const matches = listed?.agents.filter((a) => a.terminalId && ids.has(a.terminalId) && a.agent === agentType && a.sessionId)
    return matches?.length === 1 ? matches[0].sessionId ?? undefined : undefined
  }

  async function captureResumeId(member: import('./protocol.ts').CoordinatorMember, terminalId: string): Promise<void> {
    const id = await resumeIdOf(member.workspaceId, terminalId, member.agentType)
    if (id) member.resumeSessionId = id
  }

  orca.panels.handle('sidebar.createCoordinator', async ({ name, look }) => {
    const invalid = validateName(name.trim(), readCoordinators().map((c) => c.name))
    if (invalid) return { ok: false, error: invalid }
    scaffoldCoordinator(COORDINATOR_HOME, { name: name.trim(), look })
    refreshSoon()
    return { ok: true }
  })

  /**
   * Whether a program other than the shell still runs in a terminal: Orca's memory report names the
   * process of each terminal (by its pty id), and the agent a resume starts is that shell's child.
   * Null when Orca or ps could not say.
   */
  async function programRunsIn(t: TerminalRecord): Promise<boolean | null> {
    try {
      const mem = await run(['diagnostics', 'memory'])
      const session = (mem?.worktrees ?? []).flatMap((w: any) => w.sessions ?? []).find((x: any) => x.sessionId === t.ptyId)
      if (typeof session?.pid !== 'number') return null
      const out = await new Promise<string>((resolve, reject) => execFile('ps', ['-A', '-o', 'pid=,ppid=,comm='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (e, stdout) => e ? reject(e) : resolve(String(stdout))))
      return programRuns(session.pid, parseProcs(out))
    } catch { return null }
  }

  /** A terminal's rendered screen: its lines, and whether Orca reports it exited. */
  async function screenOf(handle: string): Promise<{ lines: string[]; exited: boolean }> {
    const read = await run(['terminal', 'read', '--terminal', handle, '--screen']).catch(() => null)
    const tail = read?.terminal?.tail
    return { lines: Array.isArray(tail) ? tail.filter((l: unknown): l is string => typeof l === 'string') : [], exited: read?.terminal?.status === 'exited' }
  }

  /** Every config dir Orca runs `agent` with on this computer, where its saved conversations live. */
  function providerHomes(agent: string): string[] {
    const data = join(homedir(), 'Library', 'Application Support', 'orca')
    const sub = (dir: string) => { try { return readdirSync(dir).map((x) => join(dir, x, 'home')) } catch { return [] } }
    if (agent === 'claude') {
      let observed: string[] = []
      try { observed = JSON.parse(readFileSync(join(data, 'claude-observed-config-dirs.json'), 'utf8')).filter((x: unknown) => typeof x === 'string') } catch {}
      return [process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude'), ...observed, ...sub(join(data, 'claude-profiles'))].filter((x): x is string => !!x)
    }
    if (agent === 'codex') return [process.env.CODEX_HOME, join(homedir(), '.codex'), ...sub(join(data, 'codex-accounts'))].filter((x): x is string => !!x)
    return []
  }
  const listDir = (dir: string) => { try { return readdirSync(dir) } catch { return null } }
  const tokenSpeedOn = () => readSettings(DATA_DIR).settings.features.tokenSpeed
  startTokenSpeed(orca, () => logRoots(providerHomes('claude'), providerHomes('codex')), tokenSpeedOn, linkSnapshots(orca))
  startAnalytics(orca)

  /** Resumes by provider id and finds the exact terminal the resume returned, or that the provider exited. */
  const resumeIo: ResumeIo = {
    resume: async (input) => {
      if (input.agent === 'antigravity') {
        const workspace = (await orca.host.call('workspace.list')).workspaces.find((w) => w.id === input.workspaceId)
        if (!workspace?.path) throw new Error('The Antigravity workspace is unavailable.')
        await requireAntigravity(workspace.path, run)
      }
      type ResumeAgent = Parameters<typeof orca.host.call<'agent.resume'>>[1]['agent']
      return orca.host.call('agent.resume', { ...input, agent: input.agent as ResumeAgent })
    },
    // Exact where it is cheap: the provider's own transcript store. Orca's session history listing it
    // with messages overrules a store this worker does not know about.
    saved: async (agent, sessionId, workspaceId) => {
      const verdict = conversationSaved(agent, sessionId, providerHomes(agent), listDir)
      if (verdict !== false) return verdict
      const history = await orca.host.call('agent.listSessions', { workspaceId, limit: 200 }).catch(() => null)
      return history?.sessions.some((x) => x.sessionId === sessionId && x.messageCount > 0) ? true : false
    },
    // agent.resume also starts in the background: show it, then wait for that exact terminal's pane,
    // telling a program still starting from one that already exited (nothing but its shell runs).
    binding: async (terminalId, sessionId) => {
      await orca.host.call('terminal.focus', { terminalId }).catch(() => null)
      const deadline = Date.now() + 15_000
      let seen = false
      let ran = false
      let idle = 0
      for (;;) {
        const t = launchedTerminal(await terminalsNow(), terminalId)
        const pane = terminalPane(t)
        await refresh()
        const row = pane ? allRows.find((r) => r.agents.some((a) => a.paneKey === pane)) : undefined
        const a = row?.agents.find((a) => a.paneKey === pane)
        if (t && row && a?.orcaSession) {
          // Read the provider id again from this exact terminal: a resume may fork a new one.
          const id = await resumeIdOf(row.id, [terminalId, t.handle, t.ptyId], a.agentType)
          return { status: 'bound', workspaceId: row.id, agent: { ...a, terminal: t.handle }, ...(id ? { resumeSessionId: id } : {}) }
        }
        const late = Date.now() > deadline
        if (!t) {
          if (seen || late) return { status: 'exited', detail: null }
        } else {
          seen = true
          const runs = await programRunsIn(t)
          if (runs) ran = true
          idle = runs === false ? idle + 1 : 0
          // Two looks a second apart with only the shell left: the program ended (or, once the
          // command is on screen, never stayed). Before the command is typed it is still starting.
          if (idle >= 2) {
            const screen = await screenOf(t.handle)
            const typed = screen.lines.some((l) => l.includes(sessionId))
            if (ran || typed || late || screen.exited) return { status: 'exited', detail: providerMessage(screen.lines, sessionId), terminal: t.handle }
          }
          if (late) return { status: 'running', terminal: t.handle }
        }
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
  }

  // Coordinators with a start, resume or session change in flight: open, fresh and resume share it.
  const changing = new Set<string>()
  const busy = (): WakeOutcome => ({ ok: false, kind: 'busy', error: 'A session change is already in progress.' })

  orca.panels.handle('sidebar.handover', ({ key, provider, retry }) => exclusive(changing, key, async (): Promise<{ ok: boolean; error?: string }> => {
    const started = Date.now()
    try {
      if (!['claude', 'codex'].includes(provider) || !dir) throw new Error('Unsupported handover provider or missing coordinator skill.')
      await refresh()
      const c = readCoordinators().find((c) => c.key === key)
      if (!c?.sessions?.current) throw new Error('Select a main conversation before handover.')
      const previous = readHandover(c.dir)
      let attempt = previous
      if (previous?.phase === 'complete') {
        // A repeated UI request after completion is idempotent. A deliberate next handover
        // must target a different provider (same-provider fresh starts have their own action).
        if (previous.provider === provider && c.sessions.current === previous.target?.id) return { ok: true }
        attempt = null
      }
      if (attempt && (!retry || attempt.provider !== provider)) throw new Error(`A handover to ${attempt.provider === 'codex' ? 'Codex' : 'Claude'} is already recorded. Use Retry for that attempt.`)
      if (!attempt) {
        const source = c.sessions.members.find((m) => m.id === c.sessions!.current)!
        if (source.agentType === provider) throw new Error('Choose the other provider for handover, or Start new conversation for a fresh start.')
        const available = await readHandoverProviders(run)
        if (!available?.includes(provider)) throw new Error(`${provider === 'codex' ? 'Codex' : 'Claude'} is not currently available for handover. Check the agent installation and Orca Settings → Agents.`)
        const workspaceId = await workspaceFor(c.dir)
        if (!workspaceId) throw new Error('The coordinator workspace is unavailable.')
        // At most one live run moves (by the target's own run-use); settled runs stay. Refuses otherwise.
        const plan = transferPlan(await readOwnership(run, c.sessions))
        const history = await readHandoverContext(source, run)
        const skill = join(dir, 'skills/orca-flow')
        bootstrapCoordinator(c.dir)
        const runs = { takeOver: plan.adopt, settledStayWithSource: plan.settled, switchCommand: 'orca orchestration run-use --id <id>', switchWarning: 'run-use releases the run this terminal currently holds: one run per terminal.' }
        const context = { capturedAt: new Date().toISOString(), scope: { name: c.name, repos: c.repos, about: c.about, linearTeams: c.linearTeams }, source, runs, workstreams: allRows.filter((r) => r.agents.some((a) => a.coordinator === key)), history }
        const contextPath = join(c.dir, `.orca-flow-handover-context-${Date.now()}.json`)
        writeFileSync(contextPath, JSON.stringify(context, null, 2) + '\n', { mode: 0o600 })
        attempt = { version: 1, source: source.id, provider, workspaceId, dir: c.dir, phase: 'prepared', runs: plan.adopt ? [plan.adopt] : [], prompt: handoverPrompt(skill, contextPath, context, plan), bootstrap: { context: contextPath, deadline: Date.now() + 120_000 } }
        saveHandover(attempt)
      }
      await continueHandover(attempt, {
        // The panel gives this request 150 seconds; stop waiting for run-use before it gives up.
        run, save: (s) => { saveHandover(s); refreshSoon() }, waitUntil: started + 140_000,
        current: () => readCoordinators().find((x) => x.key === key)?.sessions ?? { version: 1, current: null, members: [] },
        register: (target) => { updateCoordinatorSessions(c.dir, (disk) => {
          if (!disk) throw new Error('Coordinator sessions disappeared during handover.')
          return disk.members.some((m) => m.id === target.id) ? disk : { ...disk, members: [...disk.members, target] }
        }) },
        canComplete: requireCoordinatorNavigation,
        reveal: async (target) => {
          if (!(await openAgent(orca, run, { workspaceId: target.workspaceId, terminal: target.terminals.at(-1) })).opened) throw new Error('The target could not be opened. The original remains current; Retry reuses this same target.')
        },
        bind: async (s: Handover) => {
          const deadline = Date.now() + 15_000
          for (;;) {
            await refresh()
            const row = allRows.find((r) => r.id === s.workspaceId && r.path === s.dir)
            let a: AgentInfo | null = null
            if (row && s.launch?.kind === 'terminal') a = launchedAgent({ workspaceId: s.workspaceId, terminalId: s.launch.handle, agent: s.provider }, await terminalsNow(), row)
            if (row && s.launch?.kind === 'structured') {
              const id = s.launch.handle.replace(/^orca_session_id:/, '')
              const matches = row.agents.filter((a) => a.orcaSession === id)
              if (matches.length === 1) a = { ...matches[0], terminal: s.launch.handle }
            }
            if (row && a) {
              const provenance = await loadLineage(run, Date.now(), true)
              if (provenance.dispatchOf?.has(a.paneKey) || provenance.dispatcherOf.has(a.paneKey)) throw new Error('The launched session has worker provenance; it cannot become coordinator.')
              return { row, agent: a }
            }
            if (Date.now() > deadline) throw new Error('The target is starting but its identity is not verified yet. Retry adopts this same launch.')
            await new Promise((r) => setTimeout(r, 1000))
          }
        },
        commit: (source, target) => {
          updateCoordinatorSessions(c.dir, (disk) => completeSelection(disk ?? { version: 1, current: null, members: [] }, source, target))
        }
      })
      void captureResumeIds({ key, member: attempt.target!.id })
      refreshSoon()
      return { ok: true }
    } catch (e) { refreshSoon(); return { ok: false, error: (e as Error).message } }
  }, busy))

  /** Opening is not delivery: a sleeping coordinator resumes its exact conversation or starts one (wakePlan). */
  const openCoordinator = (key: string, provider?: string): Promise<WakeOutcome> => exclusive(changing, key, async () => {
    try {
      const snap = await refresh()
      const c = readCoordinators().find((x) => x.key === key)
      if (!c) return { ok: false, kind: 'failed', error: `No coordinator ${key}` }
      const view = snap.coordinators.find((x) => x.key === key)
      settlePending(launches, key, await terminalsNow(), c.sessions)
      return await wakeCoordinator(c, allRows, view ? sessionChoices(view, snap.rows).length : 0, {
        ...resumeIo,
        first: async () => firstProvider(coordinatorProviders(await readInstalledProviders(run)), provider),
        open: async (workspaceId, terminal) => (await openChat({ workspaceId, terminal })).opened,
        // The resume refreshed while binding, which may have saved other members: put the resumed
        // member into what is on disk now, only while it is still the current one.
        save: (next) => {
          const resumed = next.members.find((m) => m.id === next.current)!
          updateCoordinatorSessions(c.dir, (disk) => {
            if (disk?.current !== resumed.id || !disk.members.some((m) => m.id === resumed.id)) throw new Error('the main conversation changed while it was resuming')
            return { ...disk, members: disk.members.map((m) => m.id === resumed.id ? resumed : m) }
          })
          void captureResumeIds({ key, member: resumed.id })
          refreshSoon()
        },
        fresh: (agent) => freshSession(c, agent),
        pend: (launch) => { if (launch) launches.set(key, launch); else if (launches.get(key)?.member) launches.delete(key) }
      }, launches.get(key) ?? false)
    } catch (e) { return { ok: false, kind: 'failed', error: (e as Error).message } }
  }, busy)
  orca.panels.handle('sidebar.openCoordinator', ({ key, provider }) => openCoordinator(key, provider))

  orca.panels.handle('sidebar.coordinatorHistory', async ({ key, member: id, terminal, orcaSession }) => {
    const c = readCoordinators().find((c) => c.key === key)
    const member = c?.sessions?.members.find((m) => m.id === id)
    if (!member) return { title: 'Session unavailable', text: '', unavailable: 'This exact session is no longer associated.' }
    if (terminal && !member.terminals.includes(terminal)) return { title: member.title, text: '', unavailable: 'That delivery terminal is not recorded for this exact member.' }
    if (terminal) {
      const binding = (member.bindings ?? []).find((b) => b.terminal === terminal && b.orcaSession === (orcaSession ?? member.orcaSession))
      if (!binding) return { title: member.title, text: '', unavailable: 'The original delivery conversation binding is unavailable; no later conversation was opened.' }
      return readMemberHistory({ ...member, paneKey: binding.paneKey, orcaSession: binding.orcaSession, terminals: [terminal] }, run)
    }
    return readMemberHistory(member, run)
  })

  orca.panels.handle('sidebar.coordinatorSessions', ({ key, action, member: id, workspaceId, paneKey, orcaSession, agent }) => exclusive(changing, key, async () => {
    try {
      const refused = refusedRemote(workspaceId, paneKey)
      if (refused) throw new Error(refused)
      await refresh()
      const c = readCoordinators().find((c) => c.key === key)
      if (!c) throw new Error('Coordinator no longer exists.')
      if (action === 'fresh') return await freshSession(c, agent)
      let sessions = c.sessions ?? { version: 1 as const, current: null, members: [] }
      if (action === 'select') {
        const row = allRows.find((r) => r.id === workspaceId && r.path === c.dir)
        if (!row || !paneKey || !orcaSession) throw new Error('That conversation is no longer available. Choose another session.')
        const verified = await loadLineage(run, Date.now(), true)
        if (verified.dispatchOf?.has(paneKey) || verified.dispatcherOf.has(paneKey)) throw new Error('That conversation belongs to a task and cannot be the main session.')
        sessions = chooseSession(sessions, row, { workspaceId: row.id, paneKey, orcaSession, agentType: agent ?? null })
        const member = sessions.members.find((m) => m.id === sessions.current)!
        try { await verifyConversation(member, run) } catch { throw new Error('That conversation changed. Open the dropdown and try again.') }
      } else if (action === 'associate') {
        const row = allRows.find((r) => r.id === workspaceId && r.path === c.dir)
        const a = row?.agents.find((a) => a.paneKey === paneKey)
        if (!row || !a) throw new Error('That exact session is no longer in this coordinator workspace.')
        const verifiedLineage = await loadLineage(run, Date.now(), true)
        if (verifiedLineage.dispatchOf?.has(a.paneKey) || verifiedLineage.dispatcherOf.has(a.paneKey)) throw new Error('This exact agent has dispatch provenance and remains a workstream lead or worker.')
        sessions = associateSession(sessions, row, a)
        const member = memberOf(sessions, row, a)!
        if (a.terminal) {
          const shown = await run(['terminal', 'show', '--terminal', a.terminal])
          if (shown?.terminal?.worktreePath !== c.dir) throw new Error('The exact terminal no longer belongs to this coordinator workspace.')
          if (shown?.terminal?.ptyId) await captureResumeId(member, shown.terminal.ptyId)
        }
      } else if (action === 'current') sessions = selectCurrent(sessions, id ?? '')
      else if (action === 'resume') {
        try { sessions = await resumeExactMember(sessions, id ?? '', resumeIo) }
        catch (e) { if (e instanceof ResumeRunningError) launches.set(key, e.launch); throw e }
      }
      writeCoordinatorSessions(c.dir, sessions, { sessions: c.sessions })
      if ((action === 'select' || action === 'resume') && sessions.current) void captureResumeIds({ key, member: sessions.current })
      refreshSoon()
      return { ok: true }
    } catch (e) { return { ok: false, error: (e as Error).message } }
  }, busy))

  // ---------- context menu actions ----------
  orca.panels.handle('sidebar.setPriority', async ({ workspaceId, priority }) => {
    const refused = refusedRemote(workspaceId)
    if (refused) return { ok: false, error: refused }
    if (!workspaceId.startsWith('identity:')) return { ok: false, error: 'Only worktrees have a priority card' }
    const key = workspaceId.slice('identity:'.length)
    const path = join(DATA_DIR, 'cards', `${fileKey(key)}.json`)
    let card: Record<string, unknown> = {}
    try {
      card = JSON.parse(readFileSync(path, 'utf8'))
    } catch {}
    const next: Record<string, unknown> = { ...card, worktree: key, updatedAt: Date.now() }
    if (priority) next.priority = priority
    else delete next.priority
    mkdirSync(join(DATA_DIR, 'cards'), { recursive: true })
    writeFileSync(path, JSON.stringify(next, null, 2))
    refreshSoon()
    return { ok: true }
  })

  orca.panels.handle('sidebar.coordinatorAction', async ({ key, action }) => {
    const c = readCoordinators().find((x) => x.key === key)
    if (!c) return { ok: false, error: `No coordinator ${key}` }
    const current = c.sessions?.members.find((m) => m.id === c.sessions?.current)
    const currentAgent = current ? memberAgent(current, allRows) : null
    const panes = currentAgent ? [currentAgent.paneKey] : []
    try {
      if (action === 'look') {
        const others = readCoordinators().filter((x) => x.key !== key)
        const free = freeLooks(others).filter((l) => !c.look || l.color !== c.look.color || l.shape !== c.look.shape)
        if (free.length) writeLook(c.dir, free[Math.floor(Math.random() * free.length)])
      } else if (action === 'end') {
        await closeSessions(run, panes)
      } else if (action === 'restart') {
        return await exclusive(changing, key, () => freshSession(c, current?.agentType ?? undefined), busy)
      } else if (action === 'delete') {
        await closeSessions(run, panes)
        // Close every terminal it still has (Orca refuses to remove a project with open ones), then
        // forget its project. Orca always keeps saved details for a used workspace, so removal needs
        // --force; the person already confirmed the delete. Only then is the folder deleted.
        await run(['terminal', 'close', '--worktree', `path:${c.dir}`, '--all']).catch(() => null)
        const setups = await run(['project', 'setups']).catch(() => null)
        const list: any[] = setups?.setups ?? setups ?? []
        const setup = list.find((x) => x.path === c.dir)
        if (setup) await run(['project', 'setup-delete', '--setup', setup.id, '--force'])
        deleteFolder(c.dir)
      }
      refreshSoon()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  // The clicked agent's tab is in front now: move the border at once, not at the panel's next look.
  const openChat = async (input: { workspaceId: string; terminal?: string; remote?: { pane: string; session?: string | null } }): Promise<{ opened: boolean; reason?: string }> => {
    // A live paired-host agent with a terminal handle: that exact tab, decided fresh (never a workspace.open fallback).
    if (input.remote) {
      const result = await openRemoteAgent({ hosts: hostPoller?.targets() ?? [], run: hostPolling.run ?? run, log: (line) => orca.log(line) }, input.remote)
      if (result.opened) void (focusReading ?? Promise.resolve()).then(rereadFocus)
      return result
    }
    // A paired host's row Orca lists here opens by its plugin workspace id (its terminals are that host's: none to switch to).
    const openId = remoteOpenTarget(latest?.rows ?? [], input.workspaceId)
    if (openId) {
      // Orca refuses (action_failed: it does not know it; unavailable: no window to show it in): say where it opens instead.
      try { await orca.host.call('workspace.open', { workspaceId: openId }); return { opened: true } }
      catch (e) { return { opened: false, reason: remoteOpenFailed(latest?.rows ?? [], input.workspaceId, e) } }
    }
    const refused = refusedRemote(input.workspaceId, input.terminal)
    if (refused) return { opened: false, reason: refused }
    if (input.terminal && closedMemberTerminal(latest?.coordinators ?? readCoordinators(), input.workspaceId, input.terminal)) return { opened: false }
    const opened = await openAgent(orca, run, input)
    // A read already in flight predates the switch; read again after it.
    void (focusReading ?? Promise.resolve()).then(rereadFocus)
    return opened
  }
  orca.panels.handle('sidebar.open', (input) => openChat(input))

  // An automation's Run now, Turn on or Turn off: Orca's own command, `--environment` on a paired host; then that
  // host is read again at once so the row shows the change. A host that is not answering is refused before anything runs.
  orca.panels.handle('sidebar.automationAction', async ({ key, action }) => {
    if (!automations) return { ok: false, reason: 'Automations is off (Orca Flow Settings → Features).' }
    if (action !== 'run' && action !== 'on' && action !== 'off') return { ok: false, reason: `Unknown action ${String(action)}` }
    const it = automations.find(String(key))
    if (!it) return { ok: false, reason: 'That automation is not listed any more.' }
    if (it.stale) return { ok: false, reason: unavailableLine(it.host.name) }
    try { await (automationPolling.run ?? run)(automationArgv(it, action), { timeoutMs: 30_000 }) }
    catch (e) { return { ok: false, reason: safeReason(e) } }
    const poller = automations
    void poller.reread(it.host.id).then(() => refreshSoon()).catch((e: Error) => orca.log(`reading automations failed: ${safeReason(e)}`))
    return { ok: true, line: actionLine(it.name, it.host.name, action) }
  })

  // Open last run: the workspace its newest run ran in (`<repo>::<path>`). This Mac's opens like a local row; a paired
  // host's only when Orca lists that host's workspace with that exact path here (remoteOpenId, as remote rows open).
  orca.panels.handle('sidebar.openAutomationRun', async ({ key }) => {
    const view = latest?.automations?.find((a) => a.key === key)
    if (!view) return { opened: false, reason: 'That automation is not listed any more.' }
    const last = view.runs[0]
    if (!last) return { opened: false, reason: `${view.name} has not run yet.` }
    // This Mac's run session, when it is still listed: open the session itself (its tab), not just the workspace.
    const session = runSession(latest ?? { rows: [] }, view)
    if (session) return openChat(session)
    const path = last.workspaceId?.includes('::') ? last.workspaceId.slice(last.workspaceId.indexOf('::') + 2) : null
    if (!path) return { opened: false, reason: 'Orca did not say where its last run ran.' }
    const listed: ListedWorkspace[] = (await orca.host.call('workspace.list').catch(() => null))?.workspaces ?? []
    if (view.host.id !== LOCAL_HOST) {
      const openId = remoteOpenId(listed, view.host.id, path)
      if (!openId) return { opened: false, reason: `Open it in Orca's sidebar, under ${view.host.name}.` }
      try { await orca.host.call('workspace.open', { workspaceId: openId }); return { opened: true } }
      catch (e) { return { opened: false, reason: remoteOpenFailed([], '', e, view.host.name) } }
    }
    const local = localRows(latest?.rows ?? []).find((r) => r.path === path)?.id
      ?? listed.find((w) => isLocalWorkspace(w) && w.path === path)?.id
    if (!local) return { opened: false, reason: 'Orca does not list the workspace its last run ran in any more.' }
    return openChat({ workspaceId: local })
  })

  // An Asleep row of a coordinator's folder: one resume at a time per conversation, adopted, never repeated.
  const folderResumes = new Map<string, Launch>()
  const resumingFolder = new Set<string>()
  orca.panels.handle('sidebar.resumeConversation', ({ workspaceId, pane }) => exclusive(resumingFolder, JSON.stringify([workspaceId, pane]), async () => {
    try {
      const refused = refusedRemote(workspaceId, pane)
      if (refused) return { ok: false, error: refused }
      const { rows } = await refresh()
      const lead = await resumeLeadByMail(rows, { workspaceId, pane })
      if (lead.mailed) { refreshSoon(); return lead.outcome }
      const outcome = await resumeFolderConversation(rows, { workspaceId, pane }, { ...resumeIo, open: async (w, terminal) => (await openChat({ workspaceId: w, terminal })).opened, terminals: terminalsNow }, folderResumes)
      refreshSoon()
      return lead.note && outcome.ok ? { ...outcome, note: lead.note } : outcome
    } catch (e) { return { ok: false, error: (e as Error).message } }
  }, () => ({ ok: false, error: 'This conversation is already being resumed.' })))

  /**
   * Resume on an Asleep lead row (src/lost-leads.ts resumeRoute): when the ledger's dispatch for its
   * conversation is dead, its task did not move on and its coordinator has a live session, mails that
   * dispatch (relinkLead): Orca reopens the conversation bound to its run, and its terminal is shown.
   * Otherwise Orca's plain resume runs, with the reason it comes back without its link.
   */
  async function resumeLeadByMail(rows: WorkspaceRow[], target: { workspaceId: string; pane: string }): Promise<{ mailed: true; outcome: { ok: boolean; error?: string; note?: string } } | { mailed: false; note: string | null }> {
    const row = rows.find((r) => r.id === target.workspaceId && r.folderOf && r.agents[0]?.paneKey === target.pane)
    const a = row?.agents[0]
    if (!row || !a || !asleep(row)) return { mailed: false, note: null }
    const ledger = readLeads()
    const conversation = row.resumeId && a.agentType ? { agent: a.agentType, id: row.resumeId } : null
    const entry = ledgerEntryOf({ conversation, orcaSession: a.orcaSession, paneKey: a.paneKey }, ledger)
    if (!entry) return { mailed: false, note: null }
    const fact = factOf(await run(['orchestration', 'worker-show', '--dispatch', entry.dispatchId, '--full']).catch(() => null))
    if (fact?.taskId) fact.latestOfTask = (await run(['orchestration', 'dispatch-show', '--task', fact.taskId, '--full']).catch(() => null))?.dispatch?.id ?? null
    const tasks: TaskFact[] = (await run(['orchestration', 'task-list', '--run', fact?.runId ?? entry.runId]).catch(() => null))?.tasks ?? []
    const moved = movedOn(tasks.find((t) => t.id === (fact?.taskId ?? entry.taskId)), entry.dispatchId, fact)
    const runHandle = (lineage.runs ?? []).find((r) => r.id === entry.runId)?.terminal ?? null
    const sender = senderFor({ dispatchId: entry.dispatchId, runId: entry.runId, coordinator: entry.coordinator }, { runHandle, live: lineage.paneOf, ledger, coordinators: readCoordinators() })
    const coordinatorName = nameOfCoordinator(latest ?? { coordinators: [] }, entry.coordinator)
    const route = resumeRoute({ entry, link: linkState(fact, '', lineage.paneOf), movedOn: moved, sender, coordinatorName })
    if (!route.mail) return { mailed: false, note: route.note }
    const o = await relinkLead(run, { dispatchId: entry.dispatchId, runId: fact?.runId ?? entry.runId, taskId: fact?.taskId ?? entry.taskId, coordinator: entry.coordinator, agentType: entry.agentType, terminal: null }, sender!, coordinatorName)
    if (!o.restored) return { mailed: true, outcome: { ok: false, error: o.error ?? 'Orca did not reopen it. Nothing else was started.' } }
    try {
      const pane = terminalPane((await run(['terminal', 'show', '--terminal', o.restored.terminal]).catch(() => null))?.terminal)
      writeLeads(linkLedger(readLeads(), entry.dispatchId, { dispatchId: o.restored.dispatchId, taskId: o.restored.taskId, paneKey: pane ?? '', orcaSession: a.orcaSession, title: entry.title, ...((entry.conversation ?? conversation) ? { conversation: (entry.conversation ?? conversation)! } : {}) }))
      writeOwners(ownRestored(readOwners(), entry.coordinator, [pane, a.orcaSession]))
    } catch (e) { orca.log(`recording resumed lead ${entry.dispatchId} failed: ${(e as Error).message}`) }
    lineageAt = 0
    const shown = (await openChat({ workspaceId: row.id, terminal: o.restored.terminal })).opened
    if (o.warnings?.length) orca.log(`resumed lead ${entry.dispatchId} as ${o.restored.dispatchId}: ${o.warnings.join(' ')}`)
    if (!o.ok) return { mailed: true, outcome: { ok: false, error: o.error } }
    return { mailed: true, outcome: shown ? { ok: true } : { ok: false, error: 'It was reopened with its coordinator link, but its terminal could not be shown.' } }
  }

  // Option+1..9 (contributes.keybindings): open the nth chat of the tree, as a click on its row does.
  // The panel stores its folded groups, so the numbers skip what it hides, as its own key handler does.
  for (let n = 1; n <= CHAT_KEYS; n++)
    orca.commands.register(`chat.${n}`, async () => {
      const folded = await orca.storage.get(FOLDED_KEY).catch(() => null)
      const sleepingOpen = await orca.storage.get(SLEEPING_OPEN_KEY).catch(() => null)
      const targets = chatTargets(latest ?? (await refresh()), new Set(Array.isArray(folded) ? folded.map(String) : []), sleepingOpen === true)
      return openNthChat(targets, n, { coordinator: openCoordinator, chat: openChat })
    })

  // ---------- Linear ----------
  // The panel asks every minute while it shows; a read older than LINEAR_FRESH_MS is read again,
  // and a failed read keeps the last good data (none at all hides the section).
  let linear: LinearData | null = null
  let linearAt = 0
  let linearReading: Promise<LinearData | null> | null = null
  const LINEAR_FRESH_MS = 55_000
  /** The data with the sends still starting: a send a worktree now links (or an old one) is forgotten. */
  const withSends = (data: LinearData): LinearData => {
    const memory = readLinearMemory()
    const pruned = pruneSent(memory.sent, new Set(linkRows(allRows, teamsOf(data)).map((r) => r.linearIssue ?? '').filter(Boolean)))
    if (pruned) {
      memory.sent = pruned
      try { writeLinearMemory(memory) } catch (e) { orca.log(`saving Linear sends failed: ${(e as Error).message}`) }
    }
    return { ...data, sent: memory.sent, lastSent: memory.lastSent }
  }
  // Settings → Features → Linear, read from the file each time so a save applies at once. Off: no read, no send,
  // and the cache goes, so switching on reads fresh.
  const linearOn = () => readSettings(DATA_DIR).settings.features.linear
  const readLinear = () =>
    !linearOn() ? Promise.resolve(null) : (linearReading ??= loadLinear(run)
      .then((next) => {
        linear = withSends(next)
        linearAt = Date.now()
        orca.panels.post('sidebar.linearChanged', encodeLinear(linear))
        return linear
      })
      .catch((e: Error) => {
        orca.log(`linear read failed: ${e.message}`)
        return linear
      })
      .finally(() => (linearReading = null)))
  // The panel gets the compact copy (encodeLinear): Orca drops anything over 256 KiB.
  orca.panels.handle('sidebar.linear', async (input) => {
    if (!linearOn()) { linear = null; linearAt = 0; return null }
    const data = !input?.force && linear && Date.now() - linearAt < LINEAR_FRESH_MS ? withSends(linear) : await readLinear()
    return data ? encodeLinear(data) : null
  })

  orca.panels.handle('sidebar.linearSend', async ({ issue: id, coordinator: key }) => {
    if (!linearOn()) return { ok: false, error: 'Linear is off in Settings → Features', warnings: [] }
    const previous = readLinearMemory().sent[id]
    const blocked = deliveryBlock(previous)
    if (blocked) return { ok: false, error: blocked, recipient: previous.recipient, warnings: [] }
    const issue = linear?.issues.find((i) => i.id === id)
    if (!issue) return { ok: false, error: `${id} is not in the Linear list`, warnings: [] }
    const c = readCoordinators().find((x) => x.key === key)
    if (!c) return { ok: false, error: `No coordinator ${key}`, warnings: [] }
    // `"linearDryRun": true` in config.json logs what a send would do and sends nothing.
    const dryRun = readConfig().linearDryRun === true
    let recipient: import('./protocol.ts').DeliveryRecipient | undefined
    let uncertain = false
    const result = await sendIssue(issue, { run, deliver: async (message) => {
      await refresh()
      const current = readCoordinators().find((x) => x.key === key)
      if (!current) throw new Error('Coordinator no longer exists.')
      try { recipient = await deliverCurrent(current, allRows, message, run, () => {
        const now = readCoordinators().find((x) => x.key === key)?.sessions
        const before = current.sessions?.members.find((m) => m.id === current.sessions?.current)
        const after = now?.members.find((m) => m.id === now.current)
        return Boolean(before && after && before.id === after.id && before.orcaSession === after.orcaSession && before.paneKey === after.paneKey)
      }) } catch (e) {
        if (e instanceof DeliveryUncertainError) { recipient = e.recipient; uncertain = true }
        throw e
      }
    }, dryRun, log: (m) => orca.log(m) })
    for (const w of result.warnings) orca.log(`linear send ${id}: ${w}`)
    if ((!result.ok && !uncertain) || dryRun) return result
    const memory = readLinearMemory()
    if (result.ok) memory.lastSent[issue.team] = key
    memory.sent[id] = { coordinator: key, at: Date.now(), recipient, ...(uncertain ? { delivery: 'unknown' as const } : {}) }
    try { writeLinearMemory(memory) } catch (e) {
      orca.log(`saving Linear sends failed: ${(e as Error).message}`)
      result.warnings.push(uncertain ? 'The unconfirmed attempt could not be saved; inspect the recipient and do not resend blindly.' : 'The task was sent, but its exact delivery receipt could not be saved.')
    }
    if (linear) {
      linear = { ...linear, sent: memory.sent, lastSent: memory.lastSent }
      orca.panels.post('sidebar.linearChanged', encodeLinear(linear))
    }
    // Read again once Linear has the new state; a read in flight predates it.
    void (linearReading ?? Promise.resolve()).then(readLinear)
    refreshSoon()
    return { ...result, recipient }
  })

  const currentAgent = (pane: string) => latest && summaryAgents(latest).find(({ agent }) => agent.paneKey === pane)?.agent
  const identityFor = (pane: string) => {
    const a = currentAgent(pane)
    return { orcaSession: a?.orcaSession, provider: a?.agentType }
  }
  // The writers and their order come from config.json, read again for every card, so Save applies at once.
  const writer = createWriter({ ...summaryProviders(), writers: () => configuredWriters(DATA_DIR), log: (message) => orca.log(message), onFailureChange: () => refreshSoon() })

  // ---------- Settings dialog ----------
  let version: string | null = null
  try { version = JSON.parse(readFileSync(join(dir ?? '', 'orca-plugin.json'), 'utf8')).version ?? null } catch {}
  async function settingsState(fresh = false): Promise<SettingsState> {
    const read = readSettings(DATA_DIR)
    models.refresh(fresh ? AVAIL_OPEN_MS : AVAIL_MAX_MS)
    const avail = models.cached()
    if (!installedAgents) installedAgents = (await installedProviders.get())?.map((a) => a.id) ?? null
    const health = writer.health()
    const writers: WriterStatus[] = WRITER_PROVIDERS.map((provider) => {
      const h = health.find((x) => x.provider === provider)
      return { provider, lastSuccessAt: h?.lastSuccessAt ?? null, failure: h?.failure ?? null, installed: installedAgents ? installedAgents.includes(provider) : null }
    })
    return { settings: read.settings, error: read.error, version, writers, ...(avail ? { availability: avail } : {}), update: updateState, updateCheck: upd.last() }
  }
  orca.panels.handle('sidebar.settings', () => settingsState(true))
  orca.panels.handle('sidebar.saveSettings', async ({ settings, base }) => {
    try {
      // With the dialog's base, only what it changed goes over the file: another window's or a hand edit's change since stays.
      writeSettings(settingsToSave(readSettings(DATA_DIR).settings, base, settings), DATA_DIR)
    } catch (e) {
      return { ok: false, error: (e as Error).message, state: await settingsState() }
    }
    installedProviders.invalidate()
    refreshSoon()
    return { ok: true, state: await settingsState() }
  })
  orca.panels.handle('sidebar.revealSettings', () => new Promise((resolve) => {
    const file = configFile(DATA_DIR)
    execFile('/usr/bin/open', existsSync(file) ? ['-R', file] : [DATA_DIR], { timeout: 5000 }, (error) => resolve({ ok: !error }))
  }))
  const summarizer = turnSummarizer({
    findTranscript: (pane, identity) => currentAgent(pane)
      ? findTranscript(pane, undefined, { ...identityFor(pane), ...identity })
      : { path: null, why: 'No unambiguous live summary target; waiting for current inventory' },
    run: (job) => job.remote ? summarizeRemote({ pane: job.pane, remote: job.remote, worktreeId: job.worktreeId, force: job.force, writer }) : summarizePane({ ...job, writer, isCurrent: () => !job.transcriptSource?.orcaSession || (currentAgent(job.pane)?.orcaSession === job.transcriptSource.orcaSession && currentAgent(job.pane)?.agentType === job.transcriptSource.providerSession?.provider), goal: job.worktreeId ? readStore().cards[fileKey(job.worktreeId)]?.goal : undefined }),
    log: (m) => orca.log(m)
  })
  let disposed = false
  disposers.push(() => {
    disposed = true
    summarizer.dispose()
  })

  /**
   * A fixed prompt or role rule should show at once, not at each agent's next turn: re-summarize
   * the live agents whose card an older summarizer wrote, in the background, through the same
   * queue (two writer calls at most) with a pause between them, so a restart costs no burst.
   */
  const refreshAttempts = new Map<string, number>()
  let checkedAt = 0
  function refreshOldSummaries(snap: Snapshot): void {
    if (Date.now() - checkedAt < 15_000) return
    checkedAt = Date.now()
    const agents = summaryAgents(snap).map(({ agent: a, worktreeId }) => ({ pane: a.paneKey, state: a.state, identity: { orcaSession: a.orcaSession, provider: a.agentType }, worktreeId }))
    const jobs = currentSummaryJobs(readStore().summaries, agents).filter((job) => {
      const key = `${job.pane}:${job.transcriptSource?.orcaSession ?? ''}:${job.transcriptSource?.providerSession?.id ?? job.transcript}`
      if ((refreshAttempts.get(key) ?? 0) + 5 * 60_000 > Date.now()) return false
      refreshAttempts.set(key, Date.now())
      return true
    })
    if (jobs.length) void refreshStale({ jobs, enqueue: summarizer.enqueue, stopped: () => disposed })
  }
  // Structured chats are not covered by every host's terminal status event. While this worker is
  // active, refresh their inventory and catch completed turns/missing cards without a hot loop.
  const summaryRefresh = setInterval(refreshSoon, 60_000)
  ;(summaryRefresh as unknown as { unref?: () => void }).unref?.()
  disposers.push(() => clearInterval(summaryRefresh))

  // The summarizer and `orca-flow set` write here; a new summary should show without an event.
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    // The Token speed files change every 30 s and are no part of the snapshot.
    const watcher = watch(DATA_DIR, { recursive: true }, (_event: string, name: string | null) => {
      // A goal's file changed: only the goals list is read again, not the whole snapshot.
      if (name && /^goals[\\/]/.test(name)) { if (!name.endsWith('.tmp')) goalsSoon(); return }
      if (!isSpeedFile(name)) refreshSoon()
    })
    disposers.push(() => watcher.close())
  } catch (e) {
    orca.log(`not watching ${DATA_DIR}: ${(e as Error).message}`)
  }

  // Orca may stop an idle worker, and the watcher with it. An agent's summary lands ~10 s after
  // its turn ends, so look again then.
  // Its exact status shows at once (withStatus); the refresh after it brings the rest and stays the source of truth.
  orca.events.on('agent.status.changed', (event) => {
    summarizer.onStatus(event)
    const change: StatusChange = { paneKey: event.paneKey, state: event.state, ...(event.mainAgent ? { mainAgent: { state: event.mainAgent.state } } : {}) }
    statusSince.set(event.paneKey, { seq: ++statusSeq, change })
    if (latest) {
      const next = withStatus(latest, change)
      if (next !== latest) {
        latest = next
        orca.panels.post('sidebar.changed', shared(latest))
        void orca.host.call('statusBar.update', statusOf(latest)).catch((e: Error) => orca.log(`statusBar.update failed: ${e.message}`))
      }
    }
    refreshSoon()
    const later = setTimeout(refreshSoon, 15_000)
    disposers.push(() => clearTimeout(later))
  })
  orca.events.on('workspace.created', refreshSoon)
  orca.events.on('workspace.removed', () => {
    linkSkill(true)
    refreshSoon()
  })
  // Focus moved to another workspace: move the border at once, read which tab is in front there,
  // then refresh the rest.
  orca.events.on('workspace.changed', (event) => {
    if (latest) {
      latest = withFocus(latest, event.context)
      orca.panels.post('sidebar.changed', shared(latest))
    }
    // A read already in flight may predate the switch; read again after it.
    void (focusReading ?? Promise.resolve()).then(rereadFocus)
    refreshSoon()
  })
}

/** Unexpired reload requests for the snapshot; a stale gate file for the PostToolUse hook is removed. */
function readSkillReload(): Snapshot['skillReload'] {
  try {
    syncActive(DATA_DIR)
    return reloadStatus(DATA_DIR)
  } catch {
    return []
  }
}

/** The skill folder agents read: the Claude profile's link when it exists, else this plugin's own copy. */
export function skillFolder(dir: string | null, link = linksFor(dir ?? '')[0]?.from): string {
  if (link && existsSync(join(link, 'SKILL.md'))) return link
  if (dir) return join(dir, 'skills', 'orca-flow')
  throw new Error('The orca-flow skill folder was not found')
}

/**
 * Writes the reload request for a scope: every live Claude Code target with its session id (the
 * summary's, else its transcript's name), and the unsupported ones so the sidebar can say so. Pure
 * but for the files (`write`, `hashOf` and `sessionOf` are replaceable for tests).
 */
export function requestReload(
  snap: Pick<Snapshot, 'rows' | 'coordinators'> & Pick<Partial<Snapshot>, 'codexReload' | 'antigravityReload'>,
  scope: ReloadScope,
  skill: string,
  io: { data?: string; hashOf?: (skill: string) => string; write?: typeof writeRequest; sessionOf?: (pane: string, a: AgentInfo | undefined) => string | null; now?: number } = {}
): { asked: number; unsupported: number; skipped: { finished: number; asleep: number }; hash?: string } {
  // A paired host's agents cannot take the note: their sessions and files are on that host.
  snap = { ...snap, rows: localRows(snap.rows) }
  const plan = reloadPlan(snap, scope)
  if (!plan.targets.length) return { asked: 0, unsupported: plan.unsupported.length, skipped: plan.skipped }
  const agents = new Map([...snap.rows.flatMap((r) => r.agents), ...snap.coordinators.flatMap((c) => (c.session ? [c.session] : []))].map((a) => [a.paneKey, a]))
  const sessionOf = io.sessionOf ?? ((pane: string, a: AgentInfo | undefined) => {
    const path = findTranscript(pane, undefined, { orcaSession: a?.orcaSession ?? undefined, provider: a?.agentType ?? undefined }).path
    return path && path.endsWith('.jsonl') ? path.slice(path.lastIndexOf('/') + 1, -'.jsonl'.length) : null
  })
  // A Claude transcript is named by its session id; a Codex rollout file is not (its thread id comes from the summary).
  const targets = [...plan.targets, ...plan.unsupported].map((t) => ({ ...t, session: t.session ?? (t.supported && t.provider === 'claude' ? sessionOf(t.pane, agents.get(t.pane)) : null) }))
  const hash = (io.hashOf ?? skillHash)(skill)
  ;(io.write ?? writeRequest)(io.data ?? DATA_DIR, targets, { hash, scope: scope === 'all' ? 'all' : `coordinator:${scope.coordinator}`, now: io.now })
  return { asked: plan.targets.length, unsupported: plan.unsupported.length, skipped: plan.skipped, hash }
}

export function deactivate(): void {
  holdRedraw?.cancel()
  holdRedraw = null
  for (const dispose of disposers.splice(0)) dispose()
}

// ---------- model availability ----------

const AVAIL_MAX_MS = 5 * 60_000
const AVAIL_OPEN_MS = 60_000

/**
 * discover() through this worker's processes. Codex lists its models from the Codex home of Orca's
 * selected Codex account, as the card writer resolves it (codexHomeFromAccounts); unresolvable: the
 * default home. Each lookup that fails reads as unknown.
 */
export async function discoverHere(run: (args: string[], options?: { timeoutMs?: number }) => Promise<any>, execImpl: Exec = execCmd, resolve: (name: string) => Promise<string> = resolveCli): Promise<Availability> {
  let codexHome: string | undefined
  try { codexHome = codexHomeFromAccounts({ ok: true, result: await run(['account', 'list', '--agent', 'codex'], { timeoutMs: 10_000 }) }) } catch { codexHome = undefined }
  return discover(execImpl, { orcaBin: ORCA_BIN, codexBin: await resolve('codex'), claudeBin: await resolve('claude'), ...(codexHome ? { env: { CODEX_HOME: codexHome } } : {}) })
}

/** The discovery the worker runs; tests swap it for a stub. */
export const discovery = { run: (run: Parameters<typeof discoverHere>[0]) => discoverHere(run) }

/**
 * The last availability and when it was read. `refresh` starts a lookup in the background when the
 * cached one is older than `maxAgeMs` (one at a time) and calls `onFresh` when it lands; `get`
 * waits for a fresh one (coordinator launches); `cached` never waits.
 */
export function availabilityCache(discoverFn: () => Promise<Availability>, onFresh: (a: Availability) => void = () => {}, now = Date.now) {
  let last: { at: number; value: Availability } | null = null
  let running: Promise<Availability> | null = null
  const start = () => (running ??= discoverFn()
    .then((value) => { last = { at: now(), value }; onFresh(value); return value })
    .finally(() => { running = null }))
  const stale = (maxAgeMs: number) => !last || now() - last.at >= maxAgeMs
  return {
    cached: (): Availability | undefined => last?.value,
    refresh(maxAgeMs: number): void { if (stale(maxAgeMs)) start().catch(() => null) },
    get: (maxAgeMs: number): Promise<Availability> => (stale(maxAgeMs) ? start() : Promise.resolve(last!.value))
  }
}

const execCmd: Exec = (cmd, args, opts) => new Promise((resolve, reject) => {
  const env = opts?.env ? { ...process.env, ...opts.env } : undefined
  execFile(cmd, args, { timeout: opts?.timeoutMs ?? 10_000, maxBuffer: 16 * 1024 * 1024, ...(env ? { env } : {}) }, (e, stdout) => (e ? reject(e) : resolve(String(stdout))))
})

// ---------- Token speed ----------

/** How often the logs are sampled, and how many samples between full listings (which find new logs). */
const SPEED_SAMPLE_MS = 30_000
const SPEED_FULL_EVERY = 4
/** One slice of log reading; the slices of a long read (the first 24 h) yield to the event loop between them. */
const SPEED_SLICE_MS = 40
/** The usage backfill's pause between its slices (it is no hurry), and how often it saves its progress. */
const BACKFILL_GAP_MS = 40
const BACKFILL_SAVE_MS = 5000
const USAGE_PRUNE_MS = 86_400_000
/** Where the one-time backfill is, for the Usage view's empty state (analytics.view reads it). */
/**
 * What startTokenSpeed tells the Usage view's model: a record or a link was added since it was built
 * (`dirty`), and each new record (`sink`), so the 90 days are read from disk once and kept, not per request.
 */
const analyticsFeed: { dirty: boolean; sink: ((u: Usage) => void) | null } = { dirty: false, sink: null }
let backfillInfo: { state: 'pending' | 'running' | 'done'; read: number; total: number } = { state: 'pending', read: 0, total: 0 }

type Child = { kill?: (signal?: string) => void }
const exec = (file: string, args: string[], timeout: number, keep?: (child: Child) => void) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (e, stdout) => (e ? reject(e) : resolve(String(stdout)))) as Child
    keep?.(child)
  })

/**
 * The Token speed section's sampling, while the worker runs: the agents' logs every 30 s (only what
 * they gained, in slices of at most SPEED_SLICE_MS so a big first read never blocks the worker), and
 * a nettop snapshot of their sockets every 30 s for their traffic. The internet test runs only on the panel's Test.
 * Settings → Features → Token Speed off: none of that runs (the timers idle) and the history file stays as it is.
 * History and cursors live in ~/.orca-flow/token-speed*.json; the panel gets speedView (a few KB).
 * The same reads record each response's token usage in the usage store (~/.orca-flow/usage/, see
 * usage-store.ts), flushed when a read is through. Once, after the first read, a backfill reads the
 * logs still on disk from the last 90 days into it, in slices between the samples.
 */
function startTokenSpeed(orca: OrcaWorkerApi, roots: () => LogRoot[], on: () => boolean = () => true, snapshotLinksNow: () => void = () => {}): void {
  let stopped = false
  const timers: ReturnType<typeof setTimeout>[] = []
  let nettop: Child | null = null
  disposers.push(() => {
    stopped = true
    timers.forEach(clearTimeout)
    nettop?.kill?.('SIGTERM')
  })
  const store = readSpeedStore(DATA_DIR)
  const history = store.history
  const cursors = store.cursors ?? new Map()
  // No cursors yet: the first sample reads the last 24 h of logs, and the section says so until then.
  let ready = store.cursors != null
  let samples = 0
  let reading: { paths: [string, LogKind][]; next: number; now: number } | null = null
  // Usage: a store failing to open leaves Token speed as it was.
  let usage: UsageStore | null = null
  try { usage = openUsageStore(DATA_DIR, Date.now()) } catch (e) { orca.log(`usage store not opened: ${(e as Error).message}`) }
  // The sidebar's usage line: the last 7 days of records, read once after the first sample, then
  // kept up to date by every record the reads accept.
  let week: Usage[] | null = null
  const weekFrom = () => Date.now() - SUMMARY_DAYS * 86_400_000
  const record = (u: Usage) => {
    if (!usage || !recordUsage(usage, u, Date.now())) return
    analyticsFeed.dirty = true
    analyticsFeed.sink?.(u)
    if (week && u.end >= weekFrom()) week.push(u)
  }
  const summary = () => {
    if (!usage || !week) return null
    const from = weekFrom()
    if (week.some((u) => u.end < from)) week = week.filter((u) => u.end >= from)
    return usageSummary(week, Date.now())
  }
  let lastPrune = 0
  const saveUsage = () => {
    if (!usage) return
    try {
      const now = Date.now()
      if (now - lastPrune > USAGE_PRUNE_MS) { lastPrune = now; pruneUsage(usage, now) }
      flushUsage(usage, now)
    } catch (e) {
      orca.log(`saving usage failed: ${(e as Error).message}`)
    }
  }
  let backfill: BackfillRun | null = null
  let backfillChecked = false
  let backfillSaved = 0

  const view = (): TokenSpeedWire => ({ ...speedView(history, Date.now(), { ready }), usage: summary() })
  const post = () => orca.panels.post('sidebar.tokenSpeedChanged', view())
  const save = () => {
    try { writeSpeedStore(DATA_DIR, { history, cursors }, Date.now()) } catch (e) { orca.log(`saving token speed failed: ${(e as Error).message}`) }
  }

  const slice = () => {
    if (stopped || !reading) return
    try {
      const r = readLogs({ paths: reading.paths, from: reading.next, cursors, history, now: reading.now, deadline: Date.now() + SPEED_SLICE_MS, usage: usage ? record : undefined })
      reading.next = r.next
    } catch (e) {
      orca.log(`token speed read failed: ${(e as Error).message}`)
      reading.next = reading.paths.length
    }
    if (reading.next < reading.paths.length) { timers.push(setTimeout(slice, 0)); return }
    reading = null
    ready = true
    prune(history, Date.now())
    // The usage first: a crash before the cursors are saved reads the lines again, and dedupe drops them.
    saveUsage()
    if (usage && !week) {
      try { week = readUsage(DATA_DIR, weekFrom(), Infinity) } catch (e) { orca.log(`reading this week's usage failed: ${(e as Error).message}`); week = [] }
    }
    save()
    post()
    startUsageBackfill()
  }

  // The one-time usage backfill, after the first read: slices between the samples, paused while a
  // sample reads or the feature is off, its progress saved so a restart goes on where it was.
  const startUsageBackfill = () => {
    if (backfillChecked || !usage || stopped) return
    backfillChecked = true
    try {
      backfill = startBackfill(roots(), readBackfill(DATA_DIR), Date.now())
      if (backfill) writeBackfill(DATA_DIR, backfill.state)
    } catch (e) {
      orca.log(`usage backfill not started: ${(e as Error).message}`)
      backfill = null
    }
    backfillInfo = backfill ? { state: 'running', read: backfill.state.read.length, total: backfill.state.read.length + backfill.paths.length } : { state: 'done', read: 0, total: 0 }
    if (backfill) timers.push(setTimeout(backfillStep, BACKFILL_GAP_MS))
  }
  const backfillStep = () => {
    if (stopped || !backfill) return
    if (reading || !on()) { timers.push(setTimeout(backfillStep, reading ? BACKFILL_GAP_MS : SPEED_SAMPLE_MS)); return }
    let finished: boolean
    try {
      finished = backfillSlice(backfill, record, Date.now(), Date.now() + SPEED_SLICE_MS)
    } catch (e) {
      orca.log(`usage backfill failed: ${(e as Error).message}`)
      finished = false
      backfill.cursor = null
      backfill.next++ // the log it failed on is left out
    }
    const now = Date.now()
    backfillInfo = finished ? { state: 'done', read: backfillInfo.total, total: backfillInfo.total } : { ...backfillInfo, read: Math.min(backfillInfo.total, backfillInfo.total - (backfill.paths.length - backfill.next)) }
    if (finished || now - backfillSaved > BACKFILL_SAVE_MS) {
      backfillSaved = now
      saveUsage()
      // A log is marked read only after its records are on disk.
      try { writeBackfill(DATA_DIR, backfill.state) } catch (e) { orca.log(`saving usage backfill failed: ${(e as Error).message}`) }
    }
    if (finished) { orca.log(`usage backfill done: ${backfill.paths.length} logs`); backfill = null; return }
    timers.push(setTimeout(backfillStep, BACKFILL_GAP_MS))
  }
  const sampleLogs = () => {
    if (stopped || reading || !on()) return
    snapshotLinksNow()
    const now = Date.now()
    try {
      reading = { paths: logsToRead(roots(), cursors, now, !ready || samples++ % SPEED_FULL_EVERY === 0), next: 0, now }
    } catch (e) {
      orca.log(`token speed listing failed: ${(e as Error).message}`)
      return
    }
    slice()
  }
  const logTimer = setInterval(sampleLogs, SPEED_SAMPLE_MS)
  disposers.push(() => clearInterval(logTimer))
  timers.push(setTimeout(sampleLogs, 3000))

  // A nettop snapshot of the agents' sockets each sample, diffed against the last one.
  let lastSockets: SocketSnapshot | null = null
  const sampleNet = async () => {
    if (stopped) return
    if (!on()) {
      lastSockets = null
      timers.push(setTimeout(() => void sampleNet(), SPEED_SAMPLE_MS))
      return
    }
    try {
      const ps = await exec('/bin/ps', ['-A', '-o', 'pid=,comm='], 5000)
      const csv = await exec('/usr/bin/nettop', ['-L', '1', '-x', '-J', 'bytes_in,bytes_out'], 30_000, (c) => (nettop = c))
      nettop = null
      const snap = parseNettop(csv, agentPids(ps), Date.now())
      const prev = lastSockets
      lastSockets = snap
      if (prev && !stopped) {
        const d = socketDelta(prev, snap)
        // A gap much longer than a sample (the Mac slept) is not one sample's traffic.
        if (d.secs > 0 && d.secs < 3 * SPEED_SAMPLE_MS / 1000) {
          addNet(history, { at: snap.at, ...d })
          post()
        }
      }
    } catch (e) {
      nettop = null
      if (!stopped) orca.log(`nettop sample failed: ${(e as Error).message}`)
    }
    if (!stopped) timers.push(setTimeout(() => void sampleNet(), SPEED_SAMPLE_MS))
  }
  timers.push(setTimeout(() => void sampleNet(), 5000))

  // Switched on again: the panel's ask samples the logs now, so the section is not 30 s behind.
  let wasOn = true
  orca.panels.handle('sidebar.tokenSpeed', () => {
    const now = on()
    if (now && !wasOn) sampleLogs()
    wasOn = now
    return view()
  })
}

// ---------- Analytics ----------

/** At most this many `worker-show` calls per sample (each is a process). */
const LINK_FETCHES = 8
/** A dispatch whose worker-show failed is asked again after this long. */
const LINK_RETRY_MS = 5 * 60_000

/**
 * Analytics attribution while dispatches run (usage-links.ts): on each log sample, every dispatch the
 * lineage lists (and each one live at the last sample) has its pane's provider session copied into
 * ~/.orca-flow/usage/links.jsonl, one line per change. Orca is asked about a dispatch (`worker-show
 * --full`) when it is first seen and once more when it settles or leaves the lineage, for its
 * completion and outcome; a live one only has its pane binding re-read (transcripts, local files).
 * Ids, times and routing fields only; never a message.
 */
function linkSnapshots(orca: OrcaWorkerApi): () => void {
  const run = orcaRunner(ORCA_BIN)
  const infos = new Map<string, DispatchInfo>()
  const failedAt = new Map<string, number>()
  let known: LinkRecord[] | null = null
  let tracked = new Set<string>()
  let busy = false
  const live = (i: DispatchInfo) => !i.completedAt && !i.outcome
  return () => {
    if (busy) return
    const stateOf = new Map<string, 'open' | 'settled'>()
    for (const [pane, id] of lineage.dispatchIdOf ?? []) stateOf.set(id, lineage.dispatchOf?.get(pane) ?? 'open')
    const ids = new Set([...stateOf.keys(), ...tracked])
    if (!ids.size) return
    busy = true
    void (async () => {
      try {
        const now = Date.now()
        const need = [...ids].filter((id) => {
          if (now - (failedAt.get(id) ?? -Infinity) < LINK_RETRY_MS) return false
          const i = infos.get(id)
          return !i || (live(i) && stateOf.get(id) !== 'open')
        }).slice(0, LINK_FETCHES)
        for (const id of need) {
          try {
            const info = dispatchInfo(await run(['orchestration', 'worker-show', '--dispatch', id, '--full'], { timeoutMs: 10_000 }))
            if (info) infos.set(id, info)
            failedAt.delete(id)
          } catch (e) {
            failedAt.set(id, now)
            orca.log(`usage links: worker-show ${id} failed: ${(e as Error).message}`)
          }
        }
        const current = [...ids].map((id) => infos.get(id)).filter((i): i is DispatchInfo => !!i)
        const bindings: Record<string, ReturnType<typeof paneBinding>> = {}
        for (const i of current) if (live(i) && i.paneKey) bindings[i.paneKey] = paneBinding(i.paneKey)
        known ??= readLinks()
        const added = snapshotLinks({ at: new Date(now).toISOString(), dispatches: current, bindings, routes: readRouteLines(), previous: known })
        appendLinks(added)
        if (added.length) analyticsFeed.dirty = true
        known.push(...added)
        tracked = new Set(current.filter(live).map((i) => i.dispatchId))
        for (const id of [...infos.keys()]) if (!ids.has(id)) infos.delete(id)
      } catch (e) {
        orca.log(`usage links failed: ${(e as Error).message}`)
      } finally {
        busy = false
      }
    })()
  }
}

/** One built model serves the requests of a view being opened and clicked through. */
const ANALYTICS_CACHE_MS = 30_000
/** With nothing new recorded, the model is rebuilt anyway after this (its "now" and Settings → Models move on). */
const ANALYTICS_IDLE_MS = 5 * 60_000
/** Task titles: runs asked per request, and how long before a run that gave none is asked again. */
const TITLE_RUNS = 6
const TITLE_RETRY_MS = 10 * 60_000

/**
 * Opens one of the plugin's editor tabs (Usage, Completed goals) in the focused workspace: an editor tab needs a real file in it
 * (see usage-open.ts). With no workspace focused, or one on another machine, nothing opens and `reason` says why.
 */
async function openStubTab(orca: OrcaWorkerApi, name: string, ensure: (root: string) => string, path: string): Promise<{ opened: boolean; reason?: string }> {
  try {
    const ctx = await orca.host.call('workspace.readContext')
    if (!ctx?.workspaceId) return { opened: false, reason: `Focus a workspace first: the ${name} tab opens inside it.` }
    const workspace = (await orca.host.call('workspace.list')).workspaces.find((w) => w.id === ctx.workspaceId)
    if (!workspace) return { opened: false, reason: 'Orca did not list the focused workspace.' }
    if (workspace.hostId && workspace.hostId !== 'local') return { opened: false, reason: 'The focused workspace is on another machine; focus one on this Mac.' }
    ensure(workspace.path)
    await orca.host.call('editor.open', { workspaceId: ctx.workspaceId, path })
    return { opened: true }
  } catch (e) {
    orca.log(`opening the ${name} tab failed: ${(e as Error).message}`)
    return { opened: false, reason: `Could not open the ${name} tab: ${(e as Error).message}` }
  }
}

/**
 * The Usage view's data, on request from the panel or the Usage editor (src/analytics.ts): the
 * usage store's records (90 days), coverage, links, routes.jsonl and Settings → Models, built into
 * one model at most every 30 s.
 */
function startAnalytics(orca: OrcaWorkerApi): void {
  let cache: { at: number; model: AnalyticsModel } | null = null
  let titles: Titles | null = null
  const asked = new Map<string, number>()
  let fetching = false
  const run = orcaRunner(ORCA_BIN)
  // Task titles come from Orca's task records, a run at a time, in the background: a request answers
  // with the titles known so far (worktree names meanwhile) and the next one has the new ones.
  const fetchTitles = (links: LinkRecord[]) => {
    if (fetching || !titles) return
    const now = Date.now()
    const runs = runsMissingTitles(links.filter((l): l is Extract<LinkRecord, { type: 'dispatch' }> => l?.type === 'dispatch'), titles)
      .filter((id) => now - (asked.get(id) ?? -Infinity) > TITLE_RETRY_MS).slice(0, TITLE_RUNS)
    if (!runs.length) return
    fetching = true
    void (async () => {
      let added = false
      for (const id of runs) {
        asked.set(id, Date.now())
        try {
          const found = parseTaskTitles(await run(['orchestration', 'task-list', '--run', id], { timeoutMs: 10_000 }))
          for (const [task, title] of Object.entries(found)) if (titles![task] !== title) { titles![task] = title; added = true }
        } catch (e) {
          orca.log(`task titles of ${id} not read: ${(e as Error).message}`)
        }
      }
      if (added) {
        cache = null
        try { writeTitles(DATA_DIR, titles!) } catch (e) { orca.log(`saving task titles failed: ${(e as Error).message}`) }
      }
    })().finally(() => { fetching = false })
  }
  // The 90 days are read from disk once and kept (the recorder feeds new responses in); the model is
  // rebuilt only when something was added and the last build is 30 s old, or after 5 minutes, and each
  // window's view is computed once per model. On a store of ~123k records (this Mac's 90 days) a build
  // is ~0.35 s and a view under 0.1 s, so no precomputed rollup is kept (see the README's Analytics section).
  let memory: Usage[] | null = null
  let trimmedAt = Date.now()
  const views = new Map<string, AnalyticsView>()
  const model = (): AnalyticsModel => {
    const now = Date.now()
    if (cache && (now - cache.at < ANALYTICS_CACHE_MS || (!analyticsFeed.dirty && now - cache.at < ANALYTICS_IDLE_MS))) return cache.model
    titles ??= readTitles(DATA_DIR)
    if (!memory) {
      memory = readUsage(DATA_DIR, now - RETENTION_MS, Infinity)
      analyticsFeed.sink = (u) => { memory?.push(u) }
    }
    // Records older than the retention leave the kept copy once a day (the store prunes its files on its own).
    if (now - trimmedAt > 86_400_000) { trimmedAt = now; memory = memory.filter((u) => u.end >= now - RETENTION_MS) }
    analyticsFeed.dirty = false
    const links = readLinks()
    const built = buildModel({
      now,
      usage: memory,
      coverage: readCoverage(DATA_DIR),
      links,
      routes: readRouteLines(),
      routing: readSettings(DATA_DIR).settings.routing,
      titles
    })
    cache = { at: now, model: built }
    views.clear()
    fetchTitles(links)
    return built
  }
  const viewOf = (window: AnalyticsWindow): AnalyticsView => {
    const m = model()
    const key = `${window}@${backfillInfo.state}:${backfillInfo.read}`
    let v = views.get(key)
    if (!v) { v = analyticsView(m, window, backfillInfo); if (views.size > 12) views.clear(); views.set(key, v) }
    return v
  }
  orca.panels.handle('analytics.view', (input) => viewOf(analyticsWindow(input?.window)))
  orca.panels.handle('analytics.workstream', (input) => (typeof input?.id === 'string' ? workstreamView(model(), input.id) : null))
  // "Usage ›" in the sidebar: the Usage tab opens in the focused workspace (an editor tab needs a real
  // file in it: see usage-open.ts). With no workspace focused, or one on another machine, nothing opens.
  orca.panels.handle('usage.open', () => openStubTab(orca, 'Usage', ensureUsageStub, USAGE_PATH))
}
