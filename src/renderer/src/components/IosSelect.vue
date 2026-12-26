<script lang="ts">
import { defineComponent, h, mergeProps } from 'vue'

export default defineComponent({
  name: 'IosSelect',
  props: {
    modelValue: { type: [String, Number], default: '' },
    label: { type: String, required: true },
    disabled: { type: Boolean, default: false },
    inline: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  setup(props, { slots, emit, attrs }) {
    return () => h('span', mergeProps({ class: ['ios-select', { inline: props.inline }] }, attrs), [
      h('select', {
        value: props.modelValue,
        disabled: props.disabled,
        'aria-label': props.label,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value)
      }, slots.default ? slots.default() : []),
      h('span', { class: 'ios-select-chev', 'aria-hidden': 'true' })
    ])
  }
})
</script>
