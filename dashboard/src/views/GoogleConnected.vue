<!--
  Google sends a team member back here after they allow Wakeel to add meetings to their calendar
  (Live Chat › ⚡ › Meeting link › Google Meet). The one-time code goes to the server; the window that
  opened this one is told, and this window closes. Opened without that window (some phones): back to Live Chat.
-->
<template>
  <div class="gc" :dir="isAr ? 'rtl' : 'ltr'">
    <div class="gc-card">
      <div class="gc-ic" :class="state"><i class="fas" :class="state === 'ok' ? 'fa-check' : state === 'error' ? 'fa-triangle-exclamation' : 'fa-spinner fa-spin'"></i></div>
      <h2 v-if="state === 'working'">{{ isAr ? 'جارٍ ربط حساب Google…' : 'Connecting your Google account…' }}</h2>
      <template v-else-if="state === 'ok'">
        <h2>{{ isAr ? 'تم ربط Google' : 'Google is connected' }}</h2>
        <p dir="ltr">{{ email }}</p>
        <p>{{ isAr ? 'صار فيك تنشئ روابط Google Meet من المحادثات.' : 'You can now create Google Meet links from conversations.' }}</p>
      </template>
      <template v-else>
        <h2>{{ isAr ? 'ما اكتمل الربط' : 'Google was not connected' }}</h2>
        <p>{{ message }}</p>
      </template>
      <router-link v-if="state !== 'working' && !hasOpener" to="/live-chat" class="gc-btn">{{ isAr ? 'رجوع للمحادثات' : 'Back to Live Chat' }}</router-link>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import axios from 'axios'

const route = useRoute()
const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')
const state = ref('working')
const email = ref('')
const message = ref('')
const hasOpener = !!(window.opener && !window.opener.closed)

function tell(result) {
  if (!hasOpener) return
  try { window.opener.postMessage({ type: 'wakeel-google', ...result }, window.location.origin) } catch { /* the chat reloads its settings anyway */ }
  setTimeout(() => window.close(), result.ok ? 900 : 2500)
}

onMounted(async () => {
  const { code, state: oauthState, error } = route.query
  if (error || !code) {
    state.value = 'error'
    message.value = error === 'access_denied'
      ? (isAr.value ? 'ألغيت السماح على صفحة Google.' : 'Access was cancelled on Google\'s page.')
      : (isAr.value ? 'رجعت من Google بدون رمز ربط. جرّب مرة ثانية.' : 'Google returned without a code. Try again.')
    return tell({ ok: false, error: message.value })
  }
  try {
    const res = await axios.post('/api/v1/integrations/google/connect/finish', { code, state: oauthState })
    email.value = res.data.data.email || ''
    state.value = 'ok'
    tell({ ok: true, email: email.value })
  } catch (err) {
    const codeName = err.response?.data?.error?.code
    state.value = 'error'
    message.value = codeName === 'GOOGLE_SCOPE_MISSING'
      ? (isAr.value ? 'لازم تسمح لوكيل بالوصول لتقويم Google. جرّب مرة ثانية وخلي خيار التقويم مفعّل.' : 'Allow Wakeel to use your Google Calendar: try again and keep the calendar option ticked.')
      : codeName === 'SESSION_EXPIRED'
        ? (isAr.value ? 'انتهت مهلة الربط أو بدأ من حساب ثاني. ابدأ من جديد من المحادثة.' : 'The connection expired or was started from another account. Start again from the chat.')
        : (err.response?.data?.error?.message || err.message)
    tell({ ok: false, error: message.value })
  }
})
</script>

<style scoped>
.gc { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; background: #f8fafc; }
.gc-card { width: 100%; max-width: 380px; background: #fff; border-radius: 20px; padding: 28px 22px; text-align: center; box-shadow: 0 20px 50px -20px rgba(15, 23, 42, .25); }
.gc-ic { width: 58px; height: 58px; margin: 0 auto 12px; border-radius: 50%; display: grid; place-items: center; font-size: 1.4rem; background: #e0f2fe; color: #0369a1; }
.gc-ic.ok { background: #dcfce7; color: #16a34a; }
.gc-ic.error { background: #fee2e2; color: #dc2626; }
h2 { margin: 0 0 6px; font-size: 1.05rem; font-weight: 800; color: #0f172a; }
p { margin: 4px 0; font-size: .85rem; color: #64748b; line-height: 1.6; }
.gc-btn { display: inline-block; margin-top: 14px; padding: 9px 18px; border-radius: 12px; background: #FF6600; color: #fff; font-weight: 700; font-size: .85rem; text-decoration: none; }
</style>
