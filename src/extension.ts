import * as vscode from 'vscode'
import { pickRepo, listWorkspaceRepos, WorkspaceRepo } from './gitRepo'
import { dispatchWorkflow } from './github'
import { addRecentRun, getRecentRuns, RunRecord, setLastInputs, getLastInputs } from './state'
import { initStatusBar, track } from './runTracker'
import { runWizard } from './wizard'
import { getYaml } from './workflowCache'
import { parseWorkflowInputs } from './workflowSchema'
import { promptForInput } from './inputPrompts'

export function activate(context: vscode.ExtensionContext): void {
  initStatusBar(context)
  context.subscriptions.push(
    vscode.commands.registerCommand('workflowDispatch.run', () => runDispatch(context)),
    vscode.commands.registerCommand('workflowDispatch.runAcrossRepos', () => runAcrossRepos(context)),
    vscode.commands.registerCommand('workflowDispatch.recentRuns', () => recentRuns(context)),
  )
}

export function deactivate(): void {}

async function runDispatch(ctx: vscode.ExtensionContext): Promise<void> {
  let repo: WorkspaceRepo | undefined
  try {
    repo = await pickRepo()
  } catch (err) {
    vscode.window.showErrorMessage(`Workflow Dispatch: failed to read git repo — ${errorMessage(err)}`)
    return
  }
  if (!repo) return

  const wizard = await runWizard(ctx, repo)
  if (!wizard) return

  const branch = wizard.branch
  if (branch === 'main' || branch === 'master') {
    const choice = await vscode.window.showWarningMessage(
      `Dispatch from ${branch}?`,
      { modal: true, detail: `${repo.label} → ${wizard.workflowName}` },
      'Yes, dispatch',
    )
    if (choice !== 'Yes, dispatch') return
  }

  if (needsConfirmation(wizard.inputs)) {
    const detail = renderInputs(wizard.inputs)
    const choice = await vscode.window.showWarningMessage(
      `Dispatch ${wizard.workflowName}?`,
      { modal: true, detail: `${repo.label} @ ${branch}\n${detail}` },
      'Yes, dispatch',
    )
    if (choice !== 'Yes, dispatch') return
  }

  const dispatchedAt = Date.now()
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Dispatching ${wizard.workflowName}…` },
      () => dispatchWorkflow(repo!.owner, repo!.repo, wizard.workflowFile, branch, wizard.inputs),
    )
  } catch (err) {
    vscode.window.showErrorMessage(`Workflow Dispatch: dispatch failed — ${errorMessage(err)}`)
    return
  }

  await setLastInputs(ctx, repo.owner, repo.repo, wizard.workflowFile, wizard.inputs)

  const record: RunRecord = {
    id: `${dispatchedAt}-${repo.owner}-${repo.repo}-${wizard.workflowFile}`,
    repoLabel: repo.label,
    owner: repo.owner,
    repo: repo.repo,
    branch,
    workflow: wizard.workflowFile,
    inputs: wizard.inputs,
    dispatchedAt,
    status: 'pending',
  }
  await addRecentRun(ctx, record)

  track({
    ctx,
    recordId: record.id,
    owner: repo.owner,
    repo: repo.repo,
    repoLabel: repo.label,
    workflowFile: wizard.workflowFile,
    ref: branch,
    summary: shortSummary(wizard.workflowName, wizard.inputs),
    dispatchedAt,
  })
}

interface RepoBatchEntry {
  repo: WorkspaceRepo
  branch: string
}

async function runAcrossRepos(ctx: vscode.ExtensionContext): Promise<void> {
  let repos: WorkspaceRepo[]
  try {
    repos = await listWorkspaceRepos()
  } catch (err) {
    vscode.window.showErrorMessage(`Workflow Dispatch: failed to read git repos — ${errorMessage(err)}`)
    return
  }
  if (repos.length === 0) {
    vscode.window.showErrorMessage('Workflow Dispatch: no GitHub repos in the current workspace.')
    return
  }
  if (repos.length === 1) {
    const choice = await vscode.window.showInformationMessage(
      'Only one GitHub repo in this workspace. Use the rocket button (Workflow Dispatch: Run…) for single-repo dispatch.',
      'Run single dispatch',
    )
    if (choice === 'Run single dispatch') void vscode.commands.executeCommand('workflowDispatch.run')
    return
  }

  const workflowFile = await vscode.window.showInputBox({
    prompt: 'Workflow filename to dispatch on every selected repo (e.g. deploy.yml)',
    placeHolder: 'deploy.yml',
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() === '' ? 'Required' : undefined),
  })
  if (!workflowFile) return
  const file = workflowFile.trim()

  let referenceSchema: ReturnType<typeof parseWorkflowInputs> | undefined
  const validRepos: WorkspaceRepo[] = []
  const errors: string[] = []
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Checking ${file} on ${repos.length} repos…` },
    async () => {
      for (const r of repos) {
        try {
          const yaml = await getYaml(r.owner, r.repo, `.github/workflows/${file}`)
          const schema = parseWorkflowInputs(yaml)
          if (!referenceSchema) {
            referenceSchema = schema
            validRepos.push(r)
          } else if (!schemasMatch(schema, referenceSchema)) {
            errors.push(`${r.label}: input schema differs from ${validRepos[0].label}`)
          } else {
            validRepos.push(r)
          }
        } catch (err) {
          errors.push(`${r.label}: ${(err as Error).message}`)
        }
      }
    },
  )

  if (validRepos.length < 2 || !referenceSchema) {
    vscode.window.showErrorMessage(
      `Workflow Dispatch: batch needs at least 2 repos with matching ${file}. ${errors.length ? `Issues: ${errors.join('; ')}` : ''}`,
    )
    return
  }
  if (errors.length > 0) {
    const cont = await vscode.window.showWarningMessage(
      `${errors.length} repo(s) skipped: ${errors.join('; ')}`,
      { modal: false },
      'Continue with the rest',
    )
    if (cont !== 'Continue with the rest') return
  }

  const selection = await pickReposWithBranches(validRepos)
  if (!selection || selection.length === 0) return

  const last = getLastInputs(ctx, validRepos[0].owner, validRepos[0].repo, file)
  const inputs: Record<string, string> = {}
  for (const s of referenceSchema) {
    const result = await promptForInput(s, {
      owner: validRepos[0].owner,
      repo: validRepos[0].repo,
      workflowFile: file,
      lastInputs: { ...last, ...inputs },
      goBack: false,
    })
    if (result.value === undefined) return
    inputs[s.name] = result.value
  }

  if (needsConfirmation(inputs)) {
    const detail = `${selection.length} repos\n${renderInputs(inputs)}\n\n${selection.map((s) => `• ${s.repo.label} @ ${s.branch}`).join('\n')}`
    const choice = await vscode.window.showWarningMessage(
      `Dispatch ${file} on ${selection.length} repos?`,
      { modal: true, detail },
      'Yes, dispatch',
    )
    if (choice !== 'Yes, dispatch') return
  }

  const dispatchedAt = Date.now()
  const results = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Dispatching ${file} on ${selection.length} repos…` },
    () =>
      Promise.allSettled(
        selection.map(async ({ repo, branch }) => {
          await dispatchWorkflow(repo.owner, repo.repo, file, branch, inputs)
          return { repo, branch }
        }),
      ),
  )

  const fulfilled: { repo: WorkspaceRepo; branch: string }[] = []
  const failed: { repo: WorkspaceRepo; branch: string; err: string }[] = []
  results.forEach((res, i) => {
    if (res.status === 'fulfilled') fulfilled.push(res.value)
    else failed.push({ ...selection[i], err: errorMessage(res.reason) })
  })

  for (const { repo, branch } of fulfilled) {
    await setLastInputs(ctx, repo.owner, repo.repo, file, inputs)
    const record: RunRecord = {
      id: `${dispatchedAt}-${repo.owner}-${repo.repo}-${file}`,
      repoLabel: repo.label,
      owner: repo.owner,
      repo: repo.repo,
      branch,
      workflow: file,
      inputs,
      dispatchedAt,
      status: 'pending',
    }
    await addRecentRun(ctx, record)
    track({
      ctx,
      recordId: record.id,
      owner: repo.owner,
      repo: repo.repo,
      repoLabel: repo.label,
      workflowFile: file,
      ref: branch,
      summary: shortSummary(file, inputs),
      dispatchedAt,
    })
  }

  const summary = `Workflow Dispatch batch: ${fulfilled.length} dispatched${failed.length ? `, ${failed.length} failed` : ''} → ${file}`
  if (failed.length === 0) {
    void vscode.window
      .showInformationMessage(summary, 'Open recent runs')
      .then((c) => c === 'Open recent runs' && vscode.commands.executeCommand('workflowDispatch.recentRuns'))
  } else {
    const detail = failed.map((f) => `• ${f.repo.label} @ ${f.branch}: ${f.err}`).join('\n')
    void vscode.window
      .showErrorMessage(`${summary}\n${detail}`, 'Open recent runs')
      .then((c) => c === 'Open recent runs' && vscode.commands.executeCommand('workflowDispatch.recentRuns'))
  }
}

interface RepoQuickPickItem extends vscode.QuickPickItem {
  repo: WorkspaceRepo
  branch: string
}

async function pickReposWithBranches(repos: WorkspaceRepo[]): Promise<RepoBatchEntry[] | undefined> {
  return new Promise((resolve) => {
    const picker = vscode.window.createQuickPick<RepoQuickPickItem>()
    picker.canSelectMany = true
    picker.title = 'Pick repos to dispatch on'
    picker.placeholder = 'Uncheck to skip; click the edit icon to override branch; Enter to confirm'
    picker.ignoreFocusOut = true

    const makeItem = (repo: WorkspaceRepo, branch: string): RepoQuickPickItem => ({
      label: `$(repo) ${repo.label}`,
      description: `branch: ${branch}`,
      repo,
      branch,
      buttons: [{ iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Override branch' }],
    })

    const initialItems = repos.map((r) => makeItem(r, r.branch ?? 'main'))
    picker.items = initialItems
    picker.selectedItems = initialItems

    picker.onDidTriggerItemButton(async ({ item }) => {
      const newBranch = await vscode.window.showInputBox({
        prompt: `Branch or tag for ${item.repo.label}`,
        value: item.branch,
        ignoreFocusOut: true,
      })
      if (newBranch === undefined) return
      const trimmed = newBranch.trim()
      if (trimmed === '') return
      const selectedLabels = new Set(picker.selectedItems.map((it) => it.repo.label))
      const newItems = picker.items.map((it) =>
        it.repo.label === item.repo.label ? makeItem(it.repo, trimmed) : it,
      )
      picker.items = newItems
      picker.selectedItems = newItems.filter((it) => selectedLabels.has(it.repo.label))
    })

    picker.onDidAccept(() => {
      const result = picker.selectedItems.map((it) => ({ repo: it.repo, branch: it.branch }))
      picker.hide()
      resolve(result)
    })

    picker.onDidHide(() => {
      picker.dispose()
      resolve(undefined)
    })

    picker.show()
  })
}

function schemasMatch(
  a: ReturnType<typeof parseWorkflowInputs>,
  b: ReturnType<typeof parseWorkflowInputs>,
): boolean {
  if (a.length !== b.length) return false
  const byName = new Map(b.map((i) => [i.name, i]))
  for (const ai of a) {
    const bi = byName.get(ai.name)
    if (!bi) return false
    if (ai.type !== bi.type || ai.required !== bi.required) return false
  }
  return true
}

function needsConfirmation(inputs: Record<string, string>): boolean {
  const rules =
    vscode.workspace
      .getConfiguration('workflowDispatch')
      .get<{ input: string; value: string }[]>('confirmInputs') ?? []
  return rules.some(
    (r) =>
      inputs[r.input] !== undefined && inputs[r.input].toLowerCase() === r.value.toLowerCase(),
  )
}

function renderInputs(inputs: Record<string, string>): string {
  return Object.entries(inputs)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ')
}

function shortSummary(workflowName: string, inputs: Record<string, string>): string {
  const entries = Object.entries(inputs)
  if (entries.length === 0) return workflowName
  const first = entries[0]
  return `${workflowName} (${first[0]}=${first[1]}${entries.length > 1 ? `, +${entries.length - 1}` : ''})`
}

async function recentRuns(ctx: vscode.ExtensionContext): Promise<void> {
  const list = getRecentRuns(ctx)
  if (list.length === 0) {
    vscode.window.showInformationMessage('Workflow Dispatch: no recent runs yet.')
    return
  }
  const items = list.map((r) => ({
    label: `${statusIcon(r.status)} ${r.workflow}`,
    description: `${r.repoLabel} @ ${r.branch}`,
    detail: `${formatRelative(r.dispatchedAt)} — ${r.status}${
      Object.keys(r.inputs).length ? ` · ${renderInputs(r.inputs)}` : ''
    }${r.runUrl ? '' : ' (no run url yet)'}`,
    record: r,
  }))
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Recent dispatches (click to open run)',
  })
  if (!picked) return
  if (picked.record.runUrl) {
    void vscode.env.openExternal(vscode.Uri.parse(picked.record.runUrl))
  } else {
    vscode.window.showInformationMessage('No run URL recorded for this dispatch yet — try again in a moment.')
  }
}

function statusIcon(s: RunRecord['status']): string {
  switch (s) {
    case 'success':
      return '$(check)'
    case 'failure':
      return '$(error)'
    case 'cancelled':
      return '$(circle-slash)'
    case 'pending':
    default:
      return '$(sync~spin)'
  }
}

function formatRelative(ts: number): string {
  const diff = Date.now() - ts
  const m = Math.floor(diff / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return `${d}d ago`
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
