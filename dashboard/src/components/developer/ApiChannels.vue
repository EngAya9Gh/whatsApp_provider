<template>
  <div class="p-6 api-channels" :dir="isAr ? 'rtl' : 'ltr'">
    <p class="text-slate-600 leading-relaxed mb-5 max-w-3xl">{{ isAr
      ? 'لشاشة محادثة من تصميمكم (تطبيق جوال، بوابة عملاء، نظام ERP): خادمكم يرسل رسائل عملائكم إلى وكيل، وفريقكم يرد من المحادثات المباشرة بالتذاكر والفرق والسير والموظف الذكي، وكل رد يصل لخادمكم عبر الـ Webhook. لا يُثبَّت شيء في تطبيقكم.'
      : 'For a chat screen of your own (mobile app, customer portal, ERP): your server sends your customers\' messages to Wakeel, your team answers from Live Chat with tickets, teams, flows and the AI agent, and every reply reaches your server as a webhook. Nothing is installed in your product.' }}</p>

    <!-- Channels -->
    <section class="card">
      <h3 class="card-title"><span class="num">1</span>{{ isAr ? 'قنواتكم' : 'Your channels' }}</h3>
      <div v-if="loading" class="text-slate-400 py-4"><i class="fas fa-spinner fa-spin"></i></div>
      <template v-else>
        <div v-for="c in channels" :key="c.id" class="channel">
          <div class="min-w-0 flex-1">
            <div class="font-bold text-slate-800 flex items-center gap-2">
              <span class="dot" :class="c.enabled ? 'bg-emerald-500' : 'bg-slate-300'"></span>{{ c.name }}
            </div>
            <div class="id-row" dir="ltr">
              <code>{{ c.id }}</code>
              <button type="button" class="mini" @click="copy(c.id)"><i class="far fa-copy"></i></button>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="ghost" @click="toggle(c)">{{ c.enabled ? (isAr ? 'إيقاف' : 'Switch off') : (isAr ? 'تشغيل' : 'Switch on') }}</button>
            <button type="button" class="ghost" @click="rename(c)"><i class="fas fa-pen"></i></button>
            <button type="button" class="danger" @click="remove(c)"><i class="far fa-trash-can"></i></button>
          </div>
        </div>
        <p v-if="!channels.length" class="text-slate-500 text-sm mb-3">{{ isAr ? 'لا توجد قناة بعد.' : 'No channel yet.' }}</p>
        <form class="flex flex-wrap gap-2 mt-3" @submit.prevent="create">
          <input v-model="newName" class="inp max-w-xs" maxlength="80" :placeholder="isAr ? 'اسم القناة، مثل: تطبيق الجوال' : 'Channel name, e.g. Mobile app'" />
          <button type="submit" class="save" :disabled="busy || !newName.trim()"><i class="fas fa-plus"></i>{{ isAr ? 'أنشئ قناة' : 'Create channel' }}</button>
        </form>
        <p class="note"><i class="fas fa-circle-info"></i>{{ isAr
          ? 'القناة مثل رقم الواتساب: اضبطوا فريقها وأوقات عملها من «الفرق والشيفتات»، وسيرها والموظف الذكي من «سير المحادثة».'
          : 'A channel works like a WhatsApp number: set its team and hours on Teams & Shifts, and its flow and AI agent on Chat Flows.' }}</p>
      </template>
    </section>

    <!-- Key -->
    <section class="card">
      <h3 class="card-title"><span class="num">2</span>{{ isAr ? 'مفتاح API لخادمكم' : 'An API key for your server' }}</h3>
      <p class="text-sm text-slate-600 leading-relaxed">{{ isAr ? 'أنشئوا مفتاحاً من صفحة «مفاتيح API» واحفظوه على خادمكم فقط، ويُرسل مع كل طلب:' : 'Create a key on the API Keys page, keep it on your server only, and send it with every request:' }}</p>
      <div class="code mt-2" dir="ltr"><code>Authorization: Bearer sk_your_api_key</code></div>
      <router-link to="/keys" class="ghost mt-3"><i class="fas fa-key"></i>{{ isAr ? 'مفاتيح API' : 'API Keys' }}</router-link>
    </section>

    <!-- Send -->
    <section class="card">
      <h3 class="card-title"><span class="num">3</span>{{ isAr ? 'أرسلوا رسالة العميل' : 'Send the customer\'s message' }}</h3>
      <p class="text-sm text-slate-600 leading-relaxed mb-2">{{ isAr ? 'كلما كتب عميلكم رسالة في شاشتكم، يرسلها خادمكم هكذا:' : 'Each time your customer writes in your screen, your server sends it like this:' }}</p>
      <div class="code multi" dir="ltr">
        <code>{{ curlExample }}</code>
        <button type="button" class="copy" @click="copy(curlExample)"><i class="far fa-copy"></i>{{ isAr ? 'نسخ' : 'Copy' }}</button>
      </div>
      <table class="params mt-4">
        <thead><tr><th>{{ isAr ? 'الحقل' : 'Field' }}</th><th>{{ isAr ? 'مطلوب' : 'Required' }}</th><th>{{ isAr ? 'معناه' : 'What it is' }}</th></tr></thead>
        <tbody>
          <tr v-for="p in params" :key="p.key"><td dir="ltr"><code>{{ p.key }}</code></td><td>{{ p.required }}</td><td>{{ p.text }}</td></tr>
        </tbody>
      </table>
    </section>

    <!-- Replies -->
    <section class="card">
      <h3 class="card-title"><span class="num">4</span>{{ isAr ? 'استقبلوا ردود فريقكم' : 'Receive your team\'s replies' }}</h3>
      <p class="text-sm text-slate-600 leading-relaxed">{{ isAr
        ? 'أضيفوا Webhook موقّعاً لرابط على خادمكم واختاروا الحدث message.sent. كل رد من موظف أو سير أو رد آلي يصل إليه، و data.contact.user_id يقول لأي عميل تعرضونه.'
        : 'Add a signed webhook to a URL on your server and pick the event message.sent. Every reply from a person, a flow or an automatic reply reaches it; data.contact.user_id says which customer to show it to.' }}</p>
      <div class="code multi mt-2" dir="ltr"><code>{{ replyExample }}</code></div>
      <p class="text-sm text-slate-600 leading-relaxed mt-3">{{ isAr
        ? 'وتقدرون تقرؤوا المحادثة كاملة في أي وقت (مثلاً عند فتح الشاشة):'
        : 'You can also read the whole conversation at any time (when the screen opens, for example):' }}</p>
      <div class="code mt-2" dir="ltr"><code>GET {{ origin }}/api/v1/api-channels/{{ exampleId }}/messages?user_id=12345</code></div>
      <div class="flex flex-wrap gap-2 mt-3">
        <button type="button" class="save" @click="$emit('open-webhooks')"><i class="fas fa-bolt"></i>{{ isAr ? 'أضيفوا Webhook' : 'Add a webhook' }}</button>
        <a href="/api/docs" target="_blank" rel="noopener" class="ghost"><i class="fas fa-book"></i>{{ isAr ? 'التوثيق الكامل' : 'Full reference' }}</a>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import Swal from 'sweetalert2'

