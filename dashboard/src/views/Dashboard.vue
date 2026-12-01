<template>
  <div class="p-4 md:p-6 max-w-6xl mx-auto" :dir="isAr ? 'rtl' : 'ltr'">
    <!-- Header + period -->
    <div class="flex flex-wrap items-end justify-between gap-3 mb-5">
      <div>
        <h1 class="text-2xl font-bold text-slate-800">{{ isAr ? 'لوحة التحكم' : 'Dashboard' }}</h1>
        <p class="text-slate-500 mt-1">{{ isAr ? 'كيف ماشي شغلك على كل القنوات، وكل رقم بيفتح تفاصيله.' : 'How your business is doing across every channel. Each number opens its details.' }}</p>
      </div>
      <div class="inline-flex bg-white border border-slate-200 rounded-xl p-1">
        <button
          v-for="p in presets"
          :key="p.days"
          type="button"
          @click="setDays(p.days)"
          class="px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors border-none cursor-pointer"
          :class="days === p.days ? 'bg-slate-800 text-white' : 'bg-transparent text-slate-500 hover:text-slate-800'"
        >{{ p.label }}</button>
      </div>
    </div>

    <OnboardingChecklist :is-ar="isAr" />

    <div v-if="loading && !data" class="flex justify-center p-16 text-slate-400"><i class="fas fa-spinner fa-spin text-2xl"></i></div>
    <div v-else-if="error" class="card text-center text-slate-500 py-10">
      <i class="fas fa-triangle-exclamation text-2xl text-slate-300 mb-3 block"></i>{{ error }}
      <button type="button" class="block mx-auto mt-4 text-sm font-semibold text-[#FF6600] bg-transparent border-none cursor-pointer" @click="load">{{ isAr ? 'حاول مرة ثانية' : 'Try again' }}</button>
    </div>

    <div v-else-if="data" class="space-y-5 transition-opacity" :class="{ 'opacity-50': loading }">
      <!-- Channels: what works now -->
      <section class="card">
        <div class="flex items-center justify-between gap-3 mb-3">
          <h2 class="card-title !mb-0">{{ isAr ? 'قنواتك' : 'Your channels' }}</h2>
          <span v-if="downCount" class="text-xs font-semibold text-red-600"><i class="fas fa-circle-exclamation"></i> {{ isAr ? `${downCount} مقطوعة` : `${downCount} not working` }}</span>
          <span v-else-if="data.channels.length" class="text-xs font-semibold text-emerald-700"><i class="fas fa-circle-check"></i> {{ isAr ? 'كلها شغّالة' : 'All working' }}</span>
        </div>
        <div v-if="data.channels.length" class="flex flex-wrap gap-2">
          <div v-for="(ch, i) in data.channels" :key="ch.id || ch.type + i" class="channel" :class="{ down: !ch.connected }">
            <i :class="channelIcon(ch.type)" class="channel-icon"></i>
            <div class="min-w-0">
              <div class="channel-type">{{ channelLabel(ch.type) }}</div>
              <div v-if="ch.name" class="channel-name" dir="auto">{{ ch.name }}</div>
            </div>
            <span class="dot" :class="ch.connected ? 'on' : 'off'" :title="ch.connected ? (isAr ? 'شغّالة' : 'Working') : (isAr ? 'مقطوعة' : 'Not working')"></span>
            <router-link v-if="!ch.connected && data.pages.connect" :to="ch.path" class="fix">{{ ch.type === 'webchat' ? (isAr ? 'فعّلها' : 'Turn on') : (isAr ? 'أعد الربط' : 'Reconnect') }}</router-link>
          </div>
        </div>
        <div v-else class="text-sm text-slate-500">
          {{ isAr ? 'ما في قنوات مربوطة بعد.' : 'No channels connected yet.' }}
          <router-link v-if="data.pages.connect" to="/connect-meta" class="font-semibold text-[#FF6600]">{{ isAr ? 'اربط أول قناة' : 'Connect your first channel' }}</router-link>
        </div>
      </section>

      <!-- Conversations -->
      <template v-if="c">
        <p v-if="!c.hasLiveChat" class="text-sm text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-start gap-3">
          <i class="fas fa-circle-info text-slate-400 mt-1"></i>
          <span>{{ isAr
            ? 'المحادثات بتبيّن هون لما تربط قناة محادثات: واتساب الرسمي، أو انستغرام، أو ماسنجر، أو تيك توك، أو نافذة الموقع.'
            : 'Conversations show here once a chat channel is connected: official WhatsApp, Instagram, Messenger, TikTok or the website widget.' }}</span>
        </p>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <component :is="linkOr(data.pages.liveChat)" to="/live-chat" class="tile-link">
            <StatTile :label="isAr ? 'محادثات جديدة' : 'New conversations'" icon="fas fa-comment-medical" :value="fmt.num(c.new)" :delta="c.newChange" :hint="byChannelHint" />
          </component>
          <component :is="linkOr(data.pages.liveChat)" to="/live-chat" class="tile-link">
            <StatTile :label="isAr ? 'بانتظار رد' : 'Awaiting a reply'" icon="fas fa-hourglass-half" :value="fmt.num(c.awaitingReply)" :hint="isAr ? 'العميل كتب آخر شي وما حدا رد' : 'the customer wrote last, no reply yet'" />
          </component>
          <component :is="linkOr(data.pages.ticketAnalytics)" to="/analytics/tickets" class="tile-link">
            <StatTile :label="isAr ? 'متوسط زمن الرد' : 'Avg. reply time'" icon="far fa-clock" :value="fmt.duration(c.avgReplyMinutes)" :delta="c.avgReplyChange" :up-is-good="false" :hint="isAr ? 'من رسالة العميل لرد موظف' : 'customer message → a person\'s reply'" />
          </component>
          <component v-if="p" :is="linkOr(data.pages.payments)" to="/payments" class="tile-link">
            <StatTile v-if="p.connected" :label="p.live ? (isAr ? 'المدفوعات' : 'Payments') : (isAr ? 'المدفوعات (تجريبي)' : 'Payments (test)')" icon="fas fa-credit-card" :value="money(p.collected, p.currency)" :delta="p.collectedChange" :hint="paymentsHint" />
            <StatTile v-else :label="isAr ? 'المدفوعات' : 'Payments'" icon="fas fa-credit-card" value="—" :hint="isAr ? 'اربط ميسّر أو تاب لتستلم الدفع من المحادثة' : 'Connect Moyasar or Tap to get paid from the chat'" />
          </component>
          <component v-else :is="linkOr(data.pages.liveChat)" to="/live-chat" class="tile-link">
            <StatTile :label="isAr ? 'رسائل العملاء' : 'Customer messages'" icon="fas fa-arrow-down" :value="fmt.num(c.customerMessages)" :delta="c.customerMessagesChange" />
          </component>
        </div>

        <div class="grid lg:grid-cols-3 gap-5">
          <section class="card lg:col-span-2 min-w-0">
            <h2 class="card-title">{{ isAr ? 'الرسائل يومياً' : 'Messages per day' }}</h2>
            <p class="card-sub">{{ isAr ? 'رسائل العملاء، وردود الفريق والرسائل التلقائية والمرسلة من الـ API. الحملات بصفحاتها.' : 'Customer messages, and the team\'s replies, automatic replies and API sends. Campaigns are on their own pages.' }}</p>
            <TrendChart :rows="c.daily" :series="trendSeries" :is-ar="isAr" :aria-label="isAr ? 'رسائل العملاء والرسائل المرسلة يومياً' : 'Customer messages and messages sent per day'" />
          </section>

          <div class="space-y-5 min-w-0">
            <WalletCard v-if="w" />
            <DetailsCard />
          </div>
        </div>
      </template>

      <!-- No analytics permission: what they can still use -->
      <div v-else class="grid md:grid-cols-2 gap-5">
        <section v-if="data.pages.liveChat" class="card flex flex-col items-start gap-3">
          <h2 class="card-title !mb-0">{{ isAr ? 'المحادثات' : 'Conversations' }}</h2>
          <p class="text-sm text-slate-500 m-0">{{ isAr ? 'رد على عملائك من كل القنوات بمكان واحد.' : 'Answer your customers from every channel in one place.' }}</p>
          <router-link to="/live-chat" class="primary-link"><i class="fas fa-comments"></i> {{ isAr ? 'افتح المحادثات' : 'Open conversations' }}</router-link>
        </section>
        <WalletCard v-if="w" />
        <DetailsCard v-if="hasDetails" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, h, resolveComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import OnboardingChecklist from '../components/OnboardingChecklist.vue'
