<template>
  <div class="p-6 max-w-5xl mx-auto pb-28" :dir="isAr ? 'rtl' : 'ltr'">
    <div class="mb-6">
      <h1 class="text-2xl font-bold text-slate-800">{{ isAr ? 'متجري (سلة)' : 'My store (Salla)' }}</h1>
      <p class="text-slate-500 mt-1 max-w-2xl leading-relaxed">{{ isAr
        ? 'اربط متجرك في سلة بوكيل: تصل لعملائك إشعارات طلباتهم على واتساب تلقائياً، وتأكيد الدفع عند الاستلام، وتذكير السلات المتروكة، وطلب التقييم.'
        : 'Link your Salla store to Wakeel: your customers get their order updates on WhatsApp automatically, cash-on-delivery confirmation, abandoned cart reminders and review requests.' }}</p>
    </div>

    <div v-if="loading" class="flex justify-center py-16 text-slate-400"><i class="fas fa-spinner fa-spin text-2xl"></i></div>

    <template v-else>
      <!-- Linking -->
      <section class="card">
        <h2 class="card-title"><span class="num">1</span>{{ stores.length ? (isAr ? 'ربط متجر آخر' : 'Link another store') : (isAr ? 'اربط متجرك' : 'Link your store') }}</h2>
        <ol class="how">
          <li>{{ isAr ? 'ثبّت تطبيق «وكيل» من متجر تطبيقات سلة على متجرك.' : 'Install the "Wakeel" app on your store from the Salla app store.' }}</li>
          <li>{{ isAr ? 'اضغط «رمز الربط» هنا وانسخ الرمز.' : 'Press "Link code" here and copy the code.' }}</li>
          <li>{{ isAr ? 'في لوحة سلة: التطبيقات المثبتة ← وكيل ← الإعدادات، والصق الرمز في «رمز الربط من وكيل» واحفظ.' : 'In Salla: Installed apps → Wakeel → Settings, paste the code in "Wakeel link code" and save.' }}</li>
        </ol>
        <div v-if="!linkCode" class="mt-3">
          <button type="button" class="save" :disabled="busy" @click="makeCode"><i class="fas fa-link"></i>{{ isAr ? 'رمز الربط' : 'Link code' }}</button>
        </div>
        <div v-else class="mt-3">
          <div class="code" dir="ltr"><code class="big">{{ linkCode.code }}</code><button type="button" class="copy" @click="copy(linkCode.code)"><i class="far fa-copy"></i>{{ isAr ? 'نسخ' : 'Copy' }}</button></div>
          <p class="note"><i class="fas fa-spinner fa-spin"></i>{{ isAr ? `بانتظار حفظ الرمز في سلة… الرمز صالح حتى ${clock(linkCode.expiresAt)}، ويُستخدم مرة واحدة.` : `Waiting for the code to be saved in Salla… valid until ${clock(linkCode.expiresAt)}, once.` }}</p>
        </div>
      </section>

      <div v-if="stores.length > 1" class="flex flex-wrap gap-2 mb-4">
        <button v-for="s in stores" :key="s.id" type="button" class="pill" :class="{ on: s.id === currentId }" @click="select(s.id)">{{ s.store.name || s.store.domain || s.id }}</button>
      </div>

      <template v-if="current && form">
        <!-- Store -->
        <section class="card flex flex-wrap items-center justify-between gap-3">
          <div>
            <div class="font-bold text-slate-800 text-lg">{{ current.store.name || (isAr ? 'متجرك في سلة' : 'Your Salla store') }}</div>
            <div class="text-sm text-slate-500" dir="ltr">{{ current.store.domain }}</div>
            <div class="mt-2 flex flex-wrap gap-2">
              <span class="badge" :class="current.status === 'ACTIVE' ? 'ok' : 'warn'">{{ current.status === 'ACTIVE' ? (isAr ? 'مربوط' : 'Linked') : (isAr ? 'يحتاج إعادة تثبيت التطبيق في سلة' : 'Reinstall the app in Salla') }}</span>
              <span v-if="current.subscription?.plan" class="badge">{{ current.subscription.plan }}</span>
            </div>
          </div>
          <label class="row">
            <Switch :on="form.enabled" @toggle="form.enabled = !form.enabled" />
            <span class="row-title">{{ form.enabled ? (isAr ? 'الرسائل تعمل' : 'Messages on') : (isAr ? 'الرسائل متوقفة' : 'Messages off') }}</span>
          </label>
        </section>

        <!-- Number -->
        <section class="card">
          <h2 class="card-title"><span class="num">2</span>{{ isAr ? 'الرقم الذي تخرج منه الرسائل' : 'The number messages go from' }}</h2>
          <select v-model="form.channelId" class="inp max-w-md">
            <option :value="null">{{ isAr ? '— اختر رقماً —' : '— Pick a number —' }}</option>
            <option v-for="n in numbers" :key="n.id" :value="n.id">{{ n.label }}</option>
          </select>
          <p v-if="selectedNumber?.providerType === 'BAILEYS'" class="note warn"><i class="fas fa-triangle-exclamation"></i>{{ isAr
            ? 'رقم مربوط بالباركود (QR): الرسائل تخرج كنص عادي، وتأكيد الطلب يطلب من العميل أن يرسل 1 أو 2. الرسائل التلقائية الكثيرة من رقم QR قد تعرّضه للحظر من واتساب. الواجهة الرسمية أكثر أماناً.'
            : 'A QR number: messages go as plain text, and order confirmation asks the customer to send 1 or 2. Many automatic messages from a QR number can get it banned by WhatsApp. The official API is safer.' }}</p>
          <p v-else-if="selectedNumber?.providerType === 'META_CLOUD'" class="note"><i class="fas fa-circle-info"></i>{{ isAr
            ? 'رقم رسمي: كل رسالة تصبح قالباً يُرسل لميتا للموافقة عند الحفظ، وتبدأ بالخروج بعد موافقتها (عادةً خلال دقائق إلى ساعات). ميتا تحاسب على الرسائل من بطاقتك مباشرة.'
            : 'Official number: each message becomes a template sent to Meta for approval when you save, and goes out once approved (usually minutes to hours). Meta bills messages to your card directly.' }}</p>
        </section>

        <!-- Messages -->
        <section class="card">
          <h2 class="card-title"><span class="num">3</span>{{ isAr ? 'الرسائل' : 'Messages' }}</h2>
          <p class="text-xs text-slate-500 -mt-2 mb-3 leading-relaxed">{{ isAr ? 'تقدر تستخدم في النص:' : 'You can use in the text:' }}
            <code v-for="s in slotHelp" :key="s.k" class="slot" :title="s.t">{{ '{' + s.k + '}' }}</code>
          </p>

          <MessageRow :label="isAr ? 'استلام الطلب' : 'Order received'" :model="form.orderCreated" :tpl="tpl('orderCreated')" />
          <MessageRow v-for="k in statusKeys" :key="k" :label="statusLabel(k)" :model="form.statuses[k]" :tpl="tpl('status:' + k)" />

          <div class="block">
            <label class="row"><Switch :on="form.cod.enabled" @toggle="form.cod.enabled = !form.cod.enabled" /><span class="row-title">{{ isAr ? 'تأكيد طلبات الدفع عند الاستلام' : 'Cash-on-delivery confirmation' }}</span><TplBadge :tpl="tpl('cod')" /></label>
            <template v-if="form.cod.enabled">
              <p class="row-desc mb-2">{{ isAr ? 'يُرسل بدل رسالة «استلام الطلب» لطلبات الدفع عند الاستلام، بزرّين: تأكيد وإلغاء. ردّ العميل يغيّر حالة الطلب في سلة.' : 'Sent instead of "Order received" for cash-on-delivery orders, with two buttons. The answer changes the order status in Salla.' }}</p>
              <textarea v-model="form.cod.text" class="inp" rows="2" maxlength="700"></textarea>
              <div class="grid sm:grid-cols-2 gap-3 mt-3">
                <label class="field"><span>{{ isAr ? 'عند التأكيد تصبح الحالة' : 'When confirmed, status' }}</span>
                  <select v-model="form.cod.confirmStatus" class="inp"><option v-for="s in statusOptions" :key="s.value" :value="s.value">{{ s.label }}</option></select></label>
                <label class="field"><span>{{ isAr ? 'عند الإلغاء تصبح الحالة' : 'When canceled, status' }}</span>
                  <select v-model="form.cod.cancelStatus" class="inp"><option v-for="s in statusOptions" :key="s.value" :value="s.value">{{ s.label }}</option></select></label>
                <label class="field"><span>{{ isAr ? 'الرد بعد التأكيد' : 'Reply after confirming' }}</span><textarea v-model="form.cod.confirmedText" class="inp" rows="2"></textarea></label>
                <label class="field"><span>{{ isAr ? 'الرد بعد الإلغاء' : 'Reply after canceling' }}</span><textarea v-model="form.cod.canceledText" class="inp" rows="2"></textarea></label>
              </div>
            </template>
          </div>
        </section>

        <!-- Marketing -->
        <section class="card">
          <h2 class="card-title"><span class="num">4</span>{{ isAr ? 'السلات المتروكة وطلب التقييم' : 'Abandoned carts and review requests' }}</h2>
          <label class="row mb-4">
            <input type="checkbox" v-model="form.marketingConsent" class="mt-1" />
            <span class="row-desc">{{ isAr
              ? 'أؤكد أن عملائي وافقوا على استقبال رسائل واتساب من متجري (مثلاً بخانة موافقة عند الطلب). هذه رسائل تسويقية، وواتساب يمنع إرسالها لمن لم يوافق.'
              : 'I confirm my customers agreed to receive WhatsApp messages from my store (e.g. a consent box at checkout). These are marketing messages, which WhatsApp forbids sending to people who did not agree.' }}</span>
          </label>
          <div class="block">
            <label class="row"><Switch :on="form.carts.enabled" @toggle="form.carts.enabled = !form.carts.enabled" /><span class="row-title">{{ isAr ? 'تذكير السلة المتروكة' : 'Abandoned cart reminders' }}</span></label>
            <template v-if="form.carts.enabled">
              <div v-for="(step, i) in form.carts.steps" :key="i" class="step">
                <div class="flex flex-wrap items-center gap-2 mb-2 text-sm">
                  <b>{{ isAr ? `التذكير ${i + 1}` : `Reminder ${i + 1}` }}</b>
                  <span>{{ isAr ? 'بعد' : 'after' }}</span>
                  <input v-model.number="step.afterMinutes" type="number" min="30" class="inp w-24" />
                  <span>{{ isAr ? 'دقيقة' : 'minutes' }}</span>
                  <TplBadge :tpl="tpl('cart:' + i)" />
                  <button v-if="form.carts.steps.length > 1" type="button" class="mini" @click="form.carts.steps.splice(i, 1)"><i class="far fa-trash-can"></i></button>
                </div>
                <textarea v-model="step.text" class="inp" rows="2" maxlength="700"></textarea>
                <input v-if="(step.text || '').includes('{coupon}')" v-model="step.coupon" class="inp mt-2 max-w-xs" dir="ltr" :placeholder="isAr ? 'كود الخصم' : 'Discount code'" />
              </div>
              <button v-if="form.carts.steps.length < 3" type="button" class="ghost mt-2" @click="addStep"><i class="fas fa-plus"></i>{{ isAr ? 'تذكير آخر' : 'Another reminder' }}</button>
            </template>
          </div>
          <div class="block">
            <label class="row"><Switch :on="form.review.enabled" @toggle="form.review.enabled = !form.review.enabled" /><span class="row-title">{{ isAr ? 'طلب التقييم بعد التوصيل' : 'Review request after delivery' }}</span><TplBadge :tpl="tpl('review')" /></label>
            <template v-if="form.review.enabled">
              <div class="flex items-center gap-2 my-2 text-sm"><span>{{ isAr ? 'بعد التوصيل بـ' : 'after delivery by' }}</span><input v-model.number="form.review.afterHours" type="number" min="1" class="inp w-24" /><span>{{ isAr ? 'ساعة' : 'hours' }}</span></div>
              <textarea v-model="form.review.text" class="inp" rows="2" maxlength="700"></textarea>
            </template>
          </div>
        </section>

        <!-- Activity -->
        <section class="card">
          <h2 class="card-title"><span class="num">5</span>{{ isAr ? 'آخر ما حدث' : 'Latest activity' }}</h2>
          <p v-if="!current.activity.length" class="text-sm text-slate-500">{{ isAr ? 'لا شيء بعد. أول طلب في متجرك يظهر هنا.' : 'Nothing yet. Your store\'s first order shows here.' }}</p>
          <ul class="activity">
            <li v-for="(a, i) in current.activity.slice(0, 20)" :key="i">
              <span class="dot" :class="a.sent === false ? 'bg-amber-400' : 'bg-emerald-500'"></span>
              <span class="flex-1">{{ activityLabel(a) }}<span v-if="a.order"> · #{{ a.order }}</span><span v-if="a.sent === false" class="text-amber-700"> · {{ reasonLabel(a.reason) }}</span></span>
              <span class="text-xs text-slate-400">{{ clock(a.at) }}</span>
            </li>
          </ul>
        </section>

        <section class="card flex flex-wrap items-center justify-end gap-3">
          <button type="button" class="danger" @click="unlink"><i class="fas fa-link-slash"></i>{{ isAr ? 'فصل المتجر عن هذا الحساب' : 'Unlink the store' }}</button>
        </section>

        <div class="savebar mt-5">
          <span class="text-sm text-slate-500">{{ dirty ? (isAr ? 'لديك تغييرات غير محفوظة' : 'Unsaved changes') : (isAr ? 'كل التغييرات محفوظة' : 'All saved') }}</span>
          <button type="button" class="save" :disabled="saving || !dirty" @click="save"><i class="fas" :class="saving ? 'fa-spinner fa-spin' : 'fa-check'"></i>{{ isAr ? 'حفظ' : 'Save' }}</button>
        </div>
      </template>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, h } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import Swal from 'sweetalert2'