defineEmits(['open-webhooks'])
const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')

const channels = ref([])
const loading = ref(true)
const busy = ref(false)
const newName = ref('')
const origin = window.location.origin

const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.error || err?.message || ''
const toast = (icon, title) => Swal.fire({ toast: true, position: 'top-end', showConfirmButton: false, timer: 2500, icon, title })
const exampleId = computed(() => channels.value[0]?.id || 'CHANNEL_ID')

const curlExample = computed(() => `curl -X POST ${origin}/api/v1/api-channels/${exampleId.value}/messages \\
  -H "Authorization: Bearer sk_your_api_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "user": {
      "id": "12345",
      "name": "Sara Ahmed",
      "email": "sara@example.com",
      "phone": "966500000000",
      "attributes": { "company": "Al Ufuq", "plan": "Pro" }
    },
    "text": "My invoice shows the wrong amount",
    "message_id": "msg-8812"
  }'`)

const replyExample = `{
  "type": "message.sent",
  "data": {
    "thread_id": "674a1f2c3d4e5f6789012345",
    "channel": { "id": "…", "type": "api", "name": "Mobile app" },
    "contact": { "address": "api:12345", "name": "Sara Ahmed", "user_id": "12345" },
    "message": {
      "type": "text",
      "text": "Sorry about that, we are fixing it now",
      "options": null,
      "sent_by": "agent",
      "agent": { "id": "…", "name": "Ahmed" }
    }
  }
}`

