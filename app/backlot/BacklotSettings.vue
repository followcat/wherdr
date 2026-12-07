<script setup lang="ts">
// Settings › Backlot: enable/disable studio reads + notifications (off = 0 cost)
// and choose which herdr core session Backlot follows (SettingsChoice -> USelect > 4).
import { useBacklotRuntime } from '~/backlot/boot'

const runtime = useBacklotRuntime()
const {
  enabled,
  sessionChoice,
  sessionOptions,
  loading,
  hasData,
  stoppedServer,
  activeSessionName,
} = runtime
</script>

<template>
  <div class="backlot-settings">
    <div class="settings-group">
      <label class="settings-toggle" data-ui-target="backlot.enabled">
        <span>
          <b class="bl-settings-heading"><UIcon name="i-lucide-clapperboard" class="bl-settings-icon" aria-hidden="true" />{{ t('Backlot studios') }}</b>
          <small>{{ t('Show the LOT pill in headers and wake on server document updates. Turn off for zero reads, listeners, or notifications.') }}</small>
        </span>
        <USwitch v-model="enabled" size="xl" data-testid="backlot-settings-switch" />
      </label>
    </div>

    <div v-if="enabled" class="settings-group" data-testid="backlot-settings-session">
      <h3>{{ t('Server session') }}</h3>
      <SettingsChoice
        v-model="sessionChoice"
        :items="sessionOptions"
        :label="t('Server session')"
      />
      <p v-if="loading && !hasData" class="muted settings-hint">
        {{ t('Checking Backlot session…') }}
      </p>
      <p v-else-if="stoppedServer" class="muted settings-hint">
        {{ tl(`Backlot daemon is not running for session “${activeSessionName}”.`) }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.bl-settings-heading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.bl-settings-icon {
  width: 17px;
  height: 17px;
  color: var(--muted);
  flex: none;
}
</style>