const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')

const Switch = (props, { emit }) => h('button', { type: 'button', class: ['switch', { on: props.on }], role: 'switch', 'aria-checked': String(!!props.on), onClick: (e) => { e.preventDefault(); emit('toggle') } }, [h('span', { class: 'knob' })])
Switch.props = ['on']
Switch.emits = ['toggle']

const TPL_LABELS = { APPROVED: ['معتمد من ميتا', 'Approved by Meta', 'ok'], PENDING: ['بانتظار موافقة ميتا', 'Waiting for Meta', 'warn'], REJECTED: ['رفضته ميتا: عدّل النص', 'Rejected by Meta: edit the text', 'bad'], FAILED: ['لم يُرسل لميتا', 'Not sent to Meta', 'bad'] }
const TplBadge = (props) => {
  const t = props.tpl
  if (!t?.status || !TPL_LABELS[t.status]) return null
  const [ar, en, cls] = TPL_LABELS[t.status]
  return h('span', { class: ['badge', cls], title: t.reason || '' }, isAr.value ? ar : en)
}
TplBadge.props = ['tpl']

const MessageRow = (props) => h('div', { class: 'block' }, [
  h('label', { class: 'row' }, [
    h(Switch, { on: props.model.enabled, onToggle: () => { props.model.enabled = !props.model.enabled } }),
    h('span', { class: 'row-title' }, props.label),
    h(TplBadge, { tpl: props.tpl })
  ]),
  props.model.enabled ? h('textarea', { class: 'inp mt-2', rows: 2, maxlength: 700, value: props.model.text, onInput: (e) => { props.model.text = e.target.value } }) : null
])
MessageRow.props = ['label', 'model', 'tpl']

