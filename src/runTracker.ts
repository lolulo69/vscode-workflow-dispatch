import * as vscode from 'vscode'
import { findLatestDispatch, getRun, RunConclusion, RunStatus, WorkflowRun, workflowRunsUrl } from './github'
import { patchRecentRun } from './state'

const FIND_INTERVAL_MS = 1_500
const FIND_TIMEOUT_MS = 15_000
const POLL_INTERVAL_MS = 10_000
const SUCCESS_LINGER_MS = 30_000

export interface TrackInput {
  ctx: vscode.ExtensionContext
  recordId: string
  owner: string
  repo: string
  repoLabel: string
  workflowFile: string
  ref: string
  summary: string // short label for status bar (e.g. workflow name or `key=value`)
  dispatchedAt: number
}

interface Tracker {
  id: number
  cancelled: boolean
  summary: string
  ref: string
  repoLabel: string
  fallbackUrl: string
  runStatus: RunStatus | 'finding' | 'not_found'
  conclusion: RunConclusion | undefined
  runUrl: string
  done: boolean
}

let statusBar: vscode.StatusBarItem | undefined
const tracked = new Set<Tracker>()
let trackerCounter = 0
let lingerTimer: ReturnType<typeof setTimeout> | null = null

export function initStatusBar(ctx: vscode.ExtensionContext): void {
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  ctx.subscriptions.push(statusBar)
  ctx.subscriptions.push(
    vscode.commands.registerCommand('workflowDispatch.openCurrentRun', () => {
      const url = (statusBar as (vscode.StatusBarItem & { _runUrl?: string }) | undefined)?._runUrl
      if (url) void vscode.env.openExternal(vscode.Uri.parse(url))
    }),
  )
}

export function track(input: TrackInput): void {
  if (tracked.size > 0 && [...tracked].every((t) => t.done)) {
    tracked.clear()
  }
  if (lingerTimer) {
    clearTimeout(lingerTimer)
    lingerTimer = null
  }

  const fallbackUrl = workflowRunsUrl(input.owner, input.repo, input.workflowFile)
  const tracker: Tracker = {
    id: ++trackerCounter,
    cancelled: false,
    summary: input.summary,
    ref: input.ref,
    repoLabel: input.repoLabel,
    fallbackUrl,
    runStatus: 'finding',
    conclusion: undefined,
    runUrl: fallbackUrl,
    done: false,
  }
  tracked.add(tracker)
  render()
  void runTracker(tracker, input)
}

async function runTracker(tracker: Tracker, input: TrackInput): Promise<void> {
  const run = await waitForRun(input, tracker)
  if (tracker.cancelled) return

  if (!run) {
    tracker.runStatus = 'not_found'
    tracker.done = true
    render()
    void vscode.window
      .showWarningMessage(
        `Workflow Dispatch: dispatched ${input.summary} on ${input.repoLabel} but couldn't locate the run. Open the Actions tab to verify.`,
        'Open Actions',
      )
      .then((c) => c === 'Open Actions' && vscode.env.openExternal(vscode.Uri.parse(tracker.fallbackUrl)))
    scheduleLingerIfAllDone()
    return
  }

  await patchRecentRun(input.ctx, input.recordId, { runId: run.id, runUrl: run.html_url })
  await pollRun(tracker, input, run)
  scheduleLingerIfAllDone()
}

async function waitForRun(input: TrackInput, tracker: Tracker): Promise<WorkflowRun | undefined> {
  const deadline = Date.now() + FIND_TIMEOUT_MS
  while (!tracker.cancelled && Date.now() < deadline) {
    try {
      const found = await findLatestDispatch(
        input.owner,
        input.repo,
        input.workflowFile,
        input.ref,
        input.dispatchedAt,
      )
      if (found) return found
    } catch {
      // retry until deadline
    }
    await sleep(FIND_INTERVAL_MS)
  }
  return undefined
}

async function pollRun(tracker: Tracker, input: TrackInput, initial: WorkflowRun): Promise<void> {
  let run = initial
  tracker.runStatus = run.status
  tracker.conclusion = run.conclusion
  tracker.runUrl = run.html_url
  render()

  while (!tracker.cancelled && run.status !== 'completed') {
    await sleep(POLL_INTERVAL_MS)
    if (tracker.cancelled) return
    try {
      run = await getRun(input.owner, input.repo, run.id)
    } catch {
      continue
    }
    tracker.runStatus = run.status
    tracker.conclusion = run.conclusion
    tracker.runUrl = run.html_url
    render()
  }

  if (tracker.cancelled) return

  await patchRecentRun(input.ctx, input.recordId, { status: mapConclusionToRecord(run.conclusion) })
  tracker.done = true
  render()

  if (run.conclusion === 'success') {
    void vscode.window
      .showInformationMessage(`Workflow Dispatch: ${input.summary} on ${input.repoLabel} succeeded`, 'Open run')
      .then((c) => c === 'Open run' && vscode.env.openExternal(vscode.Uri.parse(run.html_url)))
  } else {
    void vscode.window
      .showErrorMessage(
        `Workflow Dispatch: ${input.summary} on ${input.repoLabel} ${run.conclusion ?? 'finished with no conclusion'}`,
        'Open run',
      )
      .then((c) => c === 'Open run' && vscode.env.openExternal(vscode.Uri.parse(run.html_url)))
  }
}

