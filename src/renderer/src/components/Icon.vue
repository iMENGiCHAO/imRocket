<script setup lang="ts">
defineProps<{ name: string; size?: number }>()
</script>

<template>
  <svg :width="size || 22" :height="size || 22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="svg-icon" aria-hidden="true">
    <template v-if="name === 'home'"><path d="M4 10.5 12 4l8 6.5" /><path d="M6 9.5V20h12V9.5" /><path d="M10 20v-5h4v5" /></template>
    <template v-else-if="name === 'nodes'"><circle cx="12" cy="12" r="2" /><path d="M8.5 15.5a5 5 0 0 1 0-7" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M5.5 18.5a9 9 0 0 1 0-13" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></template>
    <template v-else-if="name === 'rules'"><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="3.5" cy="6" r="1" /><circle cx="3.5" cy="12" r="1" /><circle cx="3.5" cy="18" r="1" /></template>
    <template v-else-if="name === 'link'"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" /></template>
    <template v-else-if="name === 'gear'"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></template>
    <template v-else-if="name === 'chevron-right'"><path d="M9 5l7 7-7 7" /></template>
    <template v-else-if="name === 'chevron-left'"><path d="M15 5l-7 7 7 7" /></template>
    <template v-else-if="name === 'globe'"><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z" /></template>
    <template v-else-if="name === 'shield'"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" /></template>
    <template v-else-if="name === 'wifi'"><path d="M2.5 9.5a14 14 0 0 1 19 0" /><path d="M5.5 12.8a9.5 9.5 0 0 1 13 0" /><path d="M8.5 16a5 5 0 0 1 7 0" /><circle cx="12" cy="19" r="1" /></template>
    <template v-else-if="name === 'doc'"><path d="M6 3h8l5 5v13H6z" /><path d="M14 3v5h5" /></template>
    <template v-else-if="name === 'clock'"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></template>
    <template v-else-if="name === 'up'"><path d="M12 19V5" /><path d="M6 11l6-6 6 6" /></template>
    <template v-else-if="name === 'down'"><path d="M12 5v14" /><path d="M18 13l-6 6-6-6" /></template>
    <template v-else-if="name === 'bolt'"><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /></template>
    <template v-else-if="name === 'plus'"><path d="M12 5v14M5 12h14" /></template>
    <template v-else-if="name === 'edit'"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5z" /></template>
    <template v-else-if="name === 'trash'"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></template>
    <template v-else-if="name === 'refresh'"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></template>
    <template v-else-if="name === 'sidebar'"><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16" /><path d="M6 9h0.01M6 12h0.01" /></template>
    <template v-else-if="name === 'search'"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></template>
    <template v-else-if="name === 'xmark'"><path d="M6 6l12 12M18 6L6 18" /></template>
    <template v-else-if="name === 'check'"><path d="M4 12.5l5 5L20 6.5" /></template>
    <template v-else-if="name === 'power'"><path d="M12 3v9" /><path d="M7 7a8 8 0 1 0 10 0" /></template>
    <template v-else-if="name === 'server'"><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></template>
    <template v-else-if="name === 'list'"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></template>
    <template v-else-if="name === 'rocket'"><path d="M4.5 19.5c0-5.5 2-9.5 5-12.5 2.5-2.5 5.5-4 9-4 0 3.5-1.5 6.5-4 9-3 3-7 5-10 5z" /><path d="M9 15l-3.5-1L8 11l2.5.5" /><path d="M9 15l1 3.5L13.5 16 13 13.5" /><circle cx="14.5" cy="9.5" r="1.3" /><path d="M4.5 19.5c1.5-.5 3-1.5 4-3" /></template>
    <template v-else-if="name === 'scan'"><path d="M4 8V5a1 1 0 0 1 1-1h3" /><path d="M16 4h3a1 1 0 0 1 1 1v3" /><path d="M20 16v3a1 1 0 0 1-1 1h-3" /><path d="M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M4 12h16" /></template>
    <template v-else-if="name === 'compass'"><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-5 2 2-5 5-2z" /></template>
    <template v-else-if="name === 'gauge'"><path d="M4 16a8 8 0 1 1 16 0" /><path d="M12 16l4-5" /><circle cx="12" cy="16" r="1" /></template>
    <template v-else-if="name === 'filter'"><path d="M4 6h16" /><path d="M7 12h10" /><path d="M10 18h4" /></template>
    <template v-else-if="name === 'info'"><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></template>
    <template v-else-if="name === 'alert'"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.2" /><path d="M12 16.2h.01" /></template>
    <template v-else-if="name === 'cloud'"><path d="M7 18a4 4 0 0 1-.5-8 6 6 0 0 1 11.5 1.5A3.5 3.5 0 0 1 17.5 18H7z" /></template>
    <template v-else-if="name === 'tv'"><rect x="3" y="5" width="18" height="11" rx="2" /><path d="M8 20h8" /><path d="M12 16v4" /></template>
    <template v-else-if="name === 'folder'"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></template>
    <template v-else-if="name === 'chart'"><path d="M4 18V6" /><path d="M4 18h16" /><path d="M7 15l4-5 3 3 4-6" /></template>
    <template v-else-if="name === 'activity'"><path d="M2 12h4l2.5-7 5 14 2.5-7H22" /></template>
    <template v-else-if="name === 'flask'"><path d="M9 3h6" /><path d="M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6A2 2 0 0 0 19 18l-5-9V3" /></template>
    <template v-else-if="name === 'doc-text'"><path d="M6 3h8l5 5v13H6z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h6" /></template>
    <template v-else-if="name === 'cube'"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /></template>
    <template v-else-if="name === 'tv-badge'"><rect x="3" y="5" width="18" height="11" rx="2" /><path d="M12 16v4" /></template>
    <template v-else-if="name === 'arrow-up-right'"><path d="M7 17L17 7" /><path d="M8 7h9v9" /></template>
    <template v-else-if="name === 'share'"><path d="M12 3v11" /><path d="M8 7l4-4 4 4" /><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" /></template>
    <template v-else-if="name === 'bell'"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10.3 21a2 2 0 0 0 3.4 0" /></template>
    <template v-else-if="name === 'timer'"><circle cx="12" cy="13" r="7.5" /><path d="M12 9.5V13l2.5 1.8" /><path d="M9.5 2.5h5" /><path d="M12 4.5V2.5" /><path d="M18.5 6.5l1.2-1.2" /></template>
    <template v-else-if="name === 'ellipsis'"><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" /></template>
    <template v-else-if="name === 'target'"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /></template>
    <template v-else-if="name === 'swap'"><path d="M4 8h15" /><path d="M16 5l3 3-3 3" /><path d="M20 16H5" /><path d="M8 13l-3 3 3 3" /></template>
    <template v-else-if="name === 'tower'"><circle cx="12" cy="4" r="1.4" /><path d="M6.5 6.5l2 2M17.5 6.5l-2 2" /><rect x="8.3" y="7.6" width="7.4" height="4.6" rx="1.2" /><path d="M10.6 12.2l-.8 8.3M13.4 12.2l.8 8.3M12 12.2V20.5" /></template>
  </svg>
</template>
