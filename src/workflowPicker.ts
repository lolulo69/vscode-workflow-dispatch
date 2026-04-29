import * as vscode from 'vscode'
import { WorkflowSummary } from './github'
import { getWorkflows, getYaml } from './workflowCache'
import { hasWorkflowDispatch } from './workflowSchema'
import { getFavoriteWorkflow, setFavoriteWorkflow } from './state'

export interface PickedWorkflow {
  workflow: WorkflowSummary // path is the full ".github/workflows/<file>"
  filename: string // just the basename, used as workflow_id in dispatches
  branch: string | undefined
  isFavorite: boolean
}

interface WorkflowQuickPickItem extends vscode.QuickPickItem {
  workflow: WorkflowSummary
  filename: string
}

const STAR = new vscode.ThemeIcon('star-full')
const STAR_EMPTY = new vscode.ThemeIcon('star')
const EDIT_BRANCH = new vscode.ThemeIcon('git-branch')

export interface PickWorkflowOptions {
  ctx: vscode.ExtensionContext
  owner: string
  repo: string
  repoLabel: string
  initialBranch: string | undefined
  goBack?: boolean // adds a Back button to the picker
}

interface PickWorkflowResult {
  result?: PickedWorkflow
  back?: boolean
}

export async function pickWorkflow(opts: PickWorkflowOptions): Promise<PickWorkflowResult> {
  const allowed = workflowsAllowedFor(opts.owner, opts.repo)
  let workflows: WorkflowSummary[]
  try {
    workflows = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Workflow Dispatch: loading workflows…' },
      () => getWorkflows(opts.owner, opts.repo),
    )
  } catch (err) {
    vscode.window.showErrorMessage(`Workflow Dispatch: failed to list workflows — ${(err as Error).message}`)
    return {}
  }

  let candidates = workflows.filter((w) => w.state === 'active' && w.path.includes('.github/workflows/'))
  if (allowed && allowed.length > 0) {
    candidates = candidates.filter((w) => allowed.includes(basename(w.path)))
  }
  if (candidates.length === 0) {
    vscode.window.showErrorMessage(`Workflow Dispatch: no workflows found in ${opts.repoLabel}.`)
    return {}
  }

  // Filter to those with `workflow_dispatch:`. Fetch each YAML (cached).
  const dispatchable = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Workflow Dispatch: checking dispatch triggers…' },
    async () => {
      const results: WorkflowSummary[] = []
      await Promise.all(
        candidates.map(async (w) => {
          try {
            const yaml = await getYaml(opts.owner, opts.repo, w.path)
            if (hasWorkflowDispatch(yaml)) results.push(w)
          } catch {
            // ignore individual fetch failures
          }
        }),
      )
      return results
    },
  )

  if (dispatchable.length === 0) {
    vscode.window.showErrorMessage(
      `Workflow Dispatch: ${opts.repoLabel} has no workflows with a \`workflow_dispatch:\` trigger.`,
    )
    return {}
  }

  const favorite = getFavoriteWorkflow(opts.ctx, opts.owner, opts.repo)
  const sorted = [...dispatchable].sort((a, b) => {
    const aFav = basename(a.path) === favorite ? 0 : 1
    const bFav = basename(b.path) === favorite ? 0 : 1
    if (aFav !== bFav) return aFav - bFav
    return a.name.localeCompare(b.name)
  })

  return new Promise<PickWorkflowResult>((resolve) => {
    let branch = opts.initialBranch ?? ''

    const editBranchBtn: vscode.QuickInputButton = { iconPath: EDIT_BRANCH, tooltip: 'Override branch / ref' }
    const backBtn = vscode.QuickInputButtons.Back

    const picker = vscode.window.createQuickPick<WorkflowQuickPickItem>()
    picker.matchOnDescription = true
    picker.ignoreFocusOut = true
    picker.placeholder = 'Pick a workflow to dispatch'
    picker.buttons = opts.goBack ? [backBtn, editBranchBtn] : [editBranchBtn]

    const refreshTitle = (): void => {
      picker.title = `Dispatch on ${opts.repoLabel} @ ${branch || '(no branch)'}`
    }

    const refreshItems = (): void => {
      picker.items = sorted.map<WorkflowQuickPickItem>((w) => {
        const filename = basename(w.path)
        const isFav = filename === favorite
        const label = `${isFav ? '★ ' : ''}${w.name}`
        return {
          label,
          description: filename,
          workflow: w,
          filename,
          buttons: [{ iconPath: isFav ? STAR : STAR_EMPTY, tooltip: isFav ? 'Unfavorite' : 'Set as favorite' }],
        }
      })
    }

    refreshTitle()
    refreshItems()

    picker.onDidTriggerButton(async (button) => {
      if (button === backBtn) {
        picker.hide()
        resolve({ back: true })
        return
      }
      if (button === editBranchBtn) {
        const newBranch = await vscode.window.showInputBox({
          prompt: `Branch or tag for ${opts.repoLabel}`,
          value: branch,
          placeHolder: 'Leave empty to keep the current value',
          ignoreFocusOut: true,
        })
        if (newBranch === undefined) return
        const trimmed = newBranch.trim()
        if (trimmed === '') return
        branch = trimmed
        refreshTitle()
      }
    })

    picker.onDidTriggerItemButton(async ({ item }) => {
      const isFav = getFavoriteWorkflow(opts.ctx, opts.owner, opts.repo) === item.filename
      await setFavoriteWorkflow(opts.ctx, opts.owner, opts.repo, isFav ? undefined : item.filename)
      // Re-render with the new favorite at top
      const newFavorite = getFavoriteWorkflow(opts.ctx, opts.owner, opts.repo)
      sorted.sort((a, b) => {
        const aFav = basename(a.path) === newFavorite ? 0 : 1
        const bFav = basename(b.path) === newFavorite ? 0 : 1
        if (aFav !== bFav) return aFav - bFav
        return a.name.localeCompare(b.name)
      })
      refreshItems()
    })

    picker.onDidAccept(() => {
      const item = picker.activeItems[0]
      if (!item) return
      const newFavorite = getFavoriteWorkflow(opts.ctx, opts.owner, opts.repo)
      const result: PickedWorkflow = {
        workflow: item.workflow,
        filename: item.filename,
        branch: branch || undefined,
        isFavorite: newFavorite === item.filename,
      }
      picker.hide()
      resolve({ result })
    })

    picker.onDidHide(() => {
      picker.dispose()
      resolve({})
    })

    picker.show()
  })
}

function workflowsAllowedFor(owner: string, repo: string): string[] | undefined {
  const map = vscode.workspace.getConfiguration('workflowDispatch').get<Record<string, string[]>>('workflows') ?? {}
  return map[`${owner}/${repo}`]
}

function basename(p: string): string {
  const i = p.lastIndexOf('/')
  return i >= 0 ? p.slice(i + 1) : p
}