const params = computed(() => isAr.value ? [
  { key: 'user.id', required: 'نعم', text: 'رقم العميل في نظامكم. نفس الرقم = نفس المحادثة' },
  { key: 'user.name', required: 'لا', text: 'اسمه كما يظهر لفريقك' },
  { key: 'user.email', required: 'لا', text: 'بريده الإلكتروني' },
  { key: 'user.phone', required: 'لا', text: 'جواله مع رمز الدولة (يظهر للفريق ولا يُعتبر موثّقاً)' },
  { key: 'user.attributes', required: 'لا', text: 'حتى 20 معلومة إضافية لفريقك: الشركة، الباقة، رقم الحساب…' },
  { key: 'text', required: 'نص أو ملف', text: 'نص الرسالة (حتى 4096 حرفاً)' },
  { key: 'media', required: 'نص أو ملف', text: 'ملف: { url: رابط https، type: image أو video أو audio أو document }' },
  { key: 'interactive_id', required: 'لا', text: 'رقم الزر الذي ضغطه العميل (من options في الرد)' },
  { key: 'message_id', required: 'لا', text: 'رقم الرسالة عندكم: إعادة الإرسال بنفس الرقم لا تكرّرها' }
] : [
  { key: 'user.id', required: 'Yes', text: 'The customer\'s id in your system. The same id is the same conversation' },
  { key: 'user.name', required: 'No', text: 'Their name as your team sees it' },
  { key: 'user.email', required: 'No', text: 'Their email' },
  { key: 'user.phone', required: 'No', text: 'Mobile with the country code (shown, not verified)' },
  { key: 'user.attributes', required: 'No', text: 'Up to 20 more details for your team: company, plan, account number…' },
  { key: 'text', required: 'Text or media', text: 'The message (up to 4096 characters)' },
  { key: 'media', required: 'Text or media', text: 'A file: { url: https link, type: image, video, audio or document }' },
  { key: 'interactive_id', required: 'No', text: 'The button the customer tapped (from options in a reply)' },
  { key: 'message_id', required: 'No', text: 'Your id of the message: a retry with the same id is not repeated' }
])

async function load() {
  loading.value = true
  try {
    channels.value = (await axios.get('/api/v1/api-channels')).data.data || []
  } catch (err) {
    toast('error', errorText(err))
  } finally {
    loading.value = false
  }
}

async function create() {
  busy.value = true
  try {
    channels.value.push((await axios.post('/api/v1/api-channels', { name: newName.value })).data.data)
    newName.value = ''
    toast('success', isAr.value ? 'تم إنشاء القناة، انسخوا رقمها' : 'Channel created, copy its id')
  } catch (err) {
    toast('error', errorText(err))
  } finally {
    busy.value = false
  }
}

async function update(c, body) {
  try {
    const fresh = (await axios.put(`/api/v1/api-channels/${c.id}`, body)).data.data
    Object.assign(c, fresh)
  } catch (err) {
    toast('error', errorText(err))
  }
}
const toggle = (c) => update(c, { enabled: !c.enabled })

async function rename(c) {
  const res = await Swal.fire({ title: isAr.value ? 'اسم القناة' : 'Channel name', input: 'text', inputValue: c.name, showCancelButton: true, confirmButtonText: isAr.value ? 'حفظ' : 'Save', cancelButtonText: isAr.value ? 'إلغاء' : 'Cancel' })
  if (res.isConfirmed && res.value?.trim()) await update(c, { name: res.value.trim() })
}

