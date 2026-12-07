// The read-only core document route's decision, before any core call: a name
// must be declared by an installed, running plugin, live in its own namespace,
// and never be herdr-app. Every refusal is the same answer (the route's 404).
import type { ClientPluginInfo } from '../../shared/clientPlugins'
import { isPluginDocName, PLUGIN_RUNNING } from '../../shared/clientPlugins'

export interface DocsRequest {
  // The Community plugins switch (server/utils/clientPlugins.ts).
  community: boolean
  // The installed plugins, as listClientPlugins() returns them.
  plugins: ClientPluginInfo[]
  id: string
  name: string
  // The requesting device's state for this plugin.
  state: string
}

// Why this request may not read a document, or null when it may. Pure: it
// reads nothing and calls no core, so every refusal can happen first.
export function docsRefusal({ community, plugins, id, name, state }: DocsRequest): string | null {
  if (!community) return 'plugins off'
  const plugin = plugins.find(p => p.id === id)
  if (!plugin) return 'not installed'
  if (state !== PLUGIN_RUNNING) return 'not enabled'
  if (name === 'herdr-app') return 'herdr-app'
  // `plugin.<id>.…` belongs to plugin <id>. Ids may contain dots, so the owner is
  // the installed plugin with the longest matching id: another plugin's names are refused.
  if (name.startsWith('plugin.')) {
    const owner = plugins
      .filter(p => name.startsWith(`plugin.${p.id}.`))
      .reduce<string | null>((best, p) => (best && best.length >= p.id.length ? best : p.id), null)
    if (owner !== id) return 'another plugin'
  }
  if (!isPluginDocName(name)) return 'invalid name'
  if (!plugin.docs?.includes(name)) return 'not declared'
  return null
}
