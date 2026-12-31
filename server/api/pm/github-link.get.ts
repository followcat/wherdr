// { url }: a GitHub issue or pull request of a project's repository, to fill Add a task. Adds nothing.
import { coreAdminDeps } from '../../utils/coreAdminDeps'
import { pmStore } from '../../utils/pmStore'
import { readGithubLink } from '../../utils/pmGithubLink'

export default defineApi(async event => readGithubLink(coreAdminDeps(), await pmStore().projects(), getQuery(event).url))