async function remove(c) {
  const ok = await Swal.fire({
    icon: 'warning',
    title: isAr.value ? 'حذف القناة؟' : 'Delete the channel?',
    text: isAr.value ? 'يتوقف خادمكم عن الإرسال إليها. إذا كان لها تذاكر في التقارير فلن تُحذف، أوقفوها بدلاً من ذلك.' : 'Your server can no longer send to it. A channel with tickets in the reports cannot be deleted; switch it off instead.',
    showCancelButton: true,
    confirmButtonText: isAr.value ? 'حذف' : 'Delete',
    cancelButtonText: isAr.value ? 'إلغاء' : 'Cancel',
    confirmButtonColor: '#dc2626'
  })
  if (!ok.isConfirmed) return
  try {
    await axios.delete(`/api/v1/api-channels/${c.id}`)
    channels.value = channels.value.filter(x => x.id !== c.id)
  } catch (err) {
    Swal.fire({ icon: 'info', title: isAr.value ? 'لم تُحذف' : 'Not deleted', text: errorText(err) })
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    toast('success', isAr.value ? 'تم النسخ' : 'Copied')
  } catch {
    Swal.fire({ title: isAr.value ? 'انسخ' : 'Copy', input: 'textarea', inputValue: text })
  }
}

onMounted(load)
</script>

<style scoped>
.card { background: white; border: 1px solid #e2e8f0; border-radius: 16px; padding: 20px; margin-bottom: 16px; }
.card-title { display: flex; align-items: center; gap: 10px; font-weight: 800; color: #1e293b; font-size: 15px; margin-bottom: 14px; }
.num { width: 24px; height: 24px; border-radius: 8px; background: #fff7ed; color: #ea580c; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; }
.channel { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid #f1f5f9; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.id-row { display: flex; align-items: center; gap: 6px; margin-top: 4px; }
.id-row code { font-size: 12px; color: #475569; background: #f8fafc; border-radius: 6px; padding: 2px 8px; }
.mini { border: 1px solid #e2e8f0; background: white; border-radius: 6px; padding: 2px 7px; color: #475569; cursor: pointer; }
.inp { width: 100%; padding: 8px 11px; border: 1px solid #cbd5e1; border-radius: 10px; font-size: 13px; outline: none; }
.inp:focus { border-color: #FF6600; box-shadow: 0 0 0 3px rgba(255, 102, 0, 0.12); }
.note { display: flex; gap: 8px; margin-top: 12px; font-size: 12px; color: #475569; background: #f8fafc; border-radius: 10px; padding: 10px 12px; line-height: 1.65; }
.note i { color: #3b82f6; margin-top: 3px; }
.code { display: flex; align-items: center; gap: 10px; background: #0f172a; color: #e2e8f0; border-radius: 12px; padding: 12px 14px; }
.code code { flex: 1; min-width: 0; font-size: 12px; overflow-x: auto; white-space: nowrap; }
.code.multi { align-items: flex-start; }
.code.multi code { white-space: pre; line-height: 1.6; }
.copy { display: inline-flex; align-items: center; gap: 6px; background: #1e293b; color: white; border: 1px solid #334155; border-radius: 8px; padding: 6px 10px; font-size: 12px; cursor: pointer; flex-shrink: 0; }
.params { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.params th { text-align: start; color: #64748b; font-weight: 700; padding: 6px 8px; border-bottom: 1px solid #e2e8f0; }
.params td { padding: 6px 8px; border-bottom: 1px solid #f1f5f9; color: #334155; vertical-align: top; }
.params code { background: #f1f5f9; border-radius: 6px; padding: 1px 6px; font-size: 12px; }
.ghost { display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px; border-radius: 10px; border: 1px solid #cbd5e1; background: white; color: #334155; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; }
.save { display: inline-flex; align-items: center; gap: 8px; padding: 9px 18px; border-radius: 12px; border: none; background: #FF6600; color: white; font-weight: 700; font-size: 13px; cursor: pointer; }
.save:disabled { opacity: 0.5; cursor: not-allowed; }
.danger { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 10px; border: 1px solid #fecaca; background: white; color: #dc2626; font-size: 13px; cursor: pointer; }
</style>