import StatTile from '../components/analytics/StatTile.vue'
import TrendChart from '../components/analytics/TrendChart.vue'
import { useAnalyticsFormat } from '../composables/useAnalyticsFormat'

const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')
const fmt = useAnalyticsFormat(isAr)

const DAYS_KEY = 'dashboard.days'
const readDays = () => { try { return Number(localStorage.getItem(DAYS_KEY)) || 7 } catch { return 7 } }
const days = ref([7, 30, 90].includes(readDays()) ? readDays() : 7)
const data = ref(null)
const loading = ref(true)
const error = ref('')

const c = computed(() => data.value?.conversations || null)
const p = computed(() => data.value?.payments || null)
const w = computed(() => data.value?.wallet || null)
const downCount = computed(() => (data.value?.channels || []).filter(ch => !ch.connected).length)

const presets = computed(() => [
  { days: 7, label: isAr.value ? '7 أيام' : '7 days' },
  { days: 30, label: isAr.value ? '30 يوماً' : '30 days' },
  { days: 90, label: isAr.value ? '90 يوماً' : '90 days' }
])

const CHANNELS = {
  whatsapp: { icon: 'fab fa-whatsapp', ar: 'واتساب الرسمي', en: 'WhatsApp (official)' },
  whatsapp_qr: { icon: 'fas fa-qrcode', ar: 'واتساب بالباركود', en: 'WhatsApp (QR)' },
  instagram: { icon: 'fab fa-instagram', ar: 'انستغرام', en: 'Instagram' },
  messenger: { icon: 'fab fa-facebook-messenger', ar: 'ماسنجر', en: 'Messenger' },
  tiktok: { icon: 'fab fa-tiktok', ar: 'تيك توك', en: 'TikTok' },
  webchat: { icon: 'fas fa-globe', ar: 'نافذة الموقع', en: 'Website widget' }
}
const channelIcon = (type) => CHANNELS[type]?.icon || 'fas fa-comment'
const channelLabel = (type) => (CHANNELS[type] ? (isAr.value ? CHANNELS[type].ar : CHANNELS[type].en) : type)

