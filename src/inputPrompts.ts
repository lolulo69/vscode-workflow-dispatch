import * as vscode from 'vscode'
import { WorkflowInputSchema } from './workflowSchema'
import { getProviderFor, listEnvironmentNames, resolveProvider } from './inputProviders'

export interface PromptContext {
  owner: string
  repo: string
  workflowFile: string
  lastInputs: Record<string, string>
  goBack: boolean
}

export interface PromptResult {
  value?: string
  back?: boolean
}

const BACK = vscode.QuickInputButtons.Back

export async function promptForInput(schema: WorkflowInputSchema, ctx: PromptContext): Promise<PromptResult> {
  switch (schema.type) {
    case 'choice':
      return promptChoice(schema, ctx)
    case 'boolean':
      return promptBoolean(schema, ctx)
    case 'environment':
      return promptEnvironment(schema, ctx)
    case 'number':
      return promptNumber(schema, ctx)
    case 'string':
    default:
      return promptString(schema, ctx)
  }
}

async function promptChoice(schema: WorkflowInputSchema, ctx: PromptContext): Promise<PromptResult> {
  const provided = await maybeProvided(schema, ctx)
  const options = provided ?? schema.options ?? []
  if (options.length === 0) return promptString(schema, ctx)
  return quickPickWithBack({
    options,
    placeHolder: promptHeader(schema),
    title: ctx.goBack ? backableTitle(schema) : promptHeader(schema),
    showBack: ctx.goBack,
    preselect: ctx.lastInputs[schema.name] ?? schema.default,
  })
}

async function promptBoolean(schema: WorkflowInputSchema, ctx: PromptContext): Promise<PromptResult> {
  const preselectRaw = ctx.lastInputs[schema.name] ?? schema.default
  const preselect = preselectRaw ? (truthy(preselectRaw) ? 'true' : 'false') : undefined
  return quickPickWithBack({
    options: ['true', 'false'],
    placeHolder: promptHeader(schema),
    title: ctx.goBack ? backableTitle(schema) : promptHeader(schema),
    showBack: ctx.goBack,
    preselect,
  })
}

async function promptEnvironment(schema: WorkflowInputSchema, ctx: PromptContext): Promise<PromptResult> {
  let envs: string[]
  try {
    envs = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Fetching environments…' },
      () => listEnvironmentNames(ctx.owner, ctx.repo),
    )
  } catch {
    envs = []
  }
  if (envs.length === 0) {
    // Fall back to a string input — no environments declared on the repo.
    return promptString(schema, ctx)
  }
  return quickPickWithBack({
    options: envs,
    placeHolder: promptHeader(schema),
    title: ctx.goBack ? backableTitle(schema) : promptHeader(schema),
    showBack: ctx.goBack,
    preselect: ctx.lastInputs[schema.name] ?? schema.default,
  })
}

async function promptNumber(schema: WorkflowInputSchema, ctx: PromptContext): Promise<PromptResult> {
  return inputBoxWithBack({
    title: ctx.goBack ? backableTitle(schema) : promptHeader(schema),
    prompt: schema.description ?? promptHeader(schema),
    value: ctx.lastInputs[schema.name] ?? schema.default ?? '',
    showBack: ctx.goBack,
    validate: (v) => (v === '' && !schema.required ? undefined : Number.isFinite(Number(v)) ? undefined : 'Must be a number'),
  })
}

async function promptString(schema: WorkflowInputSchema, ctx: PromptContext): Promise<PromptResult> {
  const provided = await maybeProvided(schema, ctx)
  if (provided && provided.length > 0) {
    return quickPickWithBack({
      options: provided,
      placeHolder: promptHeader(schema),
      title: ctx.goBack ? backableTitle(schema) : promptHeader(schema),
      showBack: ctx.goBack,
      preselect: ctx.lastInputs[schema.name] ?? schema.default,
    })
  }
  return inputBoxWithBack({
    title: ctx.goBack ? backableTitle(schema) : promptHeader(schema),
    prompt: schema.description ?? promptHeader(schema),
    value: ctx.lastInputs[schema.name] ?? schema.default ?? '',
    showBack: ctx.goBack,
    validate: (v) => (schema.required && v.trim() === '' ? `${schema.name} is required` : undefined),
  })
}

function promptHeader(s: WorkflowInputSchema): string {
  return `${s.name}${s.required ? ' (required)' : ''}${s.description ? ` — ${s.description}` : ''}`
}

function backableTitle(s: WorkflowInputSchema): string {
  return promptHeader(s)
}

async function maybeProvided(schema: WorkflowInputSchema, ctx: PromptContext): Promise<string[] | undefined> {
  const provider = getProviderFor(ctx.owner, ctx.repo, ctx.workflowFile, schema.name)
  if (!provider) return undefined
  try {
    return await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Fetching options for ${schema.name}…` },
      () => resolveProvider(provider),
    )
  } catch (err) {
    vscode.window.showWarningMessage(
      `Workflow Dispatch: provider for ${schema.name} failed (${(err as Error).message}); falling back.`,
    )
    return undefined
  }
}

interface QuickPickWithBackOpts {
  options: string[]
  placeHolder: string
  title: string
  showBack: boolean
  preselect?: string
}

function quickPickWithBack(opts: QuickPickWithBackOpts): Promise<PromptResult> {
  return new Promise((resolve) => {
    const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { _value: string }>()
    picker.title = opts.title
    picker.placeholder = opts.placeHolder
    picker.ignoreFocusOut = true
    picker.buttons = opts.showBack ? [BACK] : []
    const items = opts.options.map((v) => ({
      label: v + (v === opts.preselect ? '' : ''),
      description: v === opts.preselect ? '(default)' : undefined,
      _value: v,
    }))
    picker.items = items
    if (opts.preselect) {
      const match = items.find((i) => i._value === opts.preselect)
      if (match) picker.activeItems = [match]
    }
    picker.onDidTriggerButton((b) => {
      if (b === BACK) {
        picker.hide()
        resolve({ back: true })
      }
    })
    picker.onDidAccept(() => {
      const item = picker.activeItems[0]
      picker.hide()
      resolve(item ? { value: item._value } : {})
    })
    picker.onDidHide(() => {
      picker.dispose()
      // Resolve with empty if not already resolved (Promise resolves first wins)
      resolve({})
    })
    picker.show()
  })
}

interface InputBoxWithBackOpts {
  title: string
  prompt: string
  value: string
  showBack: boolean
  validate: (v: string) => string | undefined
}

function inputBoxWithBack(opts: InputBoxWithBackOpts): Promise<PromptResult> {
  return new Promise((resolve) => {
    const box = vscode.window.createInputBox()
    box.title = opts.title
    box.prompt = opts.prompt
    box.value = opts.value
    box.ignoreFocusOut = true
    box.buttons = opts.showBack ? [BACK] : []

    const update = (): void => {
      box.validationMessage = opts.validate(box.value)
    }
    update()

    box.onDidChangeValue(update)
    box.onDidTriggerButton((b) => {
      if (b === BACK) {
        box.hide()
        resolve({ back: true })
      }
    })
    box.onDidAccept(() => {
      if (opts.validate(box.value)) return // can't accept while invalid
      const value = box.value
      box.hide()
      resolve({ value })
    })
    box.onDidHide(() => {
      box.dispose()
      resolve({})
    })
    box.show()
  })
}

function truthy(s: string): boolean {
  return s === 'true' || s === '1' || s.toLowerCase() === 'yes'
}