const loading = ref(true)
const busy = ref(false)
const saving = ref(false)
const stores = ref([])
const channels = ref([])
const statuses = ref([])
const currentId = ref(null)
const form = ref(null)
const saved = ref('')
const linkCode = ref(null)
let pollTimer = null

const statusKeys = ['in_progress', 'shipped', 'delivered', 'canceled']
const statusLabel = (k) => ({ in_progress: isAr.value ? 'قيد التنفيذ' : 'In progress', shipped: isAr.value ? 'تم الشحن' : 'Shipped', delivered: isAr.value ? 'تم التوصيل' : 'Delivered', canceled: isAr.value ? 'تم الإلغاء' : 'Canceled' })[k]
const slotHelp = computed(() => [
  { k: 'name', t: isAr.value ? 'اسم العميل' : 'Customer name' }, { k: 'order', t: isAr.value ? 'رقم الطلب' : 'Order number' },
  { k: 'amount', t: isAr.value ? 'المبلغ' : 'Amount' }, { k: 'tracking', t: isAr.value ? 'رقم التتبع' : 'Tracking number' },
  { k: 'link', t: isAr.value ? 'رابط الطلب أو السلة' : 'Order or cart link' }, { k: 'coupon', t: isAr.value ? 'كود الخصم' : 'Discount code' },
  { k: 'store', t: isAr.value ? 'اسم المتجر' : 'Store name' }
])