const byChannelHint = computed(() => (c.value?.byChannel || []).slice(0, 2).map(b => `${channelLabel(b.type)} ${fmt.num(b.count)}`).join(' · '))

const SYMBOL_AR = { SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', QAR: 'ر.ق', OMR: 'ر.ع', JOD: 'د.أ', EGP: 'ج.م' }
const money = (amount, currency) => {
  if (amount === null || amount === undefined) return '—'
  const n = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount)
  return isAr.value ? `${n} ${SYMBOL_AR[currency] || currency}` : `${currency} ${n}`
}
const paymentsHint = computed(() => {
  if (!p.value?.connected) return ''
  const parts = [isAr.value ? `${fmt.num(p.value.paidCount)} دفعة` : `${fmt.num(p.value.paidCount)} paid`]
  if (p.value.openLinks) parts.push(isAr.value ? `${fmt.num(p.value.openLinks)} رابط بانتظار الدفع` : `${fmt.num(p.value.openLinks)} awaiting payment`)
  for (const o of p.value.otherCurrencies || []) parts.push(money(o.total, o.currency))
  return parts.join(' · ')
})

const trendSeries = computed(() => [
  { key: 'inbound', label: isAr.value ? 'رسائل العملاء' : 'Customer messages', color: '#FF6600' },
  { key: 'outbound', label: isAr.value ? 'رسائل مرسلة' : 'Messages sent', color: '#334155' }
])

// ── The two side cards (also shown without the conversations) ──
const RouterLink = resolveComponent('RouterLink')
// A tile opens its page only for someone allowed to open it
const linkOr = (allowed) => (allowed ? RouterLink : 'div')
const detailLinks = computed(() => {
  const pg = data.value?.pages || {}
  return [
    pg.metaAnalytics && { to: '/analytics/meta', icon: 'fab fa-whatsapp', ar: 'تحليلات واتساب الرسمي', en: 'Official WhatsApp analytics', subAr: 'الوصول والقراءة والحملات وأوقات الذروة', subEn: 'Delivery, reads, campaigns, peak hours' },
    pg.qrAnalytics && { to: '/analytics/qr', icon: 'fas fa-qrcode', ar: 'تحليلات الباركود', en: 'QR analytics', subAr: 'الرسائل والحملات وأسباب الفشل', subEn: 'Messages, campaigns, failure reasons' },
    pg.ticketAnalytics && { to: '/analytics/tickets', icon: 'fas fa-ticket', ar: 'تحليلات التذاكر', en: 'Ticket analytics', subAr: 'سرعة الاستلام والرد، ولكل موظف', subEn: 'Pick-up and reply times, per agent' },
    pg.payments && { to: '/payments', icon: 'fas fa-credit-card', ar: 'المدفوعات', en: 'Payments', subAr: 'كل روابط الدفع وحالتها', subEn: 'Every payment link and its status' }
  ].filter(Boolean)
})
const hasDetails = computed(() => detailLinks.value.length > 0)

const DetailsCard = () => (hasDetails.value
  ? h('section', { class: 'card' }, [
    h('h2', { class: 'card-title' }, isAr.value ? 'التفاصيل' : 'Details'),
    h('div', { class: 'flex flex-col gap-1 mt-2' }, detailLinks.value.map(l => h(RouterLink, { to: l.to, class: 'detail-link' }, () => [
      h('i', { class: `${l.icon} detail-icon` }),
      h('span', { class: 'min-w-0 flex-1' }, [
        h('span', { class: 'detail-title' }, isAr.value ? l.ar : l.en),
        h('span', { class: 'detail-sub' }, isAr.value ? l.subAr : l.subEn)
      ]),
      h('i', { class: `fas ${isAr.value ? 'fa-chevron-left' : 'fa-chevron-right'} detail-arrow` })
    ])))
  ])
  : null)

