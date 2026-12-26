<script setup lang="ts">
withDefaults(defineProps<{
  open: boolean
  title: string
  message?: string
  confirmText?: string
  danger?: boolean
}>(), { message: '', confirmText: '确认', danger: true })
const emit = defineEmits<{ (e: 'confirm'): void; (e: 'cancel'): void }>()
</script>

<template>
  <div v-if="open" class="sr-sheet-mask" @click.self="emit('cancel')">
    <div class="sr-sheet" @click.stop role="alertdialog" :aria-label="title">
      <div class="sr-sheet-title">{{ title }}</div>
      <div v-if="message" class="section-footer" style="text-align:center;margin:8px 4px 4px">{{ message }}</div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="emit('cancel')" aria-label="取消">取消</button>
        <button class="sr-sheet-btn" :class="danger ? 'danger' : 'primary'" @click="emit('confirm')" :aria-label="confirmText">{{ confirmText }}</button>
      </div>
    </div>
  </div>
</template>