const current = computed(() => stores.value.find(s => s.id === currentId.value) || null)
const numbers = computed(() => channels.value
  .filter(c => ['META_CLOUD', 'BAILEYS'].includes(c.providerType))
  .map(c => ({ id: c.id, providerType: c.providerType, label: `${c.displayPhoneNumber || c.phoneNumber || c.name || c.id} · ${c.providerType === 'META_CLOUD' ? (isAr.value ? 'رسمي' : 'official') : 'QR'}` })))
const selectedNumber = computed(() => numbers.value.find(n => n.id === form.value?.channelId) || null)
const statusOptions = computed(() => statuses.value.length ? statuses.value : statusKeys.map(k => ({ value: k, label: statusLabel(k) })))
const dirty = computed(() => !!form.value && JSON.stringify(form.value) !== saved.value)
const tpl = (key) => (selectedNumber.value?.providerType === 'META_CLOUD' ? current.value?.templates?.[key] : null)

const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.error || err?.message || ''
const toast = (icon, title) => Swal.fire({ toast: true, position: 'top-end', showConfirmButton: false, timer: 2500, icon, title })
const clock = (at) => (at ? new Intl.DateTimeFormat(isAr.value ? 'ar-u-nu-latn' : 'en', { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' }).format(new Date(at)) : '')

const ACTIVITY = {
  installed: ['ثُبّت التطبيق', 'App installed'], linked: ['رُبط المتجر بحسابك', 'Store linked'], link_failed: ['رمز ربط خاطئ أو منتهي', 'Wrong or expired link code'], removed: ['حُذف التطبيق من سلة', 'App removed from Salla'],
  orderCreated: ['رسالة استلام الطلب', 'Order received message'], cod: ['سؤال تأكيد الدفع عند الاستلام', 'Cash-on-delivery question'],
  'cod:confirmed': ['العميل أكّد الطلب', 'Customer confirmed'], 'cod:canceled': ['العميل ألغى الطلب', 'Customer canceled'], review: ['طلب التقييم', 'Review request']
}
const activityLabel = (a) => {
  if (ACTIVITY[a.kind]) return ACTIVITY[a.kind][isAr.value ? 0 : 1]
  if (a.kind?.startsWith('status:')) return `${isAr.value ? 'رسالة الحالة' : 'Status message'}: ${statusLabel(a.kind.slice(7)) || a.kind.slice(7)}`
  if (a.kind?.startsWith('cart:')) return `${isAr.value ? 'تذكير السلة' : 'Cart reminder'} ${Number(a.kind.slice(5)) + 1}`
  return a.kind
}
const REASONS = { NO_PHONE: ['لا يوجد جوال للعميل', 'No customer mobile'], NO_NUMBER: ['لم يُختر رقم الإرسال', 'No sending number'], TEMPLATE_PENDING: ['القالب بانتظار موافقة ميتا', 'Template waiting for Meta'], TEMPLATE_REJECTED: ['رفضت ميتا القالب', 'Meta rejected the template'], TEMPLATE_FAILED: ['تعذّر إرسال القالب لميتا', 'Template not sent to Meta'], SEND_FAILED: ['فشل الإرسال', 'Sending failed'] }
const reasonLabel = (r) => (REASONS[r] ? REASONS[r][isAr.value ? 0 : 1] : r || '')

function select(id) {
  const s = stores.value.find(x => x.id === id)
  if (!s) return
  currentId.value = id
  form.value = JSON.parse(JSON.stringify(s.settings))
  saved.value = JSON.stringify(form.value)
  statuses.value = []
  axios.get(`/api/v1/stores/${id}/statuses`).then(r => { statuses.value = (r.data.data || []).map(x => ({ value: x.value, label: x.label })) }).catch(() => {})
}

async function load() {
  try {
    const [res, ch] = await Promise.all([axios.get('/api/v1/stores'), axios.get('/api/v1/channels?include=qr').catch(() => ({ data: { data: [] } }))])
    const before = stores.value.length
    stores.value = res.data.data || []
    channels.value = ch.data.data || []
    if (stores.value.length && (!currentId.value || stores.value.length !== before)) select(stores.value[stores.value.length - 1].id)
  } catch (err) {
    toast('error', errorText(err))
  } finally {
    loading.value = false
  }
}

async function makeCode() {
  busy.value = true
  try {
    linkCode.value = (await axios.post('/api/v1/stores/link-code', { platform: 'salla' })).data.data
    const count = stores.value.length
    clearInterval(pollTimer)
    // Waits for the store to appear (the code saved in Salla), until the code expires
    pollTimer = setInterval(async () => {
      if (!linkCode.value || Date.now() > new Date(linkCode.value.expiresAt).getTime()) { clearInterval(pollTimer); linkCode.value = null; return }
      const res = await axios.get('/api/v1/stores').catch(() => null)
      if (res && (res.data.data || []).length > count) {
        clearInterval(pollTimer)
        linkCode.value = null
        await load()
        toast('success', isAr.value ? 'تم ربط متجرك' : 'Your store is linked')
      }
    }, 5000)
  } catch (err) {
    toast('error', errorText(err))
  } finally {
    busy.value = false
  }
}

function addStep() {
  const last = form.value.carts.steps[form.value.carts.steps.length - 1]
  form.value.carts.steps.push({ afterMinutes: (last?.afterMinutes || 60) * 2, text: '' })
}

async function save() {
  saving.value = true
  try {
    const res = await axios.put(`/api/v1/stores/${currentId.value}/settings`, form.value)
    const i = stores.value.findIndex(s => s.id === currentId.value)
    stores.value[i] = res.data.data
    select(res.data.data.id)
    toast('success', selectedNumber.value?.providerType === 'META_CLOUD' ? (isAr.value ? 'تم الحفظ، وأُرسلت القوالب لميتا' : 'Saved, templates sent to Meta') : (isAr.value ? 'تم الحفظ' : 'Saved'))
  } catch (err) {
    Swal.fire({ icon: 'error', title: isAr.value ? 'لم يُحفظ' : 'Not saved', text: errorText(err) })
  } finally {
    saving.value = false
  }
}

async function unlink() {
  const ok = await Swal.fire({ icon: 'warning', title: isAr.value ? 'فصل المتجر؟' : 'Unlink the store?', text: isAr.value ? 'تتوقف الرسائل لعملاء هذا المتجر. يبقى التطبيق مثبتاً في سلة، وتقدر تربطه من جديد برمز.' : 'Messages to this store\'s customers stop. The app stays installed in Salla and can be linked again with a code.', showCancelButton: true, confirmButtonText: isAr.value ? 'فصل' : 'Unlink', cancelButtonText: isAr.value ? 'إلغاء' : 'Cancel', confirmButtonColor: '#dc2626' })
  if (!ok.isConfirmed) return
  try {
    await axios.delete(`/api/v1/stores/${currentId.value}`)
    currentId.value = null
    form.value = null
    await load()
  } catch (err) {
    toast('error', errorText(err))
  }
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('success', isAr.value ? 'تم النسخ' : 'Copied') } catch { Swal.fire({ input: 'text', inputValue: text }) }
}

onMounted(load)
onBeforeUnmount(() => clearInterval(pollTimer))
</script>

<style scoped>
.card { background: white; border: 1px solid #e2e8f0; border-radius: 16px; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); padding: 20px; margin-bottom: 16px; }
.card-title { display: flex; align-items: center; gap: 10px; font-weight: 800; color: #1e293b; font-size: 15px; margin-bottom: 14px; }
.num { width: 24px; height: 24px; border-radius: 8px; background: #fff7ed; color: #ea580c; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; }
.how { margin: 0; padding-inline-start: 20px; font-size: 13.5px; color: #334155; line-height: 1.9; }
.field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: #334155; font-weight: 600; }
.inp { width: 100%; padding: 8px 11px; border: 1px solid #cbd5e1; border-radius: 10px; font-size: 13px; background: white; outline: none; color: #0f172a; font-weight: 400; }
.inp:focus { border-color: #FF6600; box-shadow: 0 0 0 3px rgba(255, 102, 0, 0.12); }
.inp.w-24 { width: 6rem; }
.row { display: flex; gap: 12px; align-items: center; cursor: pointer; flex-wrap: wrap; }
.row-title { font-weight: 700; font-size: 14px; color: #1e293b; }
.row-desc { display: block; font-size: 12.5px; color: #64748b; line-height: 1.65; }
.block { padding: 14px 0; border-top: 1px solid #f1f5f9; }
.block:first-of-type { border-top: 0; }
.step { background: #f8fafc; border-radius: 12px; padding: 12px; margin-top: 10px; }
.note { display: flex; gap: 8px; margin-top: 12px; font-size: 12px; color: #475569; background: #f8fafc; border-radius: 10px; padding: 10px 12px; line-height: 1.65; }
.note i { color: #3b82f6; margin-top: 3px; }
.note.warn { background: #fffbeb; color: #92400e; }
.note.warn i { color: #d97706; }
.code { display: flex; align-items: center; gap: 10px; background: #0f172a; color: #e2e8f0; border-radius: 12px; padding: 12px 14px; max-width: 420px; }
.code code { flex: 1; font-size: 13px; }
.code code.big { font-size: 22px; letter-spacing: 2px; font-weight: 700; }
.copy { display: inline-flex; align-items: center; gap: 6px; background: #1e293b; color: white; border: 1px solid #334155; border-radius: 8px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
.slot { background: #fff7ed; color: #c2410c; border-radius: 6px; padding: 1px 6px; margin-inline-start: 4px; font-size: 12px; direction: ltr; display: inline-block; }
.badge { display: inline-flex; align-items: center; border-radius: 999px; padding: 2px 9px; font-size: 11.5px; font-weight: 700; background: #f1f5f9; color: #475569; }
.badge.ok { background: #dcfce7; color: #166534; }
.badge.warn { background: #fef3c7; color: #92400e; }
.badge.bad { background: #fee2e2; color: #991b1b; }
.pill { padding: 7px 14px; border-radius: 999px; border: 1px solid #e2e8f0; background: white; color: #334155; font-size: 13px; font-weight: 600; cursor: pointer; }
.pill.on { border-color: #FF6600; background: #fff7ed; color: #c2410c; }
.activity { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; font-size: 13px; color: #334155; }
.activity li { display: flex; gap: 8px; align-items: center; }
.activity .dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.ghost { display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 10px; border: 1px solid #cbd5e1; background: white; color: #334155; font-size: 13px; font-weight: 600; cursor: pointer; }
.mini { border: 1px solid #e2e8f0; background: white; border-radius: 6px; padding: 2px 7px; color: #64748b; cursor: pointer; }
.danger { display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 10px; border: 1px solid #fecaca; background: white; color: #dc2626; font-size: 13px; font-weight: 600; cursor: pointer; }
.save { display: inline-flex; align-items: center; gap: 8px; padding: 9px 20px; border-radius: 12px; border: none; background: #FF6600; color: white; font-weight: 700; font-size: 14px; cursor: pointer; }
.save:disabled { opacity: 0.5; cursor: not-allowed; }
.savebar { position: sticky; bottom: 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; background: white; border: 1px solid #e2e8f0; border-radius: 16px; padding: 12px 16px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08); }
:deep(.switch) { position: relative; width: 44px; height: 24px; border-radius: 12px; border: none; background: #cbd5e1; cursor: pointer; transition: background 0.2s; flex-shrink: 0; }
:deep(.switch.on) { background: #10b981; }
:deep(.switch .knob) { position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: white; transition: left 0.2s; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2); }
:deep(.switch.on .knob) { left: 23px; }
</style>
