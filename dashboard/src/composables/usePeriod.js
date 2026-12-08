// The period of a report page (home page, Meta / QR / ticket analytics): the last n days (a preset), or whole days
// the person picked (from / to, both included). Days are the account's local days, as the server counts them.
// Period values: { days: 30 } | { rel: 'today' } | { rel: 'yesterday' } | { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }
// "Today" and "Yesterday" stay relative, so a saved choice moves on with the date.
import { ref } from 'vue'

const DAY_MS = 24 * 60 * 60 * 1000
const YMD = /^\d{4}-\d{2}-\d{2}$/
// The server refuses longer periods
export const MAX_DAYS = 366
// The account's timezone, as the last report gave it: "today" has to be the server's today
const TZ_KEY = 'analytics.timezone'

export const isDate = (value) => {
  if (typeof value !== 'string' || !YMD.test(value)) return false
  const t = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === value
}
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
export const dayCount = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1

export function rememberTimezone(timezone) {
  try { if (timezone) localStorage.setItem(TZ_KEY, timezone) } catch { /* only a convenience */ }
}

/** Today ("YYYY-MM-DD") in the account's timezone; the browser's until a report has given it */
export function today(timezone) {
  let tz = timezone
  if (!tz) { try { tz = localStorage.getItem(TZ_KEY) || undefined } catch { tz = undefined } }
  const format = (zone) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date()).map(x => [x.type, x.value]))
    return `${p.year}-${p.month}-${p.day}`
  }
  try { return format(tz) } catch { return format(undefined) }
}

/** The days a period covers ({ from, to }), or null for a preset */
export function datesOf(period, timezone) {
  if (period?.rel) {
    const day = period.rel === 'yesterday' ? addDays(today(timezone), -1) : today(timezone)
    return { from: day, to: day }
  }
  return period?.from ? { from: period.from, to: period.to } : null
}

/** How many days a period covers */
export function daysOf(period) {
  const dates = datesOf(period)
  return dates ? dayCount(dates.from, dates.to) : period.days
}

export const presetLabel = (days, isAr) => {
  if (days === 365) return isAr ? 'سنة' : '1 year'
  return isAr ? `${days} ${days <= 10 ? 'أيام' : 'يوماً'}` : `${days} days`
}

/** "Changes vs …": the period before, as long as this one */
export const changesVs = (period, isAr) => {
  const n = daysOf(period)
  if (n === 1) return isAr ? 'النسب مقارنة باليوم السابق' : 'Changes vs the day before'
  return isAr ? `النسب مقارنة بالـ ${n} يوماً السابقة` : `Changes vs the previous ${n} days`
}

/**
 * presets: the n-day choices of the page; storageKey: where the page keeps the choice (null = not kept).
 * A preset is kept in `<storageKey>.days` as before, picked days in `<storageKey>.range`.
 * onChange runs when a new choice asks for other numbers.
 */
export function usePeriod({ presets, defaultDays, storageKey = null, onChange = () => {} }) {
  const read = () => {
    if (!storageKey) return null
    try {
      const range = JSON.parse(localStorage.getItem(`${storageKey}.range`) || 'null')
      if (range?.rel === 'today' || range?.rel === 'yesterday') return { rel: range.rel }
      if (range && isDate(range.from) && isDate(range.to) && range.from <= range.to) return { from: range.from, to: range.to }
      const days = Number(localStorage.getItem(`${storageKey}.days`))
      return presets.includes(days) ? { days } : null
    } catch {
      return null
    }
  }
  const period = ref(read() || { days: defaultDays })

  /** The query of the report: { days } or { from, to } (worked out when asked, so "today" is today) */
  const params = () => {
    const dates = datesOf(period.value)
    return dates ? { from: dates.from, to: dates.to } : { days: period.value.days }
  }

  function set(next) {
    const before = JSON.stringify(params())
    period.value = next
    if (storageKey) {
      try {
        if (next.days) {
          localStorage.setItem(`${storageKey}.days`, String(next.days))
          localStorage.removeItem(`${storageKey}.range`)
        } else {
          localStorage.setItem(`${storageKey}.range`, JSON.stringify(next))
        }
      } catch { /* the choice is only a convenience */ }
    }
    if (JSON.stringify(params()) !== before) onChange()
  }

  return { period, params, set }
}
