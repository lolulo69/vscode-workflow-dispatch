import { listWorkflows, getWorkflowYaml, WorkflowSummary } from './github'

const WORKFLOWS_TTL_MS = 60_000
const YAML_TTL_MS = 5 * 60_000

interface WorkflowsCacheEntry {
  list: WorkflowSummary[]
  fetchedAt: number
}

interface YamlCacheEntry {
  yaml: string
  fetchedAt: number
}

const workflowsCache = new Map<string, WorkflowsCacheEntry>()
const yamlCache = new Map<string, YamlCacheEntry>()
const workflowsInflight = new Map<string, Promise<WorkflowSummary[]>>()
const yamlInflight = new Map<string, Promise<string>>()

function workflowsKey(owner: string, repo: string): string {
  return `${owner}/${repo}`
}

function yamlKey(owner: string, repo: string, path: string, ref: string | undefined): string {
  return `${owner}/${repo}@${ref ?? '_default'}/${path}`
}

export async function getWorkflows(owner: string, repo: string): Promise<WorkflowSummary[]> {
  const key = workflowsKey(owner, repo)
  const cached = workflowsCache.get(key)
  if (cached && Date.now() - cached.fetchedAt < WORKFLOWS_TTL_MS) return cached.list
  const inflight = workflowsInflight.get(key)
  if (inflight) return inflight

  const p = listWorkflows(owner, repo)
    .then((list) => {
      workflowsCache.set(key, { list, fetchedAt: Date.now() })
      return list
    })
    .finally(() => {
      workflowsInflight.delete(key)
    })
  workflowsInflight.set(key, p)
  return p
}

export async function getYaml(
  owner: string,
  repo: string,
  path: string,
  ref?: string,
): Promise<string> {
  const key = yamlKey(owner, repo, path, ref)
  const cached = yamlCache.get(key)
  if (cached && Date.now() - cached.fetchedAt < YAML_TTL_MS) return cached.yaml
  const inflight = yamlInflight.get(key)
  if (inflight) return inflight

  const p = getWorkflowYaml(owner, repo, path, ref)
    .then((yaml) => {
      yamlCache.set(key, { yaml, fetchedAt: Date.now() })
      return yaml
    })
    .finally(() => {
      yamlInflight.delete(key)
    })
  yamlInflight.set(key, p)
  return p
}
