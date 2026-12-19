// wherdr's key words, explained in one line where a new user first meets each
// one (KeyWord.vue): the setup window, the New sheet's Project / Workspace
// forms, Alfred's start, the board. The single source: docs/quick-start.md and
// docs/project-management.md#getting-started repeat these lines.
export const KEY_WORDS = {
  alfred: { label: 'Alfred', text: "wherdr's own agent: sets up machines and projects, answers questions about wherdr." },
  project: { label: 'Project', text: 'One repo, with a coordinator agent that plans and runs its tasks.' },
  workspace: { label: 'Workspace', text: 'Several repos under one root folder, with one coordinator across them.' },
  task: { label: 'Task', text: 'One piece of work: an agent in its own worktree and branch, up to a PR.' },
  session: { label: 'Session', text: 'One agent conversation. A restart starts a new one.' },
} as const
export type KeyWordId = keyof typeof KEY_WORDS

// When to pick which, under the Project / Workspace choice.
export const WORKSPACE_OR_PROJECTS = 'Repos that change together (an app and its API): a workspace. Independent repos: one project each.'

// What Alfred may touch, beside its agent and model (AlfredAbout.vue).
export const ALFRED_ACCESS = "Reads wherdr's docs and settings. Asks before any change."
