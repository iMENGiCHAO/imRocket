<script setup lang="ts">
import { useSlots } from 'vue'
import Icon from './Icon.vue'
import { back as goBack } from '../state'

withDefaults(defineProps<{
  title?: string
  back?: boolean
  rightText?: string
  rightAria?: string
  rightStyle?: string
}>(), { title: '', back: true, rightText: '', rightAria: 'nav-right', rightStyle: '' })
const emit = defineEmits<{ (e: 'right'): void }>()
const slots = useSlots()
</script>

<template>
  <div class="navbar">
    <div v-if="slots.left" class="nav-left"><slot name="left" /></div>
    <div v-else-if="back" role="button" tabindex="0" v-kb class="nav-left nav-back" @click="goBack()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div v-else class="nav-left"></div>
    <slot name="center"><div class="nav-title">{{ title }}</div></slot>
    <div v-if="slots.right" class="nav-right" :style="rightStyle"><slot name="right" /></div>
    <div v-else-if="rightText" role="button" tabindex="0" v-kb class="nav-right" :style="rightStyle" @click="emit('right')" :aria-label="rightAria">{{ rightText }}</div>
    <div v-else class="nav-right"></div>
  </div>
</template>