function scheduleLingerIfAllDone(): void {
  const all = [...tracked]
  if (all.length === 0) return
  if (!all.every((t) => t.done)) return

  const anyFailed = all.some((t) => t.conclusion !== 'success')
  if (anyFailed) return

  if (lingerTimer) clearTimeout(lingerTimer)
  lingerTimer = setTimeout(() => {
    tracked.clear()
    lingerTimer = null
    render()
  }, SUCCESS_LINGER_MS)
}

function render(): void {
  if (!statusBar) return
  const all = [...tracked]

  if (all.length === 0) {
    statusBar.hide()
    statusBar.backgroundColor = undefined
    setRunUrl(undefined)
    return
  }

  if (all.length === 1) {
    const t = all[0]
    const view = renderSingle(t)
    statusBar.text = view.text
    statusBar.tooltip = view.tooltip
    statusBar.backgroundColor = view.error
      ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : undefined
    setRunUrl(t.runUrl)
    statusBar.command = { command: 'workflowDispatch.openCurrentRun', title: 'Open run', arguments: [] }
    statusBar.show()
    return
  }

  const running = all.filter((t) => !t.done).length
  const done = all.filter((t) => t.done && t.conclusion === 'success').length
  const failed = all.filter((t) => t.done && t.conclusion !== 'success').length
  const allDone = running === 0
  const icon = !allDone ? '$(sync~spin)' : failed > 0 ? '$(error)' : '$(check)'

  statusBar.text = `${icon} WD: ${running} running · ${done} done · ${failed} failed`
  statusBar.tooltip = all.map((t) => `${t.repoLabel} @ ${t.ref} · ${t.summary}: ${describe(t)}`).join('\n')
  statusBar.backgroundColor =
    allDone && failed > 0 ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined
  setRunUrl(undefined)
  statusBar.command = { command: 'workflowDispatch.recentRuns', title: 'Open recent runs', arguments: [] }
  statusBar.show()
}

function renderSingle(t: Tracker): { text: string; tooltip: string; error: boolean } {
  const tooltipBase = `${t.repoLabel} @ ${t.ref} · ${t.summary}`
  if (t.runStatus === 'finding') {
    return {
      text: `$(clock) WD: queued — ${t.summary}`,
      tooltip: `${tooltipBase}\nLooking up run…`,
      error: false,
    }
  }
  if (t.runStatus === 'not_found') {
    return {
      text: `$(question) WD: dispatched — ${t.summary}`,
      tooltip: `${tooltipBase}\nRun didn't appear in time. Click to open the Actions tab.`,
      error: false,
    }
  }
  if (t.runStatus === 'completed') {
    if (t.conclusion === 'success') {
      return {
        text: `$(check) WD: success — ${t.summary}`,
        tooltip: `${tooltipBase}\nSucceeded`,
        error: false,
      }
    }
    return {
      text: `$(error) WD: ${t.conclusion ?? 'failed'} — ${t.summary}`,
      tooltip: `${tooltipBase}\n${t.conclusion ?? 'no conclusion'}`,
      error: true,
    }
  }
  if (t.runStatus === 'in_progress') {
    return {
      text: `$(sync~spin) WD: running — ${t.summary}`,
      tooltip: `${tooltipBase}\nRunning`,
      error: false,
    }
  }
  return {
    text: `$(clock) WD: ${humanizeStatus(t.runStatus)} — ${t.summary}`,
    tooltip: `${tooltipBase}\n${t.runStatus}`,
    error: false,
  }
}

function describe(t: Tracker): string {
  if (t.runStatus === 'finding') return 'looking up run'
  if (t.runStatus === 'not_found') return 'run not found'
  if (t.runStatus === 'completed') return t.conclusion ?? 'finished'
  return humanizeStatus(t.runStatus)
}

function humanizeStatus(s: RunStatus): string {
  switch (s) {
    case 'queued':
    case 'pending':
    case 'requested':
      return 'queued'
    case 'waiting':
      return 'waiting'
    case 'in_progress':
      return 'running'
    case 'completed':
      return 'done'
    default:
      return s
  }
}

function mapConclusionToRecord(c: RunConclusion): 'success' | 'failure' | 'cancelled' {
  if (c === 'success') return 'success'
  if (c === 'cancelled') return 'cancelled'
  return 'failure'
}

function setRunUrl(url: string | undefined): void {
  if (!statusBar) return
  ;(statusBar as vscode.StatusBarItem & { _runUrl?: string })._runUrl = url
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
