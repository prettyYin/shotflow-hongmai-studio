<script setup>
import { useId } from 'vue'

defineProps({
  name: { type: String, default: 'grid' },
  size: { type: [Number, String], default: 18 },
  gradient: { type: Boolean, default: false },
})

const gradientId = `icon-gradient-${useId()}`

const paths = {
  tools: ['M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8L3 18a2.1 2.1 0 0 0 3 3l5.9-5.9a4.5 4.5 0 0 0 5.8-5.8l-3 3-3-3 3-3Z'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M16 3a4 4 0 0 1 0 8', 'M22 21v-2a4 4 0 0 0-3-3.9', 'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z'],
  logs: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M8 13h8', 'M8 17h5'],
  login: ['M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4', 'M10 17l5-5-5-5', 'M15 12H3'],
  register: ['M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M12 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z', 'M20 8v6', 'M17 11h6'],
  grid: ['M3 3h7v7H3Z', 'M14 3h7v7h-7Z', 'M3 14h7v7H3Z', 'M14 14h7v7h-7Z'],
  logout: ['M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
  check: ['M20 6 9 17l-5-5'],
  info: ['M12 16v-4', 'M12 8h.01', 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z'],
  user: ['M20 21v-2a6 6 0 0 0-6-6h-4a6 6 0 0 0-6 6v2', 'M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z'],
  refresh: ['M20 7v5h-5', 'M4 17v-5h5', 'M6.1 7a7 7 0 0 1 11.5-2L20 8', 'M4 16l2.4 3A7 7 0 0 0 17.9 17'],
  text: ['M4 5h16', 'M12 5v15', 'M8 20h8'],
}
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <defs v-if="gradient">
      <linearGradient :id="gradientId" x1="0" y1="0" x2="1" y2="0">
        <stop class="gradient-start" offset="0%" />
        <stop class="gradient-end" offset="100%" />
      </linearGradient>
    </defs>
    <path v-for="(path, index) in (paths[name] || paths.grid)" :key="index" :d="path" :stroke="gradient ? `url(#${gradientId})` : undefined" />
  </svg>
</template>

<style scoped>
svg { display: inline-block; flex-shrink: 0; vertical-align: middle; }
.gradient-start { stop-color: var(--color-nav-gradient-start); }
.gradient-end { stop-color: var(--color-nav-gradient-end); }
</style>
