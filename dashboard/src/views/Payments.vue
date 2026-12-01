<!--
  Payments: the business connects its own Moyasar or Tap account (secret key, kept encrypted on the server),
  and sees the payment links the team sent from Live Chat (⚡ › Payment link) with what was paid.
  Server: src/modules/payments (payment.routes, payment.service).
-->
<template>
  <div class="pay-page p-6 max-w-5xl mx-auto pb-28" :dir="isAr ? 'rtl' : 'ltr'">
    <div class="mb-6">
      <h1 class="text-2xl font-bold text-slate-800">{{ isAr ? 'المدفوعات' : 'Payments' }}</h1>
      <p class="text-slate-500 mt-1">{{ isAr ? 'روابط الدفع اللي بيبعتها فريقك من المحادثات. المبلغ بيروح مباشرة لحساب نشاطك على بوابة الدفع.' : 'Payment links your team sends from conversations. The money goes straight to your business\'s gateway account.' }}</p>
    </div>

    <div v-if="loading" class="flex justify-center py-16 text-slate-400"><i class="fas fa-spinner fa-spin text-2xl"></i></div>
    <div v-else-if="loadError" class="card text-center text-slate-500">{{ loadError }}</div>

    <template v-else>
      <!-- ── The gateway ── -->
      <section class="card">
        <div class="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 class="card-title">{{ isAr ? 'بوابة الدفع' : 'Payment gateway' }}</h2>
            <p class="text-sm text-slate-500">{{ isAr ? 'اربط حساب نشاطك مرة وحدة، وبعدها أي موظف بيبعت رابط دفع من ⚡ بالمحادثة.' : 'Connect your business account once; then anyone on the team sends a payment link from ⚡ in the chat.' }}</p>
          </div>
          <span v-if="gateway.connected" class="badge" :class="gateway.live ? 'live' : 'test'">
            <i class="fas" :class="gateway.live ? 'fa-circle-check' : 'fa-flask'"></i>
            {{ gateway.live ? (isAr ? 'مربوطة · دفع حقيقي' : 'Connected · live') : (isAr ? 'مربوطة · وضع تجريبي' : 'Connected · test mode') }}
          </span>
        </div>

        <!-- Connected -->
        <div v-if="gateway.connected && !editingKey" class="connected">
          <div class="gw-logo" :class="gateway.provider">{{ gateway.providerName.charAt(0) }}</div>
          <div class="flex-1 min-w-0">
            <div class="font-bold text-slate-800">{{ gateway.providerName }}</div>
            <div class="text-xs text-slate-500" dir="ltr">{{ gateway.keyHint }}</div>
          </div>
          <button type="button" class="btn-ghost" @click="startKey(gateway.provider)"><i class="fas fa-key"></i> {{ isAr ? 'تغيير المفتاح' : 'Change key' }}</button>
          <button type="button" class="btn-ghost danger" @click="disconnect"><i class="fas fa-link-slash"></i> {{ isAr ? 'فصل' : 'Disconnect' }}</button>
        </div>

        <!-- Connect / change key -->
        <div v-else class="connect">
          <label class="lbl">{{ isAr ? 'البوابة' : 'Gateway' }}</label>
          <div class="providers">
            <button v-for="p in PROVIDERS" :key="p.key" type="button" class="provider" :class="{ on: form.provider === p.key }" @click="form.provider = p.key">
              <span class="gw-logo" :class="p.key">{{ p.name.charAt(0) }}</span>
              <span class="flex flex-col text-start min-w-0">
                <b>{{ p.name }}</b>
                <small>{{ isAr ? p.ar : p.en }}</small>
              </span>
            </button>
          </div>

          <label class="lbl">{{ isAr ? 'المفتاح السري (Secret key)' : 'Secret key' }}</label>
          <input v-model.trim="form.secretKey" type="password" autocomplete="off" spellcheck="false" class="inp" dir="ltr" placeholder="sk_live_…" />
          <p class="hint">
            {{ isAr
              ? `من لوحة تحكم ${providerName(form.provider)}، قسم مفاتيح API (API Keys): انسخ المفتاح السري اللي بيبلش بـ sk_live_. للتجربة بدون دفع حقيقي استخدم sk_test_.`
              : `In your ${providerName(form.provider)} dashboard, API Keys section: copy the secret key that starts with sk_live_. To try it without real payments use sk_test_.` }}
          </p>
          <p class="hint safe"><i class="fas fa-lock"></i> {{ isAr ? 'المفتاح بينحفظ مشفّر وما بيرجع يظهر، ووكيل بيستخدمه بس لإنشاء روابط الدفع ومعرفة حالتها.' : 'The key is stored encrypted and never shown again; Wakeel only uses it to create payment links and read their status.' }}</p>

          <div class="flex gap-2 mt-3 flex-wrap">
            <button type="button" class="btn-primary" :disabled="saving || !form.secretKey" @click="connect">
              <i class="fas" :class="saving ? 'fa-spinner fa-spin' : 'fa-plug'"></i> {{ isAr ? 'تحقق واربط' : 'Check and connect' }}
            </button>
            <button v-if="gateway.connected" type="button" class="btn-ghost" @click="editingKey = false">{{ isAr ? 'إلغاء' : 'Cancel' }}</button>
          </div>
        </div>

        <!-- Settings -->
        <div class="settings">
          <label class="setting">
            <span class="flex-1">
              <b>{{ isAr ? 'العملة' : 'Currency' }}</b>
              <small>{{ isAr ? 'عملة الروابط اللي بيبعتها الفريق' : 'The currency of the links your team sends' }}</small>
            </span>
            <select v-model="form.currency" class="inp setting-select" dir="ltr" @change="gateway.connected && saveSettings()">
              <option v-for="c in gateway.currencies || CURRENCIES" :key="c" :value="c">{{ c }}</option>
            </select>
          </label>
          <label class="setting">
            <span class="flex-1">
              <b>{{ isAr ? 'رسالة تأكيد للعميل' : 'Confirmation to the customer' }}</b>
              <small>{{ isAr ? 'أول ما يدفع بتوصله «وصلتنا دفعتك ✅» بالمحادثة (خلال 24 ساعة من آخر رسالة إله)' : 'When they pay they get "We received your payment ✅" in the conversation (within 24h of their last message)' }}</small>
            </span>
            <input v-model="form.autoReceipt" type="checkbox" class="toggle" @change="gateway.connected && saveSettings()" />
          </label>
        </div>
      </section>

      <!-- ── This month ── -->
      <div class="tiles">
        <div class="tile">
          <span class="tile-ic green"><i class="fas fa-sack-dollar"></i></span>
          <div>
            <small>{{ isAr ? 'تحصّل هالشهر' : 'Collected this month' }}</small>
            <b v-if="!summary.paidThisMonth.length">0</b>
            <b v-for="g in summary.paidThisMonth" :key="g.currency" :dir="isAr ? 'rtl' : 'ltr'">{{ money(g.total, g.currency) }}</b>
          </div>
        </div>
        <div class="tile">
          <span class="tile-ic indigo"><i class="fas fa-receipt"></i></span>
          <div>
            <small>{{ isAr ? 'روابط مدفوعة هالشهر' : 'Links paid this month' }}</small>
            <b>{{ summary.paidThisMonth.reduce((n, g) => n + g.count, 0) }}</b>
          </div>
        </div>
        <div class="tile">
          <span class="tile-ic amber"><i class="fas fa-clock"></i></span>
          <div>
            <small>{{ isAr ? 'بانتظار الدفع' : 'Awaiting payment' }}</small>
            <b>{{ summary.open }}</b>
          </div>
        </div>
      </div>

      <!-- ── Links ── -->
      <section class="card">
        <div class="flex items-center justify-between gap-3 flex-wrap mb-3">
          <h2 class="card-title mb-0">{{ isAr ? 'روابط الدفع' : 'Payment links' }}</h2>
          <div class="tabs">
            <button v-for="f in FILTERS" :key="f.key" type="button" :class="{ on: filter === f.key }" @click="setFilter(f.key)">{{ isAr ? f.ar : f.en }}</button>
          </div>
        </div>

        <div v-if="!links.length" class="empty">
          <i class="fas fa-credit-card"></i>
          <p>{{ isAr ? 'لسا ما في روابط. من أي محادثة: ⚡ › رابط دفع.' : 'No links yet. From any conversation: ⚡ › Payment link.' }}</p>
        </div>
        <div v-else class="rows">
          <div v-for="l in links" :key="l.id" class="row-link">
            <div class="amount" :dir="isAr ? 'rtl' : 'ltr'">{{ money(l.amount, l.currency) }}</div>
            <div class="what min-w-0">
              <b dir="auto">{{ l.description }}</b>
              <small>
                <router-link :to="{ path: '/live-chat', query: { thread: l.threadId } }" class="who" dir="auto">{{ l.contact || (isAr ? 'العميل' : 'Customer') }}</router-link>
                · {{ l.createdByName || (isAr ? 'صاحب الحساب' : 'Owner') }} · {{ when(l.createdAt) }}<template v-if="l.reference"> · {{ isAr ? 'طلب' : 'Order' }} <span dir="auto">{{ l.reference }}</span></template><template v-if="!l.live"> · {{ isAr ? 'تجريبي' : 'test' }}</template>
              </small>
            </div>
            <span class="status" :class="statusOf(l).cls">
              <i :class="statusOf(l).icon"></i> {{ statusOf(l).label }}
              <template v-if="l.status === 'paid' && l.paidAt"> · {{ when(l.paidAt) }}</template>
            </span>
          </div>
        </div>
        <div v-if="pagination.pages > 1" class="pager">
          <button type="button" :disabled="page <= 1" @click="go(page - 1)"><i class="fas" :class="isAr ? 'fa-chevron-right' : 'fa-chevron-left'"></i></button>
          <span>{{ page }} / {{ pagination.pages }}</span>
          <button type="button" :disabled="page >= pagination.pages" @click="go(page + 1)"><i class="fas" :class="isAr ? 'fa-chevron-left' : 'fa-chevron-right'"></i></button>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import Swal from 'sweetalert2'

