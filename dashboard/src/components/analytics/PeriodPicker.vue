<template>
  <div class="flex flex-wrap items-center gap-2">
    <div class="inline-flex flex-wrap bg-white border border-slate-200 rounded-xl p-1" role="group" :aria-label="isAr ? 'الفترة' : 'Period'">
      <button
        v-for="o in options"
        :key="o.key"
        type="button"
        @click="pick(o)"
        :aria-pressed="o.key === activeKey"
        class="px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors border-none cursor-pointer"
        :class="o.key === activeKey ? 'bg-slate-800 text-white' : 'bg-transparent text-slate-500 hover:text-slate-800'"
      >{{ o.label }}</button>
    </div>

    <!-- Picked days: the dates, to change them -->
    <div v-if="dates" class="inline-flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5">
      <label class="date-field">
        <span>{{ isAr ? 'من' : 'From' }}</span>
        <input type="date" dir="ltr" :value="dates.from" :max="todayDate" @change="setFrom" />
      </label>
      <label class="date-field">
        <span>{{ isAr ? 'إلى' : 'To' }}</span>
        <input type="date" dir="ltr" :value="dates.to" :min="dates.from" :max="todayDate" @change="setTo" />
      </label>
    </div>
  </div>
</template>

<script setup>
// The period toggle of the report pages: Today / Yesterday, the page's presets, and Custom (two dates).
// v-model is a period of composables/usePeriod.
import { computed, watch } from 'vue'
import { MAX_DAYS, addDays, dayCount, datesOf, isDate, presetLabel, rememberTimezone, today } from '../../composables/usePeriod'

const props = defineProps({
  modelValue: { type: Object, required: true },
  presets: { type: Array, required: true }, // e.g. [7, 30, 90]
  isAr: { type: Boolean, default: false },
  // The account's timezone from the last report: its "today" is the server's
  timezone: { type: String, default: '' }
})
const emit = defineEmits(['update:modelValue'])

watch(() => props.timezone, (tz) => rememberTimezone(tz), { immediate: true })

const todayDate = computed(() => today(props.timezone || undefined))
const dates = computed(() => datesOf(props.modelValue, props.timezone || undefined))

const options = computed(() => [
  { key: 'today', label: props.isAr ? 'اليوم' : 'Today' },
  { key: 'yesterday', label: props.isAr ? 'أمس' : 'Yesterday' },
  ...props.presets.map(days => ({ key: `d${days}`, days, label: presetLabel(days, props.isAr) })),
  { key: 'custom', label: props.isAr ? 'فترة مخصصة' : 'Custom' }
])

const activeKey = computed(() => {
  const p = props.modelValue
  if (p.rel) return p.rel
  return p.from ? 'custom' : `d${p.days}`
})

function pick(o) {
  if (o.key === 'today' || o.key === 'yesterday') return emit('update:modelValue', { rel: o.key })
  if (o.days) return emit('update:modelValue', { days: o.days })
  // Custom starts from what is shown now: the same days, or the preset's last n days
  if (dates.value) return emit('update:modelValue', { ...dates.value })
  const n = Math.min(props.modelValue.days || 7, MAX_DAYS)
  emit('update:modelValue', { from: addDays(todayDate.value, -(n - 1)), to: todayDate.value })
}

// Keeps from ≤ to ≤ today and at most MAX_DAYS days, moving the other date when needed
function setRange(from, to, moved) {
  let f = from > todayDate.value ? todayDate.value : from
  let t = to > todayDate.value ? todayDate.value : to
  if (f > t) { if (moved === 'from') t = f; else f = t }
  if (dayCount(f, t) > MAX_DAYS) {
    if (moved === 'from') t = addDays(f, MAX_DAYS - 1)
    else f = addDays(t, -(MAX_DAYS - 1))
  }
  emit('update:modelValue', { from: f, to: t })
  return { from: f, to: t }
}

// The input shows the date kept (a cleared or half-typed one goes back to the current date)
function setFrom(e) {
  e.target.value = isDate(e.target.value) ? setRange(e.target.value, dates.value.to, 'from').from : dates.value.from
}

function setTo(e) {
  e.target.value = isDate(e.target.value) ? setRange(dates.value.from, e.target.value, 'to').to : dates.value.to
}
</script>

<style scoped>
.date-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.75rem;
  font-weight: 600;
  color: #94a3b8;
}
.date-field input {
  border: none;
  outline: none;
  background: transparent;
  font-size: 0.85rem;
  font-weight: 600;
  color: #334155;
  font-family: inherit;
  padding: 2px 0;
}
.date-field input:focus-visible {
  outline: 2px solid #ff6600;
  outline-offset: 2px;
  border-radius: 4px;
}
</style>
