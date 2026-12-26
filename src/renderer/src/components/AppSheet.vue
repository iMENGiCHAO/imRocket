<script setup lang="ts">
import { onMounted, ref, useSlots } from 'vue'
import Icon from './Icon.vue'
withDefaults(defineProps<{ sheetClass?: string; sheetStyle?: string; label?: string; showClose?: boolean; closeOnBackdrop?: boolean }>(), { sheetClass: '', sheetStyle: '', label: '', showClose: true, closeOnBackdrop: true })
const emit = defineEmits<{ (e: 'close'): void }>()
const slots = useSlots()
const sheetEl = ref<HTMLElement | null>(null)
onMounted(() => {
  if (!sheetEl.value) return
  const input = sheetEl.value.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled]), select:not([disabled])')
  const firstBtn = sheetEl.value.querySelector<HTMLElement>('button:not([disabled]), [href]')
  try { (input || firstBtn || sheetEl.value).focus({ preventScroll: true }) } catch { /* 弹层可能已关闭 */ }
})
</script>

<template>
  <Teleport to="body">
    <div class="sr-sheet-mask" @click.self="closeOnBackdrop && slots.default && emit('close')">
      <div ref="sheetEl" class="sr-sheet" :class="sheetClass" :style="sheetStyle || undefined" role="dialog" aria-modal="true" :aria-label="label || undefined" tabindex="-1" @click.stop @keydown.esc.stop="emit('close')">
        <button v-if="showClose" type="button" class="sr-sheet-x" :aria-label="label ? '关闭' + label : '关闭'" title="关闭 (Esc)" @click.stop="emit('close')">
          <Icon name="xmark" :size="15" />
        </button>
        <slot />
      </div>
    </div>
  </Teleport>
</template>