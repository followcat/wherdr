<script setup lang="ts">
// Menu as a sheet: actions (rename, close…), agent commands. `top`: it opens
// from inside other sheets (a project sheet's ⋯), so it shows above them.
// The items read as one list of full-width rows: a separator starts a new
// block, a group labels the block under it, a note sits between blocks. The
// header's close cross closes the sheet (no Cancel row: one way to do it).
import type { MenuItem } from '~/composables/useUi'

type Part = { note: string } | { label?: string, rows: MenuItem[] }
const parts = computed(() => {
  const out: Part[] = []
  let block: { label?: string, rows: MenuItem[] } | null = null
  for (const it of menuState.items) {
    if (it.kind === 'separator') block = null
    else if (it.kind === 'note') { out.push({ note: it.label ?? '' }); block = null }
    else if (it.kind === 'group') out.push(block = { label: it.label, rows: [] })
    else {
      if (!block) out.push(block = { rows: [] })
      block.rows.push(it)
    }
  }
  return out
})

function run(item: MenuItem) {
  if (item.disabled) return
  menuState.open = false
  item.run?.()
}
</script>

<template>
  <AppSheet v-model:open="menuState.open" :title="menuState.title" top>
    <template v-if="menuState.badge" #lead>
      <ProjectBadge :text="menuState.badge.text" :color="menuState.badge.color" />
    </template>
    <div class="menu rows">
      <template v-for="(part, i) in parts" :key="i">
        <p v-if="'note' in part" class="menu-note">{{ part.note }}</p>
        <div v-else class="menu-block">
          <p v-if="part.label" class="menu-group">{{ part.label }}</p>
          <div v-if="part.rows.length" class="menu-list">
            <template v-for="(it, j) in part.rows" :key="j">
              <button v-if="it.kind === 'command'" type="button" :disabled="it.disabled" @click="run(it)">
                <span class="cmd">{{ it.cmd }}</span><span class="desc">{{ it.desc }}</span>
              </button>
              <button v-else type="button" :disabled="it.disabled" :class="{ danger: it.danger }" @click="run(it)">
                <UIcon v-if="it.icon" :name="it.icon" class="menu-icon" />
                <span class="menu-text"><span>{{ it.label }}</span><span v-if="it.desc" class="menu-sub" :class="{ 'font-mono': it.mono }">{{ it.desc }}</span></span>
                <UIcon v-if="it.nav" name="i-lucide-chevron-right" class="menu-chev" />
              </button>
            </template>
          </div>
        </div>
      </template>
    </div>
  </AppSheet>
</template>
