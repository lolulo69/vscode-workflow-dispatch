import * as vscode from 'vscode'
import { WorkspaceRepo } from './gitRepo'
import { pickWorkflow, PickedWorkflow } from './workflowPicker'
import { getYaml } from './workflowCache'
import { parseWorkflowInputs, WorkflowInputSchema } from './workflowSchema'
import { promptForInput } from './inputPrompts'
import { getLastInputs } from './state'

export interface WizardResult {
  workflowFile: string
  workflowName: string
  branch: string
  inputs: Record<string, string>
}

export async function runWizard(ctx: vscode.ExtensionContext, repo: WorkspaceRepo): Promise<WizardResult | undefined> {
  // Step state — preserved across Back navigation.
  let pickedWorkflow: PickedWorkflow | undefined
  let schema: WorkflowInputSchema[] = []
  let inputs: Record<string, string> = {}

  // Linear wizard with a step index. Each step is its own loop iteration.
  // step 0 = workflow picker
  // step 1..schema.length = one prompt per input
  // (branch override lives inside the workflow picker as a top-bar button)
  let step = 0

  while (true) {
    if (step === 0) {
      const r = await pickWorkflow({
        ctx,
        owner: repo.owner,
        repo: repo.repo,
        repoLabel: repo.label,
        initialBranch: pickedWorkflow?.branch ?? repo.branch,
      })
      if (!r.result) return undefined // hidden / cancelled
      pickedWorkflow = r.result
      // Re-fetch schema for the picked workflow
      try {
        const yaml = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Loading workflow inputs…' },
          () => getYaml(repo.owner, repo.repo, r.result!.workflow.path),
        )
        schema = parseWorkflowInputs(yaml)
      } catch (err) {
        vscode.window.showErrorMessage(`Workflow Dispatch: failed to read workflow YAML — ${(err as Error).message}`)
        return undefined
      }
      // Seed inputs from last-used + defaults
      const last = getLastInputs(ctx, repo.owner, repo.repo, pickedWorkflow.filename)
      inputs = {}
      for (const s of schema) {
        const v = last[s.name] ?? s.default
        if (v !== undefined) inputs[s.name] = v
      }
      step = 1
      continue
    }

    const inputIdx = step - 1
    if (inputIdx >= schema.length) {
      // Done — all inputs collected.
      break
    }

    const s = schema[inputIdx]
    const result = await promptForInput(s, {
      owner: repo.owner,
      repo: repo.repo,
      workflowFile: pickedWorkflow!.filename,
      lastInputs: inputs,
      goBack: true,
    })

    if (result.back) {
      step = step - 1
      if (step === 0) {
        // step 0 has no Back button; falling here means we go back to workflow picker re-entry
      }
      continue
    }
    if (result.value === undefined) {
      // Hidden / Esc → cancel the wizard.
      return undefined
    }
    inputs[s.name] = result.value
    step += 1
  }

  if (!pickedWorkflow) return undefined
  if (!pickedWorkflow.branch) {
    vscode.window.showErrorMessage(
      'Workflow Dispatch: no branch selected. Open the workflow picker again and use the branch icon to set a ref.',
    )
    return undefined
  }

  return {
    workflowFile: pickedWorkflow.filename,
    workflowName: pickedWorkflow.workflow.name,
    branch: pickedWorkflow.branch,
    inputs,
  }
}
