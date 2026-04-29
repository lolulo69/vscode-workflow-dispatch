import * as vscode from 'vscode'

export interface WorkspaceRepo {
  owner: string
  repo: string
  branch: string | undefined
  rootUri: vscode.Uri
  label: string
}

interface GitExtensionAPI {
  repositories: GitRepository[]
}

interface GitRepository {
  rootUri: vscode.Uri
  state: {
    HEAD: { name?: string; commit?: string } | undefined
    remotes: { name: string; fetchUrl?: string; pushUrl?: string }[]
  }
}

const GITHUB_REMOTE = /(?:^https?:\/\/[^/]*github\.com\/|^git@github\.com:|^ssh:\/\/git@github\.com\/)([^/]+)\/([^/.]+?)(?:\.git)?\/?$/

function parseGitHubRemote(url: string | undefined): { owner: string; repo: string } | null {
  if (!url) return null
  const m = GITHUB_REMOTE.exec(url.trim())
  return m ? { owner: m[1], repo: m[2] } : null
}

async function getGitAPI(): Promise<GitExtensionAPI | null> {
  const ext = vscode.extensions.getExtension<{ getAPI: (v: number) => GitExtensionAPI }>('vscode.git')
  if (!ext) return null
  const exports = ext.isActive ? ext.exports : await ext.activate()
  return exports.getAPI(1)
}

export async function listWorkspaceRepos(): Promise<WorkspaceRepo[]> {
  const api = await getGitAPI()
  if (!api) return []

  const out: WorkspaceRepo[] = []
  for (const repo of api.repositories) {
    const origin = repo.state.remotes.find((r) => r.name === 'origin')
    const candidates = origin ? [origin, ...repo.state.remotes.filter((r) => r !== origin)] : repo.state.remotes
    let parsed: { owner: string; repo: string } | null = null
    for (const remote of candidates) {
      parsed = parseGitHubRemote(remote.fetchUrl) ?? parseGitHubRemote(remote.pushUrl)
      if (parsed) break
    }
    if (!parsed) continue
    out.push({
      owner: parsed.owner,
      repo: parsed.repo,
      branch: repo.state.HEAD?.name,
      rootUri: repo.rootUri,
      label: `${parsed.owner}/${parsed.repo}`,
    })
  }
  return out
}

export async function pickRepo(): Promise<WorkspaceRepo | undefined> {
  const repos = await listWorkspaceRepos()
  if (repos.length === 0) {
    vscode.window.showErrorMessage(
      'Workflow Dispatch: no GitHub repository found in the current workspace. Open a folder backed by a GitHub remote and try again.',
    )
    return undefined
  }
  if (repos.length === 1) return repos[0]

  const pick = await vscode.window.showQuickPick(
    repos.map((r) => ({ label: r.label, description: r.branch ?? '(detached)', repo: r })),
    { placeHolder: 'Select a repository' },
  )
  return pick?.repo
}
