import * as vscode from 'vscode'

const LAST_INPUTS_KEY = 'lastInputsByRepoWorkflow'
const FAVORITE_WORKFLOWS_KEY = 'favoriteWorkflows'
const RECENT_RUNS_KEY = 'recentRuns'
const RECENT_RUNS_MAX = 10

export interface RunRecord {
  id: string
  repoLabel: string
  owner: string
  repo: string
  branch: string
  workflow: string
  inputs: Record<string, string>
  dispatchedAt: number
  status: 'pending' | 'success' | 'failure' | 'cancelled'
  runUrl?: string
  runId?: number
}

type LastInputsMap = Record<string, Record<string, string>>
type FavoriteMap = Record<string, string>

function repoKey(owner: string, repo: string): string {
  return `${owner}/${repo}`
}

function repoWorkflowKey(owner: string, repo: string, workflow: string): string {
  return `${owner}/${repo}#${workflow}`
}

export function getLastInputs(
  ctx: vscode.ExtensionContext,
  owner: string,
  repo: string,
  workflow: string,
): Record<string, string> {
  const map = ctx.globalState.get<LastInputsMap>(LAST_INPUTS_KEY) ?? {}
  return map[repoWorkflowKey(owner, repo, workflow)] ?? {}
}

export async function setLastInputs(
  ctx: vscode.ExtensionContext,
  owner: string,
  repo: string,
  workflow: string,
  inputs: Record<string, string>,
): Promise<void> {
  const map = { ...(ctx.globalState.get<LastInputsMap>(LAST_INPUTS_KEY) ?? {}) }
  map[repoWorkflowKey(owner, repo, workflow)] = inputs
  await ctx.globalState.update(LAST_INPUTS_KEY, map)
}

export function getFavoriteWorkflow(
  ctx: vscode.ExtensionContext,
  owner: string,
  repo: string,
): string | undefined {
  const map = ctx.globalState.get<FavoriteMap>(FAVORITE_WORKFLOWS_KEY) ?? {}
  return map[repoKey(owner, repo)]
}

export async function setFavoriteWorkflow(
  ctx: vscode.ExtensionContext,
  owner: string,
  repo: string,
  workflow: string | undefined,
): Promise<void> {
  const map = { ...(ctx.globalState.get<FavoriteMap>(FAVORITE_WORKFLOWS_KEY) ?? {}) }
  if (workflow === undefined) {
    delete map[repoKey(owner, repo)]
  } else {
    map[repoKey(owner, repo)] = workflow
  }
  await ctx.globalState.update(FAVORITE_WORKFLOWS_KEY, map)
}

export function getRecentRuns(ctx: vscode.ExtensionContext): RunRecord[] {
  return ctx.globalState.get<RunRecord[]>(RECENT_RUNS_KEY) ?? []
}

export async function addRecentRun(ctx: vscode.ExtensionContext, record: RunRecord): Promise<void> {
  const list = [record, ...getRecentRuns(ctx)].slice(0, RECENT_RUNS_MAX)
  await ctx.globalState.update(RECENT_RUNS_KEY, list)
}

export async function patchRecentRun(
  ctx: vscode.ExtensionContext,
  id: string,
  patch: Partial<RunRecord>,
): Promise<void> {
  const list = getRecentRuns(ctx)
  const idx = list.findIndex((r) => r.id === id)
  if (idx === -1) return
  list[idx] = { ...list[idx], ...patch }
  await ctx.globalState.update(RECENT_RUNS_KEY, list)
}
