// Adds a task to do: { project, title, description?, type, github? }.
import { pmStore } from '../../utils/pmStore'
import { parseGithubLink, sourceLink } from '../../../shared/pm/githubLink'

// Added in wherdr: the user's, whatever the body says. github: the issue or PR it comes from, linked on its card.
export default defineApi(async (_event, body) => {
  const from = parseGithubLink(body?.github)
  return { task: await pmStore().addTask({ ...(body && typeof body === 'object' ? body : {}), addedBy: 'user' }, from ? { links: [sourceLink(from)] } : {}) }
})
