<template>
  <div class="p-6 space-y-6">
    <!-- What this is -->
    <div class="bg-orange-50 border border-orange-100 rounded-xl p-4 text-sm text-slate-700 leading-relaxed">
      <p class="font-bold text-slate-900 mb-1">{{ isAr ? 'إشعارات موقّعة لكل القنوات' : 'Signed events from every channel' }}</p>
      <p>
        {{ isAr
          ? 'يرسل وكيل إلى الرابط الذي تضيفه هنا كل رسالة عميل من واتساب (Meta والباركود) وإنستغرام وماسنجر وتيك توك وودجت الموقع، وحالة الرسائل المرسلة (وصلت، قُرئت، فشلت)، وأحداث المحادثة: فتح التذكرة، إسنادها لموظف، إلغاء الإسناد، الإغلاق، إعادة الفتح، تقييم العميل، وملخص الذكاء الاصطناعي. كل طلب موقّع بمفتاح سري، ويُعاد إرساله تلقائياً عند الفشل لمدة تقارب 17 ساعة.'
          : 'Wakeel posts every customer message from WhatsApp (Meta and QR), Instagram, Messenger, TikTok and the website widget to the URLs you add here, the status of sent messages (delivered, read, failed), and conversation events: ticket opened, assigned to a person, unassigned, closed, reopened, rated by the customer, and the AI summary. Every request is signed with a secret and retried automatically for about 17 hours.' }}
      </p>
      <p class="mt-2">
        {{ isAr ? 'شكل الأحداث، التحقق من التوقيع، وطريقة الرد:' : 'Event format, signature check and how to reply:' }}
        <a href="/api/docs#/Webhooks" target="_blank" rel="noopener" class="text-[#FF6600] font-bold underline">/api/docs</a>
        · {{ isAr ? 'يمكن لأي نظام شريك تسجيل نفسه بمفتاح API عبر' : 'A partner system can register itself with an API key through' }}
        <code class="font-mono text-xs bg-white px-1.5 py-0.5 rounded border border-orange-100" dir="ltr">POST /api/v1/webhooks</code>
      </p>
    </div>

    <!-- The secret, shown once -->
    <div v-if="revealed" class="border-2 border-emerald-300 bg-emerald-50 rounded-xl p-4">
      <p class="font-bold text-emerald-900 mb-1">🔑 {{ isAr ? 'المفتاح السري للتوقيع — انسخه الآن، لن يظهر مرة أخرى' : 'Signing secret — copy it now, it will not be shown again' }}</p>
      <p class="text-xs text-emerald-800 mb-3" dir="auto">{{ revealed.url }}</p>
      <div class="flex gap-2 items-center">
        <code class="flex-1 min-w-0 font-mono text-sm bg-white border border-emerald-200 rounded-lg px-3 py-2 break-all" dir="ltr">{{ revealed.secret }}</code>
        <button type="button" @click="copy(revealed.secret)" class="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold text-sm border-none cursor-pointer">{{ copied ? '✓' : (isAr ? 'نسخ' : 'Copy') }}</button>
      </div>
      <p v-if="revealed.previousSecretExpiresAt" class="text-xs text-emerald-800 mt-2">
        {{ isAr ? 'المفتاح السابق يبقى يوقّع مع الجديد حتى' : 'The previous secret keeps signing next to the new one until' }} {{ fmt(revealed.previousSecretExpiresAt) }}
      </p>
      <button type="button" @click="revealed = null" class="mt-3 text-sm text-emerald-900 underline bg-transparent border-none cursor-pointer">{{ isAr ? 'نسخته، إخفاء' : 'I copied it, hide' }}</button>
    </div>

    <p v-if="error" class="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{{ error }}</p>

    <!-- Endpoints -->
    <div v-if="loading" class="text-slate-400 text-sm">{{ isAr ? 'جارٍ التحميل…' : 'Loading…' }}</div>
    <div v-else-if="!list.length && !showForm" class="text-center py-10 border-2 border-dashed border-slate-200 rounded-xl">
      <p class="text-slate-500 mb-4">{{ isAr ? 'لا توجد روابط بعد.' : 'No endpoints yet.' }}</p>
      <button type="button" @click="openForm()" class="bg-[#FF6600] text-white px-6 py-2.5 rounded-xl font-bold border-none cursor-pointer">+ {{ isAr ? 'إضافة رابط' : 'Add endpoint' }}</button>
    </div>

    <div v-for="ep in list" :key="ep.id" class="border rounded-xl overflow-hidden" :class="ep.enabled ? 'border-slate-200' : 'border-red-200'">
      <div class="p-4 flex flex-wrap gap-3 items-start justify-between bg-white">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-bold px-2 py-0.5 rounded-full" :class="ep.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'">
              {{ ep.enabled ? (isAr ? 'يعمل' : 'Active') : (isAr ? 'متوقف' : 'Disabled') }}
            </span>
            <span v-if="ep.createdVia === 'API'" class="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{{ isAr ? 'سُجّل عبر API' : 'Added with the API' }}</span>
            <span class="font-mono text-sm text-slate-800 break-all" dir="ltr">{{ ep.url }}</span>
          </div>
          <p v-if="ep.description" class="text-sm text-slate-500 mt-1">{{ ep.description }}</p>
          <div class="flex flex-wrap gap-1.5 mt-2">
            <span v-for="e in ep.events" :key="e" class="text-xs font-mono bg-slate-100 text-slate-600 px-2 py-0.5 rounded" dir="ltr">{{ e === '*' ? (isAr ? 'كل الأحداث' : 'all events') : e }}</span>
          </div>
          <p class="text-xs text-slate-400 mt-2">
            <span>{{ isAr ? 'المفتاح:' : 'Secret:' }} <span class="font-mono" dir="ltr">{{ ep.secretHint }}</span></span>
            <span v-if="ep.lastSuccessAt"> · {{ isAr ? 'آخر نجاح' : 'last success' }} {{ fmt(ep.lastSuccessAt) }}</span>
            <span v-if="ep.failureCount" class="text-amber-600"> · {{ ep.failureCount }} {{ isAr ? 'محاولات فاشلة متتالية' : 'failed attempts in a row' }}<span v-if="ep.lastError" dir="ltr"> ({{ ep.lastError }})</span></span>
          </p>
          <p v-if="!ep.enabled && ep.disabledReason" class="text-xs text-red-600 mt-2" dir="auto">⚠️ {{ explainDisabled(ep) }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" @click="test(ep)" :disabled="busy[ep.id]" class="btn">{{ isAr ? 'إرسال تجربة' : 'Send test' }}</button>
          <button type="button" @click="toggleDeliveries(ep)" class="btn">{{ open[ep.id] ? (isAr ? 'إخفاء السجل' : 'Hide log') : (isAr ? 'سجل الإرسال' : 'Delivery log') }}</button>
          <button type="button" @click="openForm(ep)" class="btn">{{ isAr ? 'تعديل' : 'Edit' }}</button>
          <button type="button" @click="setEnabled(ep, !ep.enabled)" class="btn" :class="ep.enabled ? '' : 'btn-primary'">{{ ep.enabled ? (isAr ? 'إيقاف' : 'Turn off') : (isAr ? 'تشغيل' : 'Turn on') }}</button>
          <button type="button" @click="rotate(ep)" class="btn">{{ isAr ? 'مفتاح جديد' : 'Rotate secret' }}</button>
          <button type="button" @click="remove(ep)" class="btn text-red-600">{{ isAr ? 'حذف' : 'Delete' }}</button>
        </div>
      </div>

      <p v-if="testResult[ep.id]" class="px-4 pb-3 text-sm bg-white" :class="testResult[ep.id].ok ? 'text-emerald-700' : 'text-red-600'" dir="auto">
        {{ testResult[ep.id].ok ? '✓' : '✗' }}
        {{ testResult[ep.id].statusCode ? `HTTP ${testResult[ep.id].statusCode}` : testResult[ep.id].error }}
        · {{ testResult[ep.id].durationMs }} ms
      </p>

      <!-- Delivery log -->
      <div v-if="open[ep.id]" class="border-t border-slate-100 bg-slate-50 p-4">
        <div class="flex items-center gap-2 mb-3">
          <select v-model="filter[ep.id]" @change="loadDeliveries(ep, 1)" class="text-sm border border-slate-300 rounded-lg px-2 py-1 bg-white">
            <option value="">{{ isAr ? 'كل الحالات' : 'All statuses' }}</option>
            <option value="FAILED">{{ statusLabel('FAILED') }}</option>
            <option value="RETRYING">{{ statusLabel('RETRYING') }}</option>
            <option value="SUCCEEDED">{{ statusLabel('SUCCEEDED') }}</option>
            <option value="PENDING">{{ statusLabel('PENDING') }}</option>
          </select>
          <button type="button" @click="loadDeliveries(ep, deliveries[ep.id]?.meta?.page || 1)" class="btn">↻</button>
          <span class="text-xs text-slate-400">{{ isAr ? 'يُحفظ السجل 30 يوماً' : 'Kept 30 days' }}</span>
        </div>
        <p v-if="!deliveries[ep.id]?.data?.length" class="text-sm text-slate-400">{{ isAr ? 'لا توجد عمليات إرسال.' : 'No deliveries.' }}</p>
        <div class="overflow-x-auto">
          <table v-if="deliveries[ep.id]?.data?.length" class="w-full text-sm">
            <thead>
              <tr class="text-slate-500 text-xs">
                <th class="py-1 px-2 text-start">{{ isAr ? 'الوقت' : 'Time' }}</th>
                <th class="py-1 px-2 text-start">{{ isAr ? 'الحدث' : 'Event' }}</th>
                <th class="py-1 px-2 text-start">{{ isAr ? 'الحالة' : 'Status' }}</th>
                <th class="py-1 px-2 text-start">{{ isAr ? 'المحاولات' : 'Attempts' }}</th>
                <th class="py-1 px-2 text-start">{{ isAr ? 'آخر رد' : 'Last answer' }}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <template v-for="d in deliveries[ep.id].data" :key="d.id">
                <tr class="border-t border-slate-200 bg-white cursor-pointer" @click="expanded = expanded === d.id ? null : d.id">
                  <td class="py-1.5 px-2 whitespace-nowrap">{{ fmt(d.createdAt) }}</td>
                  <td class="py-1.5 px-2 font-mono text-xs" dir="ltr">{{ d.eventType }}</td>
                  <td class="py-1.5 px-2"><span class="text-xs font-bold px-2 py-0.5 rounded-full" :class="statusClass(d.status)">{{ statusLabel(d.status) }}</span></td>
                  <td class="py-1.5 px-2">{{ d.attempts }}</td>
                  <td class="py-1.5 px-2 text-xs" dir="ltr">{{ d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : (d.lastError || '—') }}<span v-if="d.nextAttemptAt" class="text-slate-400"> · {{ isAr ? 'التالية' : 'next' }} {{ fmt(d.nextAttemptAt) }}</span></td>
                  <td class="py-1.5 px-2 text-end"><button type="button" @click.stop="resend(ep, d)" :disabled="busy[d.id] || !ep.enabled" class="btn">{{ isAr ? 'إعادة إرسال' : 'Resend' }}</button></td>
                </tr>
                <tr v-if="expanded === d.id">
                  <td colspan="6" class="bg-white px-2 pb-3">
                    <p class="text-xs text-slate-500 my-2" dir="ltr">X-Wakeel-Delivery: {{ d.id }}</p>
                    <ul class="text-xs text-slate-600 mb-2 space-y-0.5" dir="ltr">
                      <li v-for="(a, i) in d.attemptLog" :key="i">#{{ i + 1 }} · {{ fmt(a.at) }} · {{ a.statusCode ? `HTTP ${a.statusCode}` : a.error }} · {{ a.durationMs }} ms</li>
                    </ul>
                    <pre class="text-xs bg-slate-900 text-slate-100 rounded-lg p-3 overflow-x-auto" dir="ltr">{{ JSON.stringify(d.payload, null, 2) }}</pre>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <div v-if="(deliveries[ep.id]?.meta?.pages || 1) > 1" class="flex gap-2 items-center mt-3 text-sm">
          <button type="button" class="btn" :disabled="deliveries[ep.id].meta.page <= 1" @click="loadDeliveries(ep, deliveries[ep.id].meta.page - 1)">‹</button>
          <span>{{ deliveries[ep.id].meta.page }} / {{ deliveries[ep.id].meta.pages }}</span>
          <button type="button" class="btn" :disabled="deliveries[ep.id].meta.page >= deliveries[ep.id].meta.pages" @click="loadDeliveries(ep, deliveries[ep.id].meta.page + 1)">›</button>
        </div>
      </div>
    </div>

    <button v-if="list.length && !showForm && list.length < 10" type="button" @click="openForm()" class="bg-white border border-slate-300 text-slate-700 px-5 py-2.5 rounded-xl font-bold cursor-pointer">+ {{ isAr ? 'إضافة رابط' : 'Add endpoint' }}</button>

    <!-- Add / edit -->
    <form v-if="showForm" @submit.prevent="save" class="border border-slate-200 rounded-xl p-5 space-y-4 bg-slate-50">
      <h4 class="font-bold text-slate-800">{{ editing ? (isAr ? 'تعديل الرابط' : 'Edit endpoint') : (isAr ? 'رابط جديد' : 'New endpoint') }}</h4>
      <div>
        <label class="block text-sm font-semibold text-slate-700 mb-1">{{ isAr ? 'الرابط (HTTPS)' : 'URL (HTTPS)' }}</label>
        <input v-model="draft.url" type="url" required placeholder="https://agent.example.com/hooks/wakeel" class="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-mono outline-none focus:border-[#FF6600]" dir="ltr" />
      </div>
      <div>
        <label class="block text-sm font-semibold text-slate-700 mb-1">{{ isAr ? 'وصف (اختياري)' : 'Description (optional)' }}</label>
        <input v-model="draft.description" type="text" maxlength="200" :placeholder="isAr ? 'مثال: بوت خدمة العملاء' : 'e.g. customer service bot'" class="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm outline-none focus:border-[#FF6600]" />
      </div>
      <div>
        <p class="text-sm font-semibold text-slate-700 mb-2">{{ isAr ? 'الأحداث' : 'Events' }}</p>
        <label class="flex items-center gap-2 text-sm mb-2 cursor-pointer">
          <input type="checkbox" v-model="draft.all" class="accent-[#FF6600]" />
          <span class="font-semibold">{{ isAr ? 'كل الأحداث (ومنها ما يُضاف لاحقاً)' : 'All events (including future ones)' }}</span>
        </label>
        <div v-if="!draft.all" class="grid sm:grid-cols-2 gap-2">
          <label v-for="e in EVENTS" :key="e.type" class="flex items-start gap-2 text-sm cursor-pointer bg-white border border-slate-200 rounded-lg p-2">
            <input type="checkbox" :value="e.type" v-model="draft.events" class="mt-0.5 accent-[#FF6600]" />
            <span><span class="font-mono text-xs" dir="ltr">{{ e.type }}</span><br /><span class="text-slate-500">{{ isAr ? e.ar : e.en }}</span></span>
          </label>
        </div>
      </div>
      <div class="flex gap-3">
        <button type="submit" :disabled="saving" class="bg-[#FF6600] text-white px-6 py-2.5 rounded-xl font-bold border-none cursor-pointer disabled:opacity-50">{{ isAr ? 'حفظ' : 'Save' }}</button>
        <button type="button" @click="showForm = false" class="bg-white border border-slate-300 px-6 py-2.5 rounded-xl font-bold cursor-pointer">{{ isAr ? 'إلغاء' : 'Cancel' }}</button>
      </div>
    </form>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'

const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')

const EVENTS = [
  { type: 'message.received', ar: 'رسالة جديدة من عميل (كل القنوات)', en: 'A customer sent a message (every channel)' },
  { type: 'message.sent', ar: 'رسالة خرجت للعميل من المحادثات المباشرة: رد موظف أو سير أو رد آلي (كل القنوات، وبها تصل ردود قناة API)', en: 'A message went to the customer from Live Chat: a person, a flow or an automatic reply (every channel; API channel replies come this way)' },
  { type: 'message.status', ar: 'حالة رسالة مرسلة: وصلت، قُرئت، فشلت (واتساب Meta، وتشمل الحملات: كثيرة)', en: 'A sent message was delivered, read or failed (WhatsApp Meta, campaigns included: many)' },
  { type: 'conversation.opened', ar: 'فُتحت تذكرة على المحادثة', en: 'A ticket was opened on the conversation' },
  { type: 'conversation.assigned', ar: 'أُسندت المحادثة لموظف أو فريق (تدخّل بشري)', en: 'A person or team has the conversation (human took over)' },
  { type: 'conversation.unassigned', ar: 'أُلغي إسناد المحادثة', en: 'The person was removed from the conversation' },
  { type: 'conversation.closed', ar: 'أُغلقت التذكرة', en: 'Its ticket was closed' },
  { type: 'conversation.reopened', ar: 'أُعيد فتح التذكرة', en: 'Its ticket was reopened' },
  { type: 'conversation.rated', ar: 'قيّم العميل التذكرة المغلقة (1 إلى 5)', en: 'The customer rated the closed ticket (1 to 5)' },
  { type: 'conversation.summarized', ar: 'جاهز ملخص الذكاء الاصطناعي للتذكرة المغلقة', en: 'The AI summary of the closed ticket is ready' },
  { type: 'payment.paid', ar: 'تم دفع رابط دفع (بعد تأكيد البوابة)', en: 'A payment link was paid (confirmed by the gateway)' },
  { type: 'payment.expired', ar: 'انتهت صلاحية رابط دفع بدون دفع', en: 'A payment link ran out unpaid' },
  { type: 'payment.canceled', ar: 'ألغى الفريق رابط دفع', en: 'The team canceled a payment link' }
]

const list = ref([])
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const revealed = ref(null)
const copied = ref(false)
const showForm = ref(false)
const editing = ref(null)
const draft = reactive({ url: '', description: '', all: true, events: [] })
const busy = reactive({})
const open = reactive({})
const filter = reactive({})
const deliveries = reactive({})
const testResult = reactive({})
const expanded = ref(null)

const messageOf = (e) => e?.response?.data?.error?.message || e?.response?.data?.error || e?.message || 'Error'
const fmt = (d) => (d ? new Date(d).toLocaleString(isAr.value ? 'ar-SA-u-nu-latn' : 'en-GB', { dateStyle: 'short', timeStyle: 'medium' }) : '')
const statusLabel = (s) => ({
  SUCCEEDED: isAr.value ? 'وصل' : 'Delivered',
  FAILED: isAr.value ? 'فشل' : 'Failed',
  RETRYING: isAr.value ? 'سيُعاد' : 'Retrying',
  PENDING: isAr.value ? 'بالانتظار' : 'Pending'
}[s] || s)
const statusClass = (s) => ({ SUCCEEDED: 'bg-emerald-100 text-emerald-700', FAILED: 'bg-red-100 text-red-700', RETRYING: 'bg-amber-100 text-amber-700' }[s] || 'bg-slate-100 text-slate-600')
const explainDisabled = (ep) => (ep.disabledReason?.startsWith('Disabled automatically')
  ? (isAr.value ? `أوقفه وكيل تلقائياً لأنه فشل باستمرار منذ أكثر من 24 ساعة (${ep.failureCount} محاولة). أصلح الرابط ثم اضغط «إرسال تجربة» و«تشغيل».` : ep.disabledReason)
  : (isAr.value ? 'أوقفته من هنا أو عبر API.' : ep.disabledReason))

async function load() {
  try {
    list.value = (await axios.get('/api/v1/webhooks')).data.data
    error.value = ''
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    loading.value = false
  }
}

function openForm(ep = null) {
  editing.value = ep
  draft.url = ep?.url || ''
  draft.description = ep?.description || ''
  draft.all = !ep || ep.events.includes('*')
  draft.events = ep && !ep.events.includes('*') ? [...ep.events] : ['message.received', 'conversation.assigned', 'conversation.closed', 'conversation.reopened']
  showForm.value = true
}

async function save() {
  saving.value = true
  error.value = ''
  const body = { url: draft.url, description: draft.description, events: draft.all ? ['*'] : draft.events }
  try {
    if (editing.value) {
      await axios.patch(`/api/v1/webhooks/${editing.value.id}`, body)
    } else {
      const created = (await axios.post('/api/v1/webhooks', body)).data.data
      revealed.value = created
    }
    showForm.value = false
    await load()
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    saving.value = false
  }
}

async function test(ep) {
  busy[ep.id] = true
  try {
    testResult[ep.id] = (await axios.post(`/api/v1/webhooks/${ep.id}/test`)).data.data
    await load()
    if (open[ep.id]) await loadDeliveries(ep, 1)
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    busy[ep.id] = false
  }
}

async function setEnabled(ep, enabled) {
  try {
    await axios.patch(`/api/v1/webhooks/${ep.id}`, { enabled })
    await load()
  } catch (e) {
    error.value = messageOf(e)
  }
}

async function rotate(ep) {
  const sure = window.confirm(isAr.value
    ? 'إنشاء مفتاح سري جديد؟ سيبقى المفتاح الحالي يعمل 24 ساعة إضافية حتى تحدّث نظامك.'
    : 'Create a new secret? The current one keeps working for 24 more hours while you update your system.')
  if (!sure) return
  try {
    revealed.value = (await axios.post(`/api/v1/webhooks/${ep.id}/rotate-secret`)).data.data
    await load()
  } catch (e) {
    error.value = messageOf(e)
  }
}

async function remove(ep) {
  if (!window.confirm(isAr.value ? `حذف ${ep.url}؟ سيتوقف إرسال الأحداث إليه فوراً.` : `Delete ${ep.url}? Events stop going to it at once.`)) return
  try {
    await axios.delete(`/api/v1/webhooks/${ep.id}`)
    await load()
  } catch (e) {
    error.value = messageOf(e)
  }
}

async function loadDeliveries(ep, page = 1) {
  try {
    const res = await axios.get(`/api/v1/webhooks/${ep.id}/deliveries`, { params: { page, limit: 20, ...(filter[ep.id] && { status: filter[ep.id] }) } })
    deliveries[ep.id] = { data: res.data.data, meta: res.data.meta }
  } catch (e) {
    error.value = messageOf(e)
  }
}

function toggleDeliveries(ep) {
  open[ep.id] = !open[ep.id]
  if (open[ep.id]) loadDeliveries(ep, 1)
}

async function resend(ep, d) {
  busy[d.id] = true
  try {
    await axios.post(`/api/v1/webhooks/${ep.id}/deliveries/${d.id}/resend`)
    await loadDeliveries(ep, deliveries[ep.id]?.meta?.page || 1)
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    busy[d.id] = false
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => { copied.value = false }, 2000)
  } catch { /* the secret stays on screen to copy by hand */ }
}

onMounted(load)
</script>

<style scoped>
.btn {
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0.375rem 0.75rem;
  border-radius: 0.5rem;
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #334155;
  cursor: pointer;
}
.btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.btn-primary {
  background: #FF6600;
  border-color: #FF6600;
  color: #fff;
}
</style>
