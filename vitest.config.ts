import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'

// A worktree may share `node_modules` through a symlink to another checkout.
// Nuxt's own runtime entry then resolves outside the project, which Vite
// refuses by default (the workspace root): allow the real path too. On a
// normal install it sits inside the project root.
const root = fileURLToPath(new URL('.', import.meta.url))
const modules = realpathSync(join(root, 'node_modules'))

// Two projects:
// - unit: pure server / shared / app / website modules, plain Node (fast, no Nuxt).
// - components: Vue components mounted in a Nuxt environment (auto-imports,
//   Nuxt UI) on happy-dom, files in tests/components/.
export default defineConfig({
  test: {
    projects: [
      {
        // Fixed TS transform options (the ones Nuxt's generated tsconfig sets):
        // given inline, Vite's oxc transform does not look up a tsconfig.json per
        // file, so the suite runs in a fresh clone without any generated .nuxt —
        // including the website/ modules, whose tsconfig.json extends website/.nuxt.
        // (Vite's OxcOptions type omits `tsconfig`, but the transform honours it.)
        oxc: {
          tsconfig: { compilerOptions: { target: 'ESNext', verbatimModuleSyntax: true, useDefineForClassFields: true } },
        } as Record<string, unknown>,
        test: {
          name: 'unit',
          include: ['tests/*.test.ts'],
          environment: 'node',
          // Several tests exec real helper processes (python3 + a local
          // peer); the 5 s default flakes under full-suite load.
          testTimeout: 30000,
        },
      },
      await defineVitestProject({
        server: { fs: { allow: [root, modules] } },
        // Vitest externalizes the names in `builtinModules`; Node 22 leaves node:sqlite out of
        // that list, so a component test that reads transcripts would not load there.
        plugins: [{
          name: 'external-node-sqlite',
          enforce: 'pre',
          resolveId: (id: string) => id === 'node:sqlite' ? { id, external: true } : undefined,
        }],
        // Nuxt's app tsconfig given by path: without it, oxc looks up the
        // tsconfig of each test and .vue file, finds none that owns it here and
        // climbs past the repository, so a clone nested in another checkout
        // fails on that checkout's tsconfig.json (TSCONFIG_ERROR).
        oxc: { tsconfig: fileURLToPath(new URL('.nuxt/tsconfig.app.json', import.meta.url)) } as Record<string, unknown>,
        test: {
          name: 'components',
          include: ['tests/components/**/*.test.ts'],
          environment: 'nuxt',
          environmentOptions: { nuxt: { domEnvironment: 'happy-dom' } },
          setupFiles: ['tests/setup/webStorage.ts'],
          // The first mount builds the Nuxt app: slow on small machines.
          testTimeout: 20000,
          // Scoped CSS of the components whose test checks their look.
          css: { include: [/AlfredRow/] },
        },
      }),
    ],
  },
})