const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')

const PROVIDERS = [
  { key: 'moyasar', name: 'Moyasar', ar: 'السعودية: مدى وApple Pay والبطاقات', en: 'Saudi Arabia: mada, Apple Pay, cards' },
  { key: 'tap', name: 'Tap', ar: 'الخليج: KNET وBenefit ومدى وApple Pay', en: 'Gulf: KNET, Benefit, mada, Apple Pay' }
]
const CURRENCIES = ['SAR', 'AED', 'KWD', 'BHD', 'QAR', 'OMR', 'JOD', 'EGP', 'USD', 'EUR', 'GBP']
const FILTERS = [
  { key: '', ar: 'الكل', en: 'All' },
  { key: 'open', ar: 'بانتظار الدفع', en: 'Awaiting' },
  { key: 'paid', ar: 'مدفوع', en: 'Paid' },
  { key: 'expired', ar: 'منتهي', en: 'Expired' },
  { key: 'canceled', ar: 'ملغى', en: 'Canceled' }
]
const SYMBOL_AR = { SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', QAR: 'ر.ق', OMR: 'ر.ع', JOD: 'د.أ', EGP: 'ج.م' }

const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
const editingKey = ref(false)
const gateway = ref({ connected: false })
const form = ref({ provider: 'moyasar', secretKey: '', currency: 'SAR', autoReceipt: true })
const links = ref([])
const summary = ref({ paidThisMonth: [], open: 0 })
const pagination = ref({ total: 0, page: 1, pages: 1 })
const filter = ref('')
const page = ref(1)

const providerName = (key) => PROVIDERS.find(p => p.key === key)?.name || ''
const money = (amount, currency) => {
  const d = { KWD: 3, BHD: 3, OMR: 3, JOD: 3 }[currency] ?? 2
  const n = Number(amount).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  return isAr.value && SYMBOL_AR[currency] ? `${n} ${SYMBOL_AR[currency]}` : `${currency} ${n}`
}
const when = (d) => new Intl.DateTimeFormat(isAr.value ? 'ar-u-ca-gregory-nu-latn' : 'en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(d))
const statusOf = (l) => {
  const expired = ['pending', 'failed'].includes(l.status) && new Date(l.expiresAt) < new Date()
  if (l.status === 'paid') return { cls: 'paid', icon: 'fas fa-circle-check', label: isAr.value ? 'مدفوع' : 'Paid' }
  if (l.status === 'refunded') return { cls: 'warn', icon: 'fas fa-rotate-left', label: isAr.value ? 'مسترد' : 'Refunded' }
  if (l.status === 'canceled') return { cls: 'off', icon: 'fas fa-ban', label: isAr.value ? 'ملغى' : 'Canceled' }
  if (l.status === 'expired' || expired) return { cls: 'off', icon: 'fas fa-hourglass-end', label: isAr.value ? 'منتهي' : 'Expired' }
  return { cls: 'open', icon: 'fas fa-clock', label: isAr.value ? 'بانتظار الدفع' : 'Awaiting' }
}

const errorText = (err) => {
  const code = err.response?.data?.error?.code
  const known = {
    PAYMENT_KEY_PUBLISHABLE: isAr.value ? 'هذا المفتاح العام (pk_). الصق المفتاح السري اللي بيبلش بـ sk_.' : 'That is the publishable key (pk_). Paste the secret key that starts with sk_.',
    PAYMENT_KEY_INVALID: isAr.value ? 'البوابة رفضت المفتاح. تأكد إنك نسخت المفتاح السري كامل (بيبلش بـ sk_live_ أو sk_test_).' : 'The gateway refused the key. Make sure you copied the whole secret key (sk_live_ or sk_test_).',
    PAYMENT_ACCOUNT_INACTIVE: isAr.value ? 'حسابك على البوابة لسا مش مفعّل للدفع الحقيقي. جرّب بمفتاح sk_test_ لحد ما يتفعّل.' : 'Your gateway account is not activated for live payments yet. Use an sk_test_ key until it is.',
    PAYMENT_GATEWAY_DOWN: isAr.value ? 'البوابة مش عم ترد هلق. جرّب بعد شوي.' : 'The gateway is not answering right now. Try again shortly.'
  }
  return known[code] || err.response?.data?.error?.message || err.message
}

function applyGateway(g) {
  gateway.value = g
  if (g.connected) form.value = { provider: g.provider, secretKey: '', currency: g.currency, autoReceipt: g.autoReceipt }
}
function startKey(provider) {
  form.value.provider = provider
  form.value.secretKey = ''
  editingKey.value = true
}

async function loadLinks() {
  const data = (await axios.get('/api/v1/payments/links', { params: { status: filter.value || undefined, page: page.value } })).data.data
  links.value = data.links
  summary.value = data.summary
  pagination.value = data.pagination
}
async function load() {
  loading.value = true
  loadError.value = ''
  try {
    applyGateway((await axios.get('/api/v1/payments/gateway')).data.data)
    await loadLinks()
  } catch (err) {
    loadError.value = err.response?.status === 403
      ? (isAr.value ? 'هذه الصفحة لمدراء الحساب.' : 'This page is for account managers.')
      : errorText(err)
  } finally {
    loading.value = false
  }
}
const setFilter = (key) => { filter.value = key; page.value = 1; loadLinks() }
const go = (p) => { page.value = p; loadLinks() }

async function connect() {
  saving.value = true
  try {
    applyGateway((await axios.put('/api/v1/payments/gateway', { ...form.value })).data.data)
    editingKey.value = false
    Swal.fire({ toast: true, position: 'top-end', showConfirmButton: false, timer: 2600, icon: 'success', title: isAr.value ? 'تم ربط بوابة الدفع' : 'Payment gateway connected' })
  } catch (err) {
    Swal.fire({ icon: 'error', title: isAr.value ? 'ما انربطت' : 'Not connected', text: errorText(err), confirmButtonColor: '#FF6600' })
  } finally {
    saving.value = false
  }
}
async function saveSettings() {
  try {
    applyGateway((await axios.put('/api/v1/payments/gateway', { currency: form.value.currency, autoReceipt: form.value.autoReceipt })).data.data)
  } catch (err) {
    Swal.fire({ icon: 'error', title: isAr.value ? 'ما انحفظ' : 'Not saved', text: errorText(err), confirmButtonColor: '#FF6600' })
  }
}
async function disconnect() {
  const ok = await Swal.fire({
    icon: 'warning',
    title: isAr.value ? 'فصل بوابة الدفع؟' : 'Disconnect the payment gateway?',
    text: isAr.value ? 'الروابط اللي انبعتت بتضل شغّالة عند البوابة، بس وكيل ما رح يعرف إذا انْدفعت. والفريق ما رح يقدر يبعت روابط جديدة.' : 'Links already sent keep working at the gateway, but Wakeel will not know when they are paid, and the team cannot send new ones.',
    showCancelButton: true,
    confirmButtonText: isAr.value ? 'نعم، افصلها' : 'Yes, disconnect',
    cancelButtonText: isAr.value ? 'رجوع' : 'Back',
    confirmButtonColor: '#DC2626'
  })
  if (!ok.isConfirmed) return
  try {
    applyGateway((await axios.delete('/api/v1/payments/gateway')).data.data)
    form.value = { provider: 'moyasar', secretKey: '', currency: 'SAR', autoReceipt: true }
  } catch (err) {
    Swal.fire({ icon: 'error', title: isAr.value ? 'تعذّر الفصل' : 'Could not disconnect', text: errorText(err), confirmButtonColor: '#FF6600' })
  }
}

onMounted(load)
</script>

<style scoped>
.card { background: #fff; border: 1px solid #e2e8f0; border-radius: 18px; box-shadow: 0 1px 2px rgba(15, 23, 42, .04); padding: 20px; margin-bottom: 18px; }
.card-title { font-size: 1.02rem; font-weight: 800; color: #0f172a; margin-bottom: 4px; }
.badge { display: inline-flex; align-items: center; gap: 6px; font-size: .75rem; font-weight: 800; padding: 5px 11px; border-radius: 999px; white-space: nowrap; }
.badge.live { background: #dcfce7; color: #15803d; }
.badge.test { background: #fef3c7; color: #b45309; }

.connected { display: flex; align-items: center; gap: 12px; margin-top: 16px; padding: 12px; border: 1px solid #e2e8f0; border-radius: 14px; flex-wrap: wrap; }
.gw-logo { width: 46px; height: 46px; border-radius: 12px; display: grid; place-items: center; font-size: 1.2rem; font-weight: 900; color: #fff; flex-shrink: 0; }
.gw-logo.moyasar { background: linear-gradient(135deg, #1d4ed8, #0f172a); }
.gw-logo.tap { background: linear-gradient(135deg, #0f766e, #134e4a); }

.connect { margin-top: 16px; }
.lbl { display: block; font-size: .8rem; font-weight: 700; color: #475569; margin: 12px 0 6px; }
.providers { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.provider { display: flex; align-items: center; gap: 10px; padding: 10px; border: 1.5px solid #e2e8f0; border-radius: 14px; background: #fff; cursor: pointer; }
.provider.on { border-color: #FF6600; background: #fff7ed; }
.provider b { font-size: .88rem; color: #0f172a; }
.provider small { font-size: .72rem; color: #64748b; }
.inp { width: 100%; padding: 9px 12px; border: 1px solid #cbd5e1; border-radius: 12px; font-size: .9rem; background: #fff; outline: none; font-family: inherit; }
.inp:focus { border-color: #FF6600; box-shadow: 0 0 0 3px rgba(255, 102, 0, .12); }
.hint { margin: 6px 0 0; font-size: .76rem; color: #64748b; line-height: 1.6; }
.hint.safe { color: #15803d; }
.btn-primary { display: inline-flex; align-items: center; gap: 6px; background: #FF6600; color: #fff; border: none; border-radius: 12px; padding: 9px 16px; font-weight: 700; font-size: .86rem; cursor: pointer; }
.btn-primary:disabled { opacity: .5; cursor: not-allowed; }
.btn-ghost { display: inline-flex; align-items: center; gap: 6px; background: #fff; color: #334155; border: 1px solid #e2e8f0; border-radius: 12px; padding: 8px 13px; font-weight: 700; font-size: .8rem; cursor: pointer; }
.btn-ghost.danger { color: #b91c1c; }

.settings { margin-top: 16px; border-top: 1px solid #f1f5f9; padding-top: 6px; }
.setting { display: flex; align-items: center; gap: 12px; padding: 10px 0; cursor: pointer; }
.setting b { display: block; font-size: .88rem; color: #0f172a; }
.setting small { display: block; font-size: .75rem; color: #64748b; line-height: 1.5; }
.setting-select { width: 120px; flex-shrink: 0; }
.toggle { width: 20px; height: 20px; accent-color: #FF6600; flex-shrink: 0; }

.tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 18px; }
.tile { display: flex; align-items: center; gap: 12px; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 14px; }
.tile small { display: block; font-size: .74rem; color: #64748b; }
.tile b { display: block; font-size: 1.2rem; font-weight: 800; color: #0f172a; }
.tile-ic { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; flex-shrink: 0; }
.tile-ic.green { background: #dcfce7; color: #15803d; }
.tile-ic.indigo { background: #e0e7ff; color: #4338ca; }
.tile-ic.amber { background: #fef3c7; color: #b45309; }

.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tabs button { border: 1px solid #e2e8f0; background: #f8fafc; color: #475569; font-size: .76rem; font-weight: 700; border-radius: 999px; padding: 5px 12px; cursor: pointer; }
.tabs button.on { background: #fff7ed; border-color: #FF6600; color: #c2410c; }
.empty { text-align: center; padding: 30px 10px; color: #64748b; }
.empty i { font-size: 1.8rem; color: #cbd5e1; margin-bottom: 8px; }
.rows { display: flex; flex-direction: column; }
.row-link { display: flex; align-items: center; gap: 14px; padding: 12px 4px; border-bottom: 1px solid #f1f5f9; }
.row-link:last-child { border-bottom: none; }
.amount { font-weight: 800; color: #0f172a; min-width: 110px; }
.what { flex: 1; display: flex; flex-direction: column; }
.what b { font-size: .88rem; color: #1e293b; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.what small { font-size: .74rem; color: #64748b; }
.who { color: #FF6600; font-weight: 700; }
.status { font-size: .74rem; font-weight: 800; padding: 4px 10px; border-radius: 999px; white-space: nowrap; }
.status.paid { background: #dcfce7; color: #15803d; }
.status.open { background: #eef2ff; color: #4338ca; }
.status.off { background: #f1f5f9; color: #64748b; }
.status.warn { background: #fef3c7; color: #b45309; }
.pager { display: flex; align-items: center; justify-content: center; gap: 12px; margin-top: 12px; font-size: .85rem; color: #475569; }
.pager button { border: 1px solid #e2e8f0; background: #fff; border-radius: 10px; width: 34px; height: 34px; cursor: pointer; }
.pager button:disabled { opacity: .4; cursor: default; }

@media (max-width: 640px) {
  .pay-page { padding: 0; }
  .card { padding: 16px; border-radius: 16px; }
  .providers, .tiles { grid-template-columns: 1fr; }
  .connected > .flex-1 { flex-basis: calc(100% - 60px); }
  .connected .btn-ghost { flex: 1; justify-content: center; }
  .row-link { flex-wrap: wrap; gap: 4px 10px; }
  .amount { min-width: 0; }
  .what { order: 3; flex-basis: 100%; }
  .status { margin-inline-start: auto; }
  .inp { font-size: 16px; }
}
</style>
