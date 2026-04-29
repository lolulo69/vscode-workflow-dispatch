import * as vscode from 'vscode'

const GITHUB_API = 'https://api.github.com'

interface GitHubContentEntry {
  name: string
  type: 'file' | 'dir' | 'symlink' | 'submodule'
}

interface GitHubFileContent {
  name: string
  path: string
  type: 'file'
  encoding: 'base64'
  content: string
}

async function getToken(): Promise<string> {
  const session = await vscode.authentication.getSession('github', ['repo', 'workflow'], { createIfNone: true })
  return session.accessToken
}

async function gh<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T | undefined> {
  const token = await getToken()
  const res = await fetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

  if (res.status === 204) return undefined
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`GitHub ${method} ${path} → ${res.status} ${res.statusText}${text ? `: ${truncate(text, 400)}` : ''}`)
  }
  return (await res.json()) as T
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`
}

// --- Workflows ---

export interface WorkflowSummary {
  id: number
  name: string
  path: string // ".github/workflows/deploy.yml"
  state: string
}

interface WorkflowsListResponse {
  workflows: WorkflowSummary[]
}

export async function listWorkflows(owner: string, repo: string): Promise<WorkflowSummary[]> {
  const data = await gh<WorkflowsListResponse>('GET', `/repos/${owner}/${repo}/actions/workflows?per_page=100`)
  return data?.workflows ?? []
}

export async function getWorkflowYaml(owner: string, repo: string, path: string, ref?: string): Promise<string> {
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : ''
  const data = await gh<GitHubFileContent>('GET', `/repos/${owner}/${repo}/contents/${path}${query}`)
  if (!data || data.type !== 'file' || data.encoding !== 'base64') {
    throw new Error(`Workflow file at ${path} is not a base64 file`)
  }
  return Buffer.from(data.content, 'base64').toString('utf-8')
}

export async function dispatchWorkflow(
  owner: string,
  repo: string,
  workflowFile: string,
  ref: string,
  inputs: Record<string, string>,
): Promise<void> {
  await gh('POST', `/repos/${owner}/${repo}/actions/workflows/${workflowFile}/dispatches`, {
    ref,
    inputs,
  })
}

export function workflowRunsUrl(owner: string, repo: string, workflowFile: string): string {
  return `https://github.com/${owner}/${repo}/actions/workflows/${workflowFile}`
}

// --- Environments ---

export interface RepoEnvironment {
  id: number
  name: string
}

interface EnvironmentsListResponse {
  environments: RepoEnvironment[]
}

export async function listRepoEnvironments(owner: string, repo: string): Promise<RepoEnvironment[]> {
  const data = await gh<EnvironmentsListResponse>('GET', `/repos/${owner}/${repo}/environments`)
  return data?.environments ?? []
}

// --- Generic contents (used by inputProviders) ---

export async function listRepoContents(
  owner: string,
  repo: string,
  path: string,
): Promise<GitHubContentEntry[]> {
  const data = await gh<GitHubContentEntry[]>('GET', `/repos/${owner}/${repo}/contents/${path}`)
  return data ?? []
}

// --- Workflow runs ---

export type RunStatus = 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending'
export type RunConclusion =
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | 'neutral'
  | 'startup_failure'
  | 'stale'
  | null

export interface WorkflowRun {
  id: number
  html_url: string
  status: RunStatus
  conclusion: RunConclusion
  created_at: string
  head_branch: string | null
  event: string
}

interface RunsListResponse {
  workflow_runs: WorkflowRun[]
}

export async function findLatestDispatch(
  owner: string,
  repo: string,
  workflowFile: string,
  ref: string,
  sinceMs: number,
): Promise<WorkflowRun | undefined> {
  const params = new URLSearchParams({
    event: 'workflow_dispatch',
    branch: ref,
    per_page: '5',
  })
  const data = await gh<RunsListResponse>(
    'GET',
    `/repos/${owner}/${repo}/actions/workflows/${workflowFile}/runs?${params.toString()}`,
  )
  if (!data?.workflow_runs?.length) return undefined
  const cutoff = sinceMs - 5_000
  return data.workflow_runs.find((r) => new Date(r.created_at).getTime() >= cutoff)
}

export async function getRun(owner: string, repo: string, runId: number): Promise<WorkflowRun> {
  const run = await gh<WorkflowRun>('GET', `/repos/${owner}/${repo}/actions/runs/${runId}`)
  if (!run) throw new Error(`Run ${runId} not found`)
  return run
}
