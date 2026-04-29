import * as vscode from 'vscode'
import { listRepoContents, listRepoEnvironments } from './github'

export type ProviderConfig =
  | {
      type: 'githubContents'
      repo: string // "owner/repo"
      path: string
      filter?: 'directories' | 'files' | 'all'
    }
  | {
      type: 'enum'
      values: string[]
    }

export function getProviderFor(
  owner: string,
  repo: string,
  workflow: string,
  input: string,
): ProviderConfig | undefined {
  const map = vscode.workspace.getConfiguration('workflowDispatch').get<Record<string, ProviderConfig>>('providers') ?? {}
  let best: { specificity: number; provider: ProviderConfig } | undefined
  for (const [key, provider] of Object.entries(map)) {
    const specificity = matchSpecificity(key, owner, repo, workflow, input)
    if (specificity < 0) continue
    if (!best || specificity > best.specificity) {
      best = { specificity, provider }
    }
  }
  return best?.provider
}

/**
 * Returns the specificity score (count of literal sub-segments) if the key matches,
 * or -1 if it doesn't. Key format: "<owner>/<repo>#<workflow>#<input>". Each of the
 * 4 sub-segments is either `*` (matches anything) or a literal that must match
 * exactly. Most specific (highest score, max 4) wins.
 */
function matchSpecificity(key: string, owner: string, repo: string, workflow: string, input: string): number {
  const hashParts = key.split('#')
  if (hashParts.length !== 3) return -1
  const [ownerRepo, workflowPart, inputPart] = hashParts
  const slashParts = ownerRepo.split('/')
  if (slashParts.length !== 2) return -1
  const [ownerPart, repoPart] = slashParts

  const segments: { pattern: string; value: string }[] = [
    { pattern: ownerPart, value: owner },
    { pattern: repoPart, value: repo },
    { pattern: workflowPart, value: workflow },
    { pattern: inputPart, value: input },
  ]

  let literals = 0
  for (const { pattern, value } of segments) {
    if (pattern === '*') continue
    if (pattern !== value) return -1
    literals += 1
  }
  return literals
}

export async function resolveProvider(provider: ProviderConfig): Promise<string[]> {
  if (provider.type === 'enum') return provider.values
  // githubContents
  const slash = provider.repo.indexOf('/')
  if (slash <= 0) throw new Error(`Provider "githubContents" repo must be "owner/repo", got "${provider.repo}"`)
  const owner = provider.repo.slice(0, slash)
  const repo = provider.repo.slice(slash + 1)
  const entries = await listRepoContents(owner, repo, provider.path)
  const filter = provider.filter ?? 'directories'
  const filtered = entries.filter((e) => {
    if (filter === 'directories') return e.type === 'dir'
    if (filter === 'files') return e.type === 'file'
    return true
  })
  return filtered.map((e) => e.name)
}

// `environment` input type uses the GitHub environments API rather than a configurable provider.
export async function listEnvironmentNames(owner: string, repo: string): Promise<string[]> {
  const envs = await listRepoEnvironments(owner, repo)
  return envs.map((e) => e.name)
}
