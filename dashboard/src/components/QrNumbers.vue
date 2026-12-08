<!--
  The company's numbers linked by QR (/connect). Managers (the owner and can_manage_settings) see every number:
  they link new ones (up to the plan's limit), name them, choose who works on each, scan again, unlink and remove.
  An employee with can_link_own_number sees "My number": they link their own number once (it becomes their
  number) and can scan it again or unlink it. The server checks all of it (whatsapp/qr.numbers.controller).
-->
<template>
  <div class="qn" :dir="isAr ? 'rtl' : 'ltr'">
    <div class="qn-head">
      <div>
        <h2 class="qn-title">{{ me.canManage ? (isAr ? 'أرقام الباركود' : 'QR numbers') : (isAr ? 'رقمي' : 'My number') }}</h2>
        <p class="qn-sub">{{ me.canManage
          ? (isAr ? 'اربط كل رقم بمسح رمز QR من واتساب على الجوال، ثم خصّصه لموظف أو أكثر.' : 'Link each number by scanning a code in WhatsApp on the phone, then give it to one or more team members.')
          : (isAr ? 'اربط رقم واتساب الخاص بك بمسح رمز QR، ليصبح رقمك في المنصة.' : 'Link your WhatsApp number by scanning the code; it becomes your number here.') }}</p>
      </div>
      <div v-if="me.canManage" class="qn-head-side">
        <span v-if="limits" class="qn-usage">
          {{ limits.used }} / {{ limits.limit === null ? '∞' : limits.limit }} {{ isAr ? 'أرقام' : 'numbers' }}
        </span>
        <button class="qn-btn primary" :disabled="atLimit || busy" @click="openAdd">+ {{ isAr ? 'إضافة رقم' : 'Add number' }}</button>
      </div>
    </div>

    <div v-if="me.canManage && atLimit" class="qn-note warn">
      {{ isAr ? `وصلت إلى حد باقتك (${limits.limit} ${limits.limit === 1 ? 'رقم' : 'أرقام'}).` : `You reached your plan's limit (${limits.limit}).` }}
      <router-link v-if="canBill" to="/billing">{{ isAr ? 'اشترِ رقم باركود إضافياً' : 'Buy an extra QR number' }}</router-link>
      <span v-else>{{ isAr ? 'اطلب من مالك الحساب رفع الحد.' : 'Ask the account owner to raise it.' }}</span>
    </div>

    <!-- An employee: their own number, or the button to link it -->
    <div v-if="!me.canManage && me.canLinkOwn && !me.ownNumberId" class="qn-empty">
      <template v-if="me.hasOtherNumber">{{ isAr ? 'لديك رقم خصّصه لك المسؤول، لذا لا يمكنك ربط رقم آخر أو إعادة ربط رقمه. اطلب منه ذلك إن احتجت.' : 'Your manager gave you a number already, so you cannot link another or re-link theirs. Ask them if you need to.' }}</template>
      <template v-else>
        <p>{{ isAr ? 'لم تربط رقمك بعد.' : 'You have not linked your number yet.' }}</p>
        <button class="qn-btn primary" :disabled="busy" @click="addOwn">{{ isAr ? 'اربط رقمي' : 'Link my number' }}</button>
      </template>
    </div>

    <p v-if="error" class="qn-note bad">{{ error }}</p>

    <div v-if="loaded && me.canManage && !numbers.length" class="qn-empty">
      {{ isAr ? 'لا توجد أرقام بعد. اضغط «إضافة رقم» وامسح الرمز بجوالك.' : 'No numbers yet. Click "Add number" and scan the code with your phone.' }}
    </div>

    <div class="qn-list">
      <div v-for="n in shownNumbers" :key="n.id" class="qn-card">
        <div class="qn-row">
          <div class="qn-id">
            <strong class="qn-name">{{ n.name || (n.phoneNumber ? plusPhone(n.phoneNumber) : (isAr ? 'رقم بدون اسم' : 'Unnamed number')) }}</strong>
            <span v-if="n.name && n.phoneNumber" class="qn-phone" dir="ltr">{{ plusPhone(n.phoneNumber) }}</span>
          </div>
          <span :class="['qn-badge', badgeClass(n.status)]">
            <span v-if="n.status === 'CONNECTED'" class="qn-pulse"></span>{{ statusText(n.status) }}
          </span>
        </div>

        <div class="qn-meta">
          <span>{{ isAr ? 'ربطه:' : 'Linked by:' }} {{ n.linkedBy ? (n.linkedBy.name || '—') : (isAr ? 'مالك الحساب' : 'the owner') }}</span>
          <span>{{ isAr ? 'يعمل عليه:' : 'Works on it:' }} {{ workers(n) || (isAr ? 'كل الموظفين (غير مخصص)' : 'everyone (not given out)') }}</span>
        </div>

        <p v-if="n.error === 'BANNED'" class="qn-note bad">
          {{ isAr ? 'حظر واتساب هذا الرقم، فأُلغي ربطه وأُوقفت حملاته. يمكن الاعتراض على الحظر من تطبيق واتساب على الجوال، ثم ربط الرقم من جديد.' : 'WhatsApp banned this number, so it was unlinked and its campaigns were stopped. The ban can be appealed from the WhatsApp app on the phone; then link the number again.' }}
        </p>
        <p v-if="n.error === 'ALREADY_LINKED'" class="qn-note bad">
          {{ isAr ? 'الجوال الذي مسحت به الرمز مربوط مسبقاً على رقم آخر في حسابك، لذلك أُلغي ربطه هنا. امسح بجوال آخر.' : 'The phone you scanned is already linked on another of your numbers, so it was unlinked here. Scan with another phone.' }}
        </p>

        <!-- Waiting for the scan -->
        <div v-if="n.status === 'CONNECTING'" class="qn-qr">
          <p class="qn-inst">{{ isAr ? 'افتح واتساب على الجوال ← الأجهزة المرتبطة ← ربط جهاز، وامسح الرمز.' : 'Open WhatsApp on the phone > Linked devices > Link a device, and scan the code.' }}</p>
          <div class="qn-qr-box">
            <qrcode-vue v-if="qrs[n.id]" :value="qrs[n.id]" :size="200" level="H" />
            <div v-else class="qn-qr-wait">{{ isAr ? 'جارٍ إنشاء الرمز…' : 'Generating the code…' }}</div>
          </div>
        </div>

        <div class="qn-actions">
          <button v-if="canLink(n) && n.status !== 'CONNECTED' && n.status !== 'CONNECTING'" class="qn-btn primary" :disabled="busy" @click="scan(n)">{{ isAr ? 'امسح الباركود' : 'Scan the code' }}</button>
          <button v-if="canLink(n) && n.status === 'CONNECTING'" class="qn-btn" :disabled="busy" @click="scan(n)">{{ isAr ? 'رمز جديد' : 'New code' }}</button>
          <button v-if="n.status === 'CONNECTED'" class="qn-btn" @click="toggleGroups(n)">{{ openGroups === n.id ? (isAr ? 'إخفاء المجموعات' : 'Hide groups') : (isAr ? 'المجموعات' : 'Groups') }}</button>
          <button v-if="me.canManage" class="qn-btn" @click="openEdit(n)">{{ isAr ? 'تعديل' : 'Edit' }}</button>
          <button v-if="canLink(n) && (n.status === 'CONNECTED' || n.status === 'CONNECTING')" class="qn-btn danger-ghost" :disabled="busy" @click="unlink(n)">{{ isAr ? 'فك الربط' : 'Unlink' }}</button>
          <button v-if="me.canManage" class="qn-btn danger" :disabled="busy" @click="removeNumber(n)">{{ isAr ? 'حذف الرقم' : 'Remove' }}</button>
        </div>

        <div v-if="openGroups === n.id" class="qn-groups">
          <input v-model="groupQuery" class="qn-input" :placeholder="isAr ? 'ابحث بالاسم أو المعرّف…' : 'Search by name or id…'" />
          <div v-if="groupsLoading" class="qn-muted">{{ isAr ? 'جارٍ تحميل المجموعات…' : 'Loading groups…' }}</div>
          <div v-else-if="!shownGroups.length" class="qn-muted">{{ isAr ? 'لا توجد مجموعات.' : 'No groups.' }}</div>
          <div v-for="g in shownGroups" :key="g.id" class="qn-group">
            <strong>{{ g.name || (isAr ? 'مجموعة بدون اسم' : 'Unnamed group') }}</strong>
            <span class="qn-muted" dir="ltr">{{ g.id }} · 👥 {{ g.participantsCount || 0 }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Add / edit (managers) -->
    <div v-if="editor" class="qn-modal" @click.self="editor = null">
      <div class="qn-dialog">
        <h3>{{ editor.id ? (isAr ? 'تعديل الرقم' : 'Edit number') : (isAr ? 'إضافة رقم' : 'Add a number') }}</h3>
        <label class="qn-label">{{ isAr ? 'الاسم (اختياري)' : 'Name (optional)' }}</label>
        <input v-model="editor.name" class="qn-input" maxlength="60" :placeholder="isAr ? 'مثلاً: المبيعات' : 'e.g. Sales'" />
        <label class="qn-label">{{ isAr ? 'من يعمل عليه' : 'Who works on it' }}</label>
        <p class="qn-muted small">{{ isAr ? 'يصبح هذا رقم كل موظف تختاره (بدلاً من رقمه السابق إن وُجد). ويمكنك أيضاً تخصيص الرقم لفريق من صفحة الفرق.' : 'Each one chosen gets this as their number (instead of any number they had). You can also give it to a team on the Teams page.' }}</p>
        <div class="qn-members">
          <label v-for="u in team" :key="u.id" class="qn-member">
            <input type="checkbox" :value="u.id" v-model="editor.members" />
            <span>{{ u.name }}</span>
            <span v-if="!u.isActive" class="qn-muted small">({{ isAr ? 'موقوف' : 'disabled' }})</span>
          </label>
          <div v-if="!team.length" class="qn-muted small">{{ isAr ? 'لا يوجد موظفون بعد.' : 'No team members yet.' }}</div>
        </div>
        <div class="qn-dialog-actions">
          <button class="qn-btn" @click="editor = null">{{ isAr ? 'إلغاء' : 'Cancel' }}</button>
          <button class="qn-btn primary" :disabled="busy" @click="saveEditor">{{ editor.id ? (isAr ? 'حفظ' : 'Save') : (isAr ? 'أضف واعرض الرمز' : 'Add and show the code') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import QrcodeVue from 'qrcode.vue'
import { plusPhone } from '../utils/phone'
import { connectSocket } from '../services/realtime'

const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')
const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } })
const stored = JSON.parse(localStorage.getItem('tenant') || '{}')
const canBill = !stored.isSubUser || !!stored.subUser?.permissions?.can_view_billing

const numbers = ref([])
const limits = ref(null)
const me = ref({ canManage: false, canLinkOwn: false, ownNumberId: null, hasOtherNumber: false })
const loaded = ref(false)
const busy = ref(false)
const error = ref('')
const qrs = ref({}) // channelId -> QR text
const team = ref([])
const editor = ref(null)
const openGroups = ref(null)
const groups = ref([])
const groupsLoading = ref(false)
const groupQuery = ref('')

// Managers see every number; an employee here sees only the number they linked (the send pages list the rest)
const shownNumbers = computed(() => (me.value.canManage ? numbers.value : numbers.value.filter(n => n.id === me.value.ownNumberId)))
const canLink = (n) => me.value.canManage || n.id === me.value.ownNumberId
const atLimit = computed(() => !!limits.value && limits.value.limit !== null && limits.value.used >= limits.value.limit)
const shownGroups = computed(() => {
  const q = groupQuery.value.trim().toLowerCase()
  return q ? groups.value.filter(g => (g.name || '').toLowerCase().includes(q) || (g.id || '').toLowerCase().includes(q)) : groups.value
})

const statusText = (s) => ({
  CONNECTED: isAr.value ? 'متصل' : 'Connected',
  CONNECTING: isAr.value ? 'بانتظار المسح' : 'Waiting for the scan',
  DISCONNECTED: isAr.value ? 'غير متصل' : 'Not connected'
}[s] || s)
const badgeClass = (s) => (s === 'CONNECTED' ? 'ok' : s === 'CONNECTING' ? 'wait' : 'idle')
const workers = (n) => [...n.members.map(m => m.name), ...n.teams.map(t => `${isAr.value ? 'فريق' : 'team'} ${t.name}`)].join('، ')
const message = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || err?.response?.data?.error || (isAr.value ? 'حدث خطأ، حاول مرة أخرى' : 'Something went wrong, try again')

async function load() {
  try {
    const { data } = await axios.get('/api/whatsapp/numbers', auth())
    numbers.value = data.data.numbers
    limits.value = data.data.limits
    me.value = data.data.me
    error.value = ''
  } catch (err) {
    error.value = message(err)
  } finally {
    loaded.value = true
  }
  syncPolling()
}

// ─── The QR: Socket.io events, and a poll as a fallback while a number waits for its scan ───
let socket = null
let poll = null
function syncPolling() {
  const waiting = shownNumbers.value.some(n => n.status === 'CONNECTING')
  if (waiting && !poll) poll = setInterval(pollQrs, 2000)
  if (!waiting && poll) { clearInterval(poll); poll = null }
}
async function pollQrs() {
  for (const n of shownNumbers.value.filter(x => x.status === 'CONNECTING')) {
    try {
      const { data } = await axios.get(`/api/whatsapp/numbers/${n.id}/qr`, auth())
      if (data.data.qr) qrs.value = { ...qrs.value, [n.id]: data.data.qr }
      if (data.data.status !== n.status || data.data.error !== n.error) await load()
    } catch { /* next round */ }
  }
}
function initSocket() {
  socket = connectSocket()
  socket.on('qr', (d) => { if (d?.channelId) qrs.value = { ...qrs.value, [d.channelId]: d.qr } })
  socket.on('status', (d) => {
    if (!d?.channelId) return
    const n = numbers.value.find(x => x.id === d.channelId)
    if (!n) return load()
    n.status = d.status
    if (d.phone) n.phoneNumber = d.phone
    n.error = d.error || null
    if (d.status !== 'CONNECTING') { const next = { ...qrs.value }; delete next[d.channelId]; qrs.value = next }
    syncPolling()
  })
}

// ─── Actions ───
async function openAdd() {
  await loadTeam()
  editor.value = { id: null, name: '', members: [] }
}
async function openEdit(n) {
  await loadTeam()
  editor.value = { id: n.id, name: n.name, members: n.members.map(m => m.id) }
}
async function loadTeam() {
  if (team.value.length) return
  try { team.value = (await axios.get('/api/sub-users/team', auth())).data.data || [] } catch { team.value = [] }
}
async function saveEditor() {
  busy.value = true
  try {
    const body = { name: editor.value.name, members: editor.value.members }
    if (editor.value.id) await axios.put(`/api/whatsapp/numbers/${editor.value.id}`, body, auth())
    else await axios.post('/api/whatsapp/numbers', body, auth())
    editor.value = null
    await load()
  } catch (err) {
    error.value = message(err)
    editor.value = null
  } finally {
    busy.value = false
  }
}
async function addOwn() {
  busy.value = true
  try {
    await axios.post('/api/whatsapp/numbers', {}, auth())
    await load()
  } catch (err) {
    error.value = message(err)
  } finally {
    busy.value = false
  }
}
async function scan(n) {
  busy.value = true
  try {
    const next = { ...qrs.value }; delete next[n.id]; qrs.value = next
    await axios.post(`/api/whatsapp/numbers/${n.id}/connect`, {}, auth())
    await load()
  } catch (err) {
    error.value = message(err)
  } finally {
    busy.value = false
  }
}
async function unlink(n) {
  if (!confirm(isAr.value ? 'فك ربط الجوال من هذا الرقم؟ يبقى الرقم ويمكنك مسح الرمز من جديد.' : 'Unlink the phone from this number? The number stays and can be scanned again.')) return
  busy.value = true
  try {
    await axios.post(`/api/whatsapp/numbers/${n.id}/disconnect`, {}, auth())
    await load()
  } catch (err) {
    error.value = message(err)
  } finally {
    busy.value = false
  }
}
async function removeNumber(n) {
  if (!confirm(isAr.value ? 'حذف الرقم؟ سيُلغى ربط الجوال، ولن يعمل عليه أحد، ولن يُحتسب من حد الباقة. تبقى تقاريره السابقة.' : 'Remove this number? Its phone is unlinked, nobody works on it, and it stops counting against your plan. Its reports stay.')) return
  busy.value = true
  try {
    await axios.delete(`/api/whatsapp/numbers/${n.id}`, auth())
    await load()
  } catch (err) {
    error.value = message(err)
  } finally {
    busy.value = false
  }
}
async function toggleGroups(n) {
  if (openGroups.value === n.id) { openGroups.value = null; return }
  openGroups.value = n.id
  groups.value = []
  groupQuery.value = ''
  groupsLoading.value = true
  try {
    groups.value = (await axios.get(`/api/whatsapp/numbers/${n.id}/groups`, auth())).data.data || []
  } catch (err) {
    error.value = message(err)
  } finally {
    groupsLoading.value = false
  }
}

onMounted(() => { initSocket(); load() })
onUnmounted(() => { socket?.disconnect(); if (poll) clearInterval(poll) })
</script>

<style scoped>
.qn { background: white; border-radius: 20px; border: 1px solid #E8EDF5; box-shadow: 0 12px 32px rgba(0,0,0,0.06); padding: 1.75rem 2rem 2rem; }
.qn-head { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; flex-wrap: wrap; }
.qn-title { font-size: 1.15rem; font-weight: 800; color: #0F172A; margin: 0 0 0.25rem; }
.qn-sub { color: #64748B; font-size: 0.88rem; margin: 0; max-width: 520px; line-height: 1.7; }
.qn-head-side { display: flex; align-items: center; gap: 0.75rem; }
.qn-usage { font-size: 0.85rem; font-weight: 700; color: #475569; background: #F1F5F9; border-radius: 20px; padding: 0.35rem 0.8rem; }
.qn-note { margin: 1rem 0 0; padding: 0.75rem 1rem; border-radius: 12px; font-size: 0.86rem; line-height: 1.7; }
.qn-note a { color: #C2410C; font-weight: 700; margin-inline-start: 6px; }
.qn-note.warn { background: #FFF7ED; border: 1px solid #FDBA74; color: #7C2D12; }
.qn-note.bad { background: #FEF2F2; border: 1px solid #FCA5A5; color: #991B1B; }
.qn-empty { margin-top: 1.25rem; padding: 1.5rem; text-align: center; color: #64748B; background: #F8FAFC; border: 1px dashed #CBD5E1; border-radius: 14px; }
.qn-empty p { margin: 0 0 0.75rem; }
.qn-list { display: flex; flex-direction: column; gap: 1rem; margin-top: 1.25rem; }
.qn-card { border: 1px solid #E2E8F0; border-radius: 16px; padding: 1.1rem 1.25rem; }
.qn-row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
.qn-id { display: flex; flex-direction: column; gap: 2px; }
.qn-name { font-size: 1rem; color: #0F172A; }
.qn-phone { font-size: 0.85rem; color: #64748B; }
.qn-badge { display: inline-flex; align-items: center; gap: 6px; padding: 0.3rem 0.8rem; border-radius: 30px; font-size: 0.75rem; font-weight: 800; white-space: nowrap; }
.qn-badge.ok { background: #DCFCE7; color: #15803D; }
.qn-badge.wait { background: #FEF3C7; color: #B45309; }
.qn-badge.idle { background: #F1F5F9; color: #64748B; }
.qn-pulse { width: 8px; height: 8px; border-radius: 50%; background: #22C55E; animation: qnp 1.5s infinite; }
@keyframes qnp { 0%,100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.5); opacity: 0.5; } }
.qn-meta { display: flex; flex-wrap: wrap; gap: 0.4rem 1.5rem; margin-top: 0.6rem; font-size: 0.82rem; color: #475569; }
.qn-qr { text-align: center; margin-top: 1rem; }
.qn-inst { font-size: 0.88rem; color: #334155; margin: 0 0 0.75rem; }
.qn-qr-box { display: inline-block; padding: 1rem; border: 2px solid #E2E8F0; border-radius: 16px; }
.qn-qr-wait { width: 200px; height: 200px; display: flex; align-items: center; justify-content: center; color: #94A3B8; font-weight: 700; background: #F8FAFC; border-radius: 10px; }
.qn-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 1rem; }
.qn-btn { border: 1.5px solid #E2E8F0; background: white; color: #334155; padding: 0.5rem 1rem; border-radius: 10px; font-weight: 700; font-size: 0.85rem; cursor: pointer; font-family: inherit; }
.qn-btn:hover { background: #F8FAFC; }
.qn-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.qn-btn.primary { background: linear-gradient(135deg, #FF6600, #E65C00); color: white; border-color: transparent; }
.qn-btn.danger-ghost { color: #DC2626; border-color: #FCA5A5; }
.qn-btn.danger { background: #FEF2F2; color: #B91C1C; border-color: #FECACA; }
.qn-groups { margin-top: 1rem; border-top: 1px solid #F1F5F9; padding-top: 0.75rem; display: flex; flex-direction: column; gap: 0.5rem; max-height: 320px; overflow: auto; }
.qn-group { display: flex; flex-direction: column; gap: 2px; padding: 0.5rem 0.75rem; background: #F8FAFC; border-radius: 10px; font-size: 0.86rem; }
.qn-input { width: 100%; padding: 0.55rem 0.8rem; border: 1px solid #E2E8F0; border-radius: 10px; font-size: 0.9rem; font-family: inherit; box-sizing: border-box; }
.qn-muted { color: #64748B; font-size: 0.82rem; }
.qn-muted.small, .small { font-size: 0.78rem; }
.qn-modal { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); display: flex; align-items: center; justify-content: center; z-index: 50; padding: 1rem; }
.qn-dialog { background: white; border-radius: 16px; padding: 1.5rem; width: 100%; max-width: 440px; display: flex; flex-direction: column; gap: 0.5rem; }
.qn-dialog h3 { margin: 0 0 0.5rem; font-size: 1.05rem; color: #0F172A; }
.qn-label { font-size: 0.82rem; font-weight: 700; color: #334155; margin-top: 0.5rem; }
.qn-members { display: flex; flex-direction: column; gap: 0.35rem; max-height: 220px; overflow: auto; border: 1px solid #F1F5F9; border-radius: 10px; padding: 0.5rem; }
.qn-member { display: flex; align-items: center; gap: 0.5rem; font-size: 0.88rem; cursor: pointer; }
.qn-dialog-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
</style>