const WalletCard = () => (w.value
  ? h('section', { class: 'card' }, [
    h('h2', { class: 'card-title' }, isAr.value ? 'المحفظة' : 'Wallet'),
    h('div', { class: 'wallet-balance' }, money(w.value.balance, w.value.currency)),
    h('p', { class: 'wallet-line' }, [
      isAr.value ? `انصرف بآخر ${presets.value.find(x => x.days === days.value)?.label || days.value}: ` : `Spent in the last ${days.value} days: `,
      h('b', money(w.value.spent, w.value.currency))
    ]),
    h('p', { class: 'wallet-note' }, isAr.value ? 'الحملات ورسوم القنوات، بعد استرداد الرسائل اللي ما وصلت.' : 'Campaigns and channel fees, after refunds of undelivered messages.'),
    data.value?.pages?.billing ? h(RouterLink, { to: '/billing', class: 'primary-link mt-3' }, () => [h('i', { class: 'fas fa-wallet' }), ' ', isAr.value ? 'اشحن أو شوف الصرف' : 'Top up or see spending']) : null
  ])
  : null)

// ── Loading ──
async function load() {
  loading.value = true
  error.value = ''
  try {
    data.value = (await axios.get('/api/dashboard/overview', { params: { days: days.value } })).data.data
  } catch (e) {
    error.value = e?.response?.data?.error?.message || e?.response?.data?.message || (isAr.value ? 'ما قدرنا نجيب الأرقام.' : 'Could not load the numbers.')
  } finally {
    loading.value = false
  }
}

function setDays(n) {
  if (days.value === n) return
  days.value = n
  try { localStorage.setItem(DAYS_KEY, String(n)) } catch { /* the choice is only a convenience */ }
  load()
}

// Keeps the saved account (plan, features, connection status) fresh for the rest of the app
async function refreshTenant() {
  try {
    const me = (await axios.get('/api/auth/me')).data?.data
    if (me) localStorage.setItem('tenant', JSON.stringify(me))
  } catch { /* the page works without it */ }
}

onMounted(() => {
  load()
  refreshTenant()
})
</script>

<style scoped>
.card {
  background: white;
  border: 1px solid #e2e8f0;
  border-radius: 18px;
  padding: 18px 20px;
}
.card-title { font-size: 1rem; font-weight: 700; color: #0f172a; margin: 0 0 4px; }
.card-sub { font-size: 0.75rem; color: #94a3b8; margin: 0 0 14px; }

.channel {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #f8fafc;
  min-width: 0;
  max-width: 100%;
}
.channel.down { background: #fef2f2; border-color: #fecaca; }
.channel-icon { font-size: 1.1rem; color: #334155; width: 18px; text-align: center; }
.channel-type { font-size: 0.8rem; font-weight: 700; color: #0f172a; }
.channel-name { font-size: 0.72rem; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 160px; }
.dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; }
.dot.on { background: #16a34a; }
.dot.off { background: #dc2626; }
.fix { font-size: 0.75rem; font-weight: 700; color: #dc2626; text-decoration: none; white-space: nowrap; }
.fix:hover { text-decoration: underline; }

.tile-link { display: block; text-decoration: none; color: inherit; border-radius: 16px; transition: transform 0.15s, box-shadow 0.15s; min-width: 0; }
a.tile-link:hover { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(15, 23, 42, 0.06); }
.tile-link :deep(.stat-tile) { height: 100%; }

:deep(.detail-link) {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px;
  border-radius: 12px;
  text-decoration: none;
  color: inherit;
}
:deep(.detail-link:hover) { background: #f8fafc; }
:deep(.detail-icon) { width: 32px; height: 32px; border-radius: 10px; background: #fff3eb; color: #ff6600; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
:deep(.detail-title) { display: block; font-size: 0.85rem; font-weight: 700; color: #0f172a; }
:deep(.detail-sub) { display: block; font-size: 0.72rem; color: #64748b; }
:deep(.detail-arrow) { color: #cbd5e1; font-size: 0.75rem; }

:deep(.wallet-balance) { font-size: 1.6rem; font-weight: 700; color: #0f172a; margin: 6px 0 4px; }
:deep(.wallet-line) { font-size: 0.85rem; color: #334155; margin: 0; }
:deep(.wallet-note) { font-size: 0.72rem; color: #94a3b8; margin: 4px 0 0; }
:deep(.primary-link) { display: inline-flex; align-items: center; gap: 8px; font-size: 0.85rem; font-weight: 700; color: #ff6600; text-decoration: none; }
:deep(.primary-link:hover) { text-decoration: underline; }
</style>
