<script lang="ts">
import { defineComponent, h } from 'vue'
import Icon from './Icon.vue'

export default defineComponent({
  name: 'IosCheck',
  props: {
    modelValue: { type: Boolean, default: false },
    label: { type: String, required: true }
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => h('button', {
      type: 'button',
      class: ['ios-check', { on: props.modelValue }],
      role: 'checkbox',
      'aria-checked': props.modelValue ? 'true' : 'false',
      'aria-label': props.label,
      onClick: () => emit('update:modelValue', !props.modelValue)
    }, props.modelValue ? [h(Icon, { name: 'check', size: 14 })] : [])
  }
})
</script>
