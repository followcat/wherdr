// Reads the GitHub issue or pull request of a link pasted in Add a task: the
// projects whose repository it is (their git remote, on their machine), then
// gh there, within GitHub's budget. Another repository is never read.
import { HerdrError } from './herdr'
import { PATH_SETUP, machineOn, type CoreAdminDeps } from './coreCreate'
import { exec } from './pmLaunch'
import { actionShell } from './pmActions'
import type { Project } from '../../shared/pm/project'
import { RATE_LIMITED, SCRIPT, allText, type ShellResult } from '../../shared/pm/actions'
import { fillFrom, isRemoteOf, parseGithubLink, sameRepo, type GithubFill, type GithubItem } from '../../shared/pm/githubLink'

type Deps = Pick<CoreAdminDeps, 'call' | 'machines'>

// One "= <url>" line per folder, in order: its origin, else its first remote.
export const REMOTES_SCRIPT = `${PATH_SETUP}
for d in "$@"; do
  u=$(git -C "$d" remote get-url origin 2>/dev/null) || { r=$(git -C "$d" remote 2>/dev/null | head -n 1); u=; [ -n "$r" ] && u=$(git -C "$d" remote get-url "$r" 2>/dev/null); }
  printf '= %s\\n' "$u"
done
exit 0`
const REMOTES_SECS = 15

// The projects of this repository; unread: a machine did not answer.
async function projectsOf(deps: Deps, projects: Project[], repo: string) {
  const git = projects.filter(p => p.git !== false && p.kind !== 'workspace'), found = new Set<string>()
  let unread = false
  await Promise.all([...new Set(git.map(p => p.machine))].map(async (machine) => {
    const mine = git.filter(p => p.machine === machine)
    try {
      const r = await exec(deps, machineOn(deps, machine).on, REMOTES_SCRIPT, mine.map(p => p.path), undefined, REMOTES_SECS)
      if (r.code !== 0) throw new Error('unread')
      const urls = r.out.split('\n').map(l => l.slice(2))
      mine.forEach((p, i) => { if (isRemoteOf(urls[i] ?? '', repo)) found.add(p.key) })
    }
    catch { unread = true }
  }))
  return { matches: git.filter(p => found.has(p.key)), unread }
}

function refusal(r: ShellResult): HerdrError {
  const text = allText(r)
  if (r.code === 127) return new HerdrError('gh_missing', 'GitHub’s gh command is not installed on this project’s machine')
  if (RATE_LIMITED.test(text)) return new HerdrError('rate_limited', 'GitHub’s rate limit is reached: try again later')
  if (r.code === 4 || /HTTP 401|gh auth login/i.test(text)) return new HerdrError('gh_signed_out', 'gh is signed out on this project’s machine: run gh auth login there')
  if (/HTTP 40[34]|HTTP 410/.test(text)) return new HerdrError('not_found', 'Not found on GitHub, or this machine’s account has no access to it')
  return new HerdrError('failed', 'GitHub could not be read: try again')
}

export async function readGithubLink(deps: Deps, projects: Project[], link: unknown): Promise<GithubFill> {
  const ref = parseGithubLink(link)
  if (!ref) throw new HerdrError('bad_input', 'Not a GitHub issue or pull request link')
  const { matches, unread } = await projectsOf(deps, projects, ref.repo)
  if (!matches.length) throw new HerdrError('no_project', unread ? 'No project found for this repository, but a machine did not answer' : 'No project in wherdr uses this repository')
  // Several projects may be on several machines: the first whose gh can read it.
  let error: unknown
  for (const machine of new Set(matches.map(p => p.machine))) {
    try {
      const r = await actionShell(deps, machineOn(deps, machine).on, 'user')(SCRIPT.githubItem, [String(ref.number), ref.repo])
      if (r.code !== 0) throw refusal(r)
      let item: GithubItem | undefined
      try { item = JSON.parse(r.out.split('\n').find(l => l.startsWith('{')) ?? '') as GithubItem } catch {}
      if (!item?.title) throw refusal(r)
      // GitHub follows a transferred issue to its new repository, which may be no project's.
      const real = parseGithubLink(item.url)
      if (!real || !sameRepo(real.repo, ref.repo)) throw new HerdrError('not_found', 'This issue moved to another repository')
      // The issues API answers for both kinds: the link must name the one it is.
      if (real.kind !== ref.kind || real.number !== ref.number) throw new HerdrError('not_found', real.kind === 'pull' ? 'Not found on GitHub: this number is a pull request, not an issue' : 'Not found on GitHub: this number is an issue, not a pull request')
      return { projects: matches.map(p => p.key), ...fillFrom(ref, item) }
    }
    catch (e) { error ??= e }
  }
  throw error
}
