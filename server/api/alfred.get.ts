// Alfred, wherdr's assistant: its name (identity.md), the agent the user chose
// for it, and its conversation, and the wherdr v2 projects not set up yet; and
// each agent's default model (models), to say what Alfred runs on.
// Shown with projects on or off.
import { alfredModels, alfredView } from '../utils/pmCoordinator'
import { pmStore } from '../utils/pmStore'

export default defineApi(async () => {
  const [view, models] = await Promise.all([alfredView({ store: pmStore() }, true), alfredModels()])
  return { ...view, ...(Object.keys(models).length ? { models } : {}) }
})
