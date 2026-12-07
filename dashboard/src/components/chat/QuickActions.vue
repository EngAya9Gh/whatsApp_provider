<!--
  The ⚡ quick actions of the Live Chat composer. Beyond text, a team member sends the customer:
    • a payment link from the business's own gateway (Moyasar / Tap): the chat shows when it is paid
    • a meeting link (Google Meet from their Google Calendar, their own fixed room, or a free instant room)
    • a question with buttons, a link with a button, or one of the business's places (a map pin on WhatsApp)
    • their typed reply translated into the customer's language, or polished (AI; the parent shows the result)
  Sending goes through the parent (`send` prop, same path as a typed reply); the server checks everything
  again (chat.quick.js) and each channel draws what it can.
-->
<template>
  <div ref="root" class="qa">
    <button type="button" class="qa-trigger" :class="{ on: open }" :title="isAr ? 'إجراءات سريعة' : 'Quick actions'" @click="open = !open">
      <i class="fas fa-bolt"></i>
    </button>

    <div v-if="open" class="qa-menu" :dir="isAr ? 'rtl' : 'ltr'">
      <div class="qa-menu-head">
        <span>{{ isAr ? 'إجراءات سريعة' : 'Quick actions' }}</span>
        <button type="button" class="qa-x" @click="open = false"><i class="fas fa-times"></i></button>
      </div>
      <div class="qa-grid">
        <button v-for="a in actions" :key="a.key" type="button" class="qa-tile" :disabled="a.disabled" :title="a.disabled ? a.why : ''" @click="pick(a.key)">
          <span class="qa-ic" :style="{ background: a.bg, color: a.fg }"><i :class="a.icon"></i></span>
          <span class="qa-tt"><b>{{ a.title }}</b><small>{{ a.disabled ? a.why : a.sub }}</small></span>
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="modal" class="qm-wrap" :dir="isAr ? 'rtl' : 'ltr'">
        <div class="qm-backdrop" @click="closeModal"></div>
        <div class="qm" role="dialog" aria-modal="true">
          <div class="qm-head">
            <span class="qa-ic big" :style="{ background: current.bg, color: current.fg }"><i :class="current.icon"></i></span>
            <div>
              <h3>{{ current.title }}</h3>
              <p>{{ isAr ? 'إلى' : 'To' }} {{ customerName }}</p>
            </div>
            <button type="button" class="qa-x" @click="closeModal"><i class="fas fa-times"></i></button>
          </div>

          <!-- Payment link sent -->
          <div v-if="paymentDone" class="qm-body qm-done">
            <div class="qm-done-ic"><i class="fas fa-check"></i></div>
            <b>{{ isAr ? 'وصل رابط الدفع للعميل' : 'The payment link was sent' }}</b>
            <p class="qm-hint">{{ isAr ? 'أول ما يدفع، بتتحول البطاقة بالمحادثة لـ «مدفوع ✅» وبتنضاف ملاحظة للفريق.' : 'As soon as they pay, the card in the chat turns "Paid ✅" and the team gets a note.' }}</p>
            <button type="button" class="qm-ghost" @click="copy(paymentDone.url)"><i class="far fa-copy"></i> {{ copied ? (isAr ? 'نُسخ' : 'Copied') : (isAr ? 'انسخ الرابط' : 'Copy the link') }}</button>
          </div>

          <!-- Sent: links for the team member too -->
          <div v-else-if="meetingDone" class="qm-body qm-done">
            <div class="qm-done-ic"><i class="fas fa-check"></i></div>
            <b>{{ isAr ? 'وصل رابط الاجتماع للعميل' : 'The meeting link was sent' }}</b>
            <a :href="meetingDone.url" target="_blank" rel="noopener" class="qm-primary"><i class="fas fa-video"></i> {{ isAr ? 'افتح الاجتماع' : 'Open the meeting' }}</a>
            <a v-if="meetingDone.eventUrl" :href="meetingDone.eventUrl" target="_blank" rel="noopener" class="qm-ghost"><i class="far fa-calendar"></i> {{ isAr ? 'الحدث في تقويم Google' : 'Event in Google Calendar' }}</a>
            <button type="button" class="qm-ghost" @click="copy(meetingDone.url)"><i class="far fa-copy"></i> {{ copied ? (isAr ? 'نُسخ' : 'Copied') : (isAr ? 'انسخ الرابط' : 'Copy the link') }}</button>
          </div>

          <div v-else class="qm-body">
            <!-- ── Payment link ── -->
            <template v-if="modal === 'payment'">
              <div v-if="!payments.connected" class="qm-connect">
                <i class="fas fa-building-columns"></i>
                <b>{{ isAr ? 'اربط بوابة الدفع أولاً' : 'Connect a payment gateway first' }}</b>
                <p>{{ isAr ? 'اربط حساب نشاطك على Moyasar أو Tap مرة وحدة، وبعدها أي موظف بيبعت رابط دفع من المحادثة. المبلغ بيروح مباشرة لحسابك.' : 'Connect your business\'s Moyasar or Tap account once; then anyone on the team can send a payment link from the chat. The money goes straight to your account.' }}</p>
                <router-link v-if="canManagePlaces" to="/payments" class="qm-primary" @click="closeModal"><i class="fas fa-plug"></i> {{ isAr ? 'اربطها من صفحة المدفوعات' : 'Connect it on the Payments page' }}</router-link>
                <p v-else class="qm-hint">{{ isAr ? 'اطلب من مدير الحساب يربطها من صفحة «المدفوعات».' : 'Ask an account manager to connect it on the Payments page.' }}</p>
              </div>
              <template v-else>
                <label class="qm-label">{{ isAr ? 'المبلغ' : 'Amount' }}</label>
                <div class="qm-amount" dir="ltr">
                  <input ref="amountInput" v-model="pay.amount" inputmode="decimal" autocomplete="off" class="qm-input" placeholder="0.00" @input="pay.amount = asciiDigits(pay.amount)" />
                  <span>{{ payments.currency }}</span>
                </div>
                <label class="qm-label">{{ isAr ? 'مقابل شو؟' : 'What is it for?' }}</label>
                <input v-model="pay.description" maxlength="200" class="qm-input" dir="auto" :placeholder="isAr ? 'مثال: عباية سوداء مقاس 54 + توصيل' : 'e.g. Black abaya size 54 + delivery'" />
                <input v-model="pay.reference" maxlength="100" class="qm-input" dir="auto" autocomplete="off" :placeholder="isAr ? 'رقم الطلب بمتجرك (اختياري، ما بيشوفه العميل)' : 'Order number in your shop (optional, not shown to the customer)'" />
                <label class="qm-label">{{ isAr ? 'صالح لمدة' : 'Valid for' }}</label>
                <div class="qm-chips">
                  <button v-for="h in PAY_HOURS" :key="h.hours" type="button" :class="{ on: pay.hours === h.hours }" @click="pay.hours = h.hours">{{ isAr ? h.ar : h.en }}</button>
                </div>
                <div class="qm-label-row">
                  <label class="qm-label">{{ isAr ? 'لغة الرسالة' : 'Message language' }}</label>
                  <div class="qm-lang">
                    <button type="button" :class="{ on: pay.lang === 'ar' }" @click="pay.lang = 'ar'">عربي</button>
                    <button type="button" :class="{ on: pay.lang === 'en' }" @click="pay.lang = 'en'">English</button>
                  </div>
                </div>
                <input v-model="pay.note" maxlength="300" class="qm-input" dir="auto" :placeholder="isAr ? 'ملاحظة للعميل (اختياري)، مثال: التوصيل خلال يومين' : 'Note for the customer (optional), e.g. delivery in 2 days'" />
                <p v-if="!payments.live" class="qm-hint warn"><i class="fas fa-flask"></i> {{ isAr ? 'وضع تجريبي: البوابة مربوطة بمفتاح sk_test، فالدفع على هالرابط مش حقيقي.' : 'Test mode: the gateway uses an sk_test key, so payments on this link are not real.' }}</p>
              </template>
            </template>

            <!-- ── Meeting ── -->
            <template v-else-if="modal === 'meeting'">
              <label class="qm-label">{{ isAr ? 'متى؟' : 'When?' }}</label>
              <div class="qm-chips">
                <button v-for="w in WHEN" :key="w.key" type="button" :class="{ on: meeting.when === w.key }" @click="setWhen(w.key)">{{ isAr ? w.ar : w.en }}</button>
              </div>
              <div class="qm-row">
                <input v-if="meeting.when !== 'now'" v-model="meeting.at" type="datetime-local" class="qm-input" dir="ltr" @input="meeting.when = 'custom'" />
                <select v-model.number="meeting.duration" class="qm-input qm-dur">
                  <option v-for="d in [15, 30, 45, 60, 90]" :key="d" :value="d">{{ d }} {{ isAr ? 'دقيقة' : 'min' }}</option>
                </select>
              </div>

              <label class="qm-label">{{ isAr ? 'عبر' : 'Via' }}</label>
              <div class="qm-providers">
                <button type="button" class="qm-prov" :class="{ on: meeting.provider === 'google', off: !config.google.available }" :disabled="!config.google.available" @click="chooseGoogle">
                  <span class="qm-prov-ic gmeet"><i class="fas fa-video"></i></span>
                  <span class="qm-prov-tt">
                    <b>Google Meet</b>
                    <small v-if="!config.google.available">{{ isAr ? 'غير مفعّل على المنصة بعد' : 'Not enabled on the platform yet' }}</small>
                    <small v-else-if="config.google.connected">{{ isAr ? 'من تقويم' : 'From the calendar of' }} <span dir="ltr">{{ config.google.email }}</span></small>
                    <small v-else>{{ connecting ? (isAr ? 'أكمل الربط في نافذة Google…' : 'Finish in the Google window…') : (isAr ? 'اربط حسابك مرة واحدة، والرابط ينولد تلقائياً' : 'Connect once; links are made for you') }}</small>
                  </span>
                </button>
                <button type="button" class="qm-prov" :class="{ on: meeting.provider === 'personal' }" @click="setProvider('personal')">
                  <span class="qm-prov-ic mine"><i class="fas fa-link"></i></span>
                  <span class="qm-prov-tt">
                    <b>{{ isAr ? 'غرفتي الثابتة' : 'My own room' }}</b>
                    <small>{{ config.meetingLink ? hostOf(config.meetingLink) : (isAr ? 'Zoom أو Teams أو Meet: رابطك الدائم' : 'Your Zoom, Teams or Meet link') }}</small>
                  </span>
                </button>
                <button type="button" class="qm-prov" :class="{ on: meeting.provider === 'instant' }" @click="setProvider('instant')">
                  <span class="qm-prov-ic jitsi"><i class="fas fa-bolt"></i></span>
                  <span class="qm-prov-tt">
                    <b>{{ isAr ? 'رابط فوري مجاني' : 'Free instant room' }}</b>
                    <small>{{ isAr ? 'Jitsi Meet · بدون حساب للعميل' : 'Jitsi Meet · no account for the customer' }}</small>
                  </span>
                </button>
              </div>
              <p v-if="meeting.provider === 'google' && config.google.connected" class="qm-hint">
                <button type="button" class="qm-link" @click="disconnectGoogle">{{ isAr ? 'فصل حساب Google' : 'Disconnect Google' }}</button>
              </p>

              <template v-if="meeting.provider === 'personal'">
                <input v-model.trim="meeting.myLink" type="url" class="qm-input" dir="ltr" placeholder="https://zoom.us/j/…" />
                <p class="qm-hint">{{ isAr ? 'نحفظه لك للمرات الجاية.' : 'Saved for next time.' }}</p>
              </template>
              <template v-if="meeting.provider === 'google' && config.google.connected">
                <input v-model.trim="meeting.email" type="email" class="qm-input" dir="ltr" :placeholder="isAr ? 'إيميل العميل (اختياري): توصله دعوة تقويم' : 'Customer e-mail (optional): gets a calendar invite'" />
              </template>
              <p v-if="meeting.provider === 'instant'" class="qm-hint">{{ isAr ? 'أول من يدخل الغرفة قد يُطلب منه تسجيل الدخول ليبدأ الاجتماع: ادخل أنت قبل العميل.' : 'The first person in may be asked to sign in to start the meeting: join before the customer.' }}</p>

              <div class="qm-label-row">
                <label class="qm-label">{{ isAr ? 'الرسالة' : 'Message' }}</label>
                <div class="qm-lang">
                  <button type="button" :class="{ on: meeting.lang === 'ar' }" @click="setLang('ar')">عربي</button>
                  <button type="button" :class="{ on: meeting.lang === 'en' }" @click="setLang('en')">English</button>
                </div>
              </div>
              <textarea v-model="meeting.body" rows="5" maxlength="1000" class="qm-input" dir="auto" @input="meeting.edited = true"></textarea>
              <label class="qm-label">{{ isAr ? 'نص الزر' : 'Button text' }}</label>
              <input v-model="meeting.button" maxlength="20" class="qm-input" dir="auto" />
            </template>

            <!-- ── Question with buttons ── -->
            <template v-else-if="modal === 'question'">
              <label class="qm-label">{{ isAr ? 'السؤال' : 'Question' }}</label>
              <textarea v-model="question.body" rows="3" maxlength="1024" class="qm-input" dir="auto" :placeholder="isAr ? 'مثال: أي موعد يناسبك؟' : 'e.g. Which time suits you?'"></textarea>
              <div class="qm-chips">
                <button v-for="p in PRESETS" :key="p.ar[0]" type="button" @click="question.options = [...(isAr ? p.ar : p.en)]">{{ (isAr ? p.ar : p.en).join(' / ') }}</button>
              </div>
              <label class="qm-label">{{ isAr ? 'الأزرار' : 'Buttons' }} <small>({{ question.options.length }}/{{ maxChoices }})</small></label>
              <div v-for="(o, i) in question.options" :key="i" class="qm-opt">
                <input v-model="question.options[i]" maxlength="20" class="qm-input" dir="auto" :placeholder="`${isAr ? 'خيار' : 'Option'} ${i + 1}`" />
                <span class="qm-count">{{ o.length }}/20</span>
                <button v-if="question.options.length > 1" type="button" class="qm-del" @click="question.options.splice(i, 1)"><i class="fas fa-trash-can"></i></button>
              </div>
              <button v-if="question.options.length < maxChoices" type="button" class="qm-add" @click="question.options.push('')"><i class="fas fa-plus"></i> {{ isAr ? 'خيار آخر' : 'Add an option' }}</button>
              <template v-if="asList">
                <p class="qm-hint">{{ isAr ? `أكثر من ${replyButtons} خيارات تظهر للعميل كقائمة يفتحها بزر:` : `More than ${replyButtons} options show as a list the customer opens with a button:` }}</p>
                <input v-model="question.listLabel" maxlength="20" class="qm-input" dir="auto" :placeholder="isAr ? 'نص زر القائمة، مثال: اختر' : 'List button, e.g. Choose'" />
              </template>
            </template>

            <!-- ── Link with a button ── -->
            <template v-else-if="modal === 'link'">
              <label class="qm-label">{{ isAr ? 'الرسالة' : 'Message' }}</label>
              <textarea v-model="link.body" rows="3" maxlength="1024" class="qm-input" dir="auto" :placeholder="isAr ? 'مثال: هذا رابط الدفع لطلبك رقم 1043' : 'e.g. Here is the payment link for order 1043'"></textarea>
              <label class="qm-label">{{ isAr ? 'الرابط' : 'Link' }}</label>
              <input v-model.trim="link.url" type="url" class="qm-input" dir="ltr" placeholder="https://" />
              <label class="qm-label">{{ isAr ? 'نص الزر' : 'Button text' }} <small>({{ link.text.length }}/20)</small></label>
              <input v-model="link.text" maxlength="20" class="qm-input" dir="auto" />
              <div class="qm-chips">
                <button v-for="t in LINK_TEXTS" :key="t.ar" type="button" @click="link.text = isAr ? t.ar : t.en">{{ isAr ? t.ar : t.en }}</button>
              </div>
            </template>

            <!-- ── Location ── -->
            <template v-else-if="modal === 'location'">
              <label class="qm-label">{{ isAr ? 'أي مكان؟' : 'Which place?' }}</label>
              <div class="qm-places">
                <div v-for="p in config.places" :key="p.id" class="qm-place" :class="{ on: place.choice === p.id }" @click="place.choice = p.id">
                  <i class="fas fa-location-dot"></i>
                  <span><b>{{ p.name }}</b><small v-if="p.address">{{ p.address }}</small></span>
                  <button v-if="canManagePlaces" type="button" class="qm-del" :title="isAr ? 'حذف من الأماكن المحفوظة' : 'Remove from saved places'" @click.stop="removePlace(p)"><i class="fas fa-trash-can"></i></button>
                </div>
                <div class="qm-place new" :class="{ on: place.choice === 'new' }" @click="place.choice = 'new'">
                  <i class="fas fa-plus"></i>
                  <span><b>{{ isAr ? 'مكان آخر' : 'Another place' }}</b><small>{{ isAr ? 'من رابط Google Maps أو إحداثيات' : 'From a Google Maps link or coordinates' }}</small></span>
                </div>
              </div>
              <template v-if="place.choice === 'new'">
                <div class="qm-row">
                  <input v-model.trim="place.link" class="qm-input" dir="ltr" placeholder="https://maps.app.goo.gl/…  /  24.7136, 46.6753" @keydown.enter.prevent="resolvePlace" />
                  <button type="button" class="qm-small" :disabled="!place.link || place.resolving" @click="resolvePlace">{{ place.resolving ? '…' : (isAr ? 'تحقق' : 'Check') }}</button>
                </div>
                <template v-if="place.found">
                  <p class="qm-hint ok"><i class="fas fa-check"></i> <span dir="ltr">{{ place.found.latitude }}, {{ place.found.longitude }}</span> · <a :href="mapsUrl(place.found)" target="_blank" rel="noopener">{{ isAr ? 'شوفه على الخريطة' : 'See it on the map' }}</a></p>
                  <input v-model.trim="place.name" maxlength="100" class="qm-input" dir="auto" :placeholder="isAr ? 'اسم المكان، مثال: فرع الرياض' : 'Name, e.g. Riyadh branch'" />
                  <input v-model.trim="place.address" maxlength="200" class="qm-input" dir="auto" :placeholder="isAr ? 'العنوان (اختياري)' : 'Address (optional)'" />
                  <label v-if="canManagePlaces" class="qm-check"><input v-model="place.save" type="checkbox" /> {{ isAr ? 'احفظه لكل الفريق' : 'Save it for the whole team' }}</label>
                </template>
              </template>
              <p v-if="kind !== 'META_CLOUD'" class="qm-hint">{{ isAr ? 'على هذه القناة يصل المكان كرابط Google Maps.' : 'On this channel the place arrives as a Google Maps link.' }}</p>
            </template>

            <!-- What the customer gets -->
            <div v-if="preview" class="qm-preview">
              <div class="qm-preview-label">{{ isAr ? 'هكذا تظهر للعميل' : 'What the customer sees' }}</div>
              <div class="qm-bubble" dir="auto">
                <div v-if="preview.pin" class="qm-pin"><i class="fas fa-location-dot"></i><span><b>{{ preview.pin.name }}</b><small v-if="preview.pin.address">{{ preview.pin.address }}</small></span></div>
                <p v-if="preview.body">{{ preview.body }}</p>
              </div>
              <div v-if="preview.buttons.length" class="qm-bubble-btns">
                <span v-for="b in preview.buttons" :key="b.text"><i v-if="b.icon" :class="b.icon"></i> {{ b.text }}</span>
              </div>
            </div>

            <p v-if="error" class="qm-err">{{ error }}</p>
          </div>

          <div class="qm-actions">
            <template v-if="meetingDone || paymentDone || (modal === 'payment' && !payments.connected)">
              <button type="button" class="qm-send" @click="closeModal">{{ meetingDone || paymentDone ? (isAr ? 'تم' : 'Done') : (isAr ? 'إغلاق' : 'Close') }}</button>
            </template>
            <template v-else>
              <button type="button" class="qm-cancel" @click="closeModal">{{ isAr ? 'إلغاء' : 'Cancel' }}</button>
              <button type="button" class="qm-send" :disabled="busy || !ready" @click="submit">
                <i class="fas" :class="busy ? 'fa-spinner fa-spin' : 'fa-paper-plane'"></i>
                {{ submitLabel }}
              </button>
            </template>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { toLocalInput } from '../../utils/taskTime'

const props = defineProps({
  threadId: { type: String, required: true },
  kind: { type: String, default: 'META_CLOUD' }, // utils/channelKinds threadKind()
  customerName: { type: String, default: '' },
  customerEmail: { type: String, default: '' },
  isAr: { type: Boolean, default: true },
  aiConfigured: { type: Boolean, default: false },
  hasDraft: { type: Boolean, default: false },
  canManagePlaces: { type: Boolean, default: false },
  /** async (payload) → true when sent ({ interactive } | { location }) */
  send: { type: Function, required: true }
})
// rewrite: translate / polish the draft (the parent shows it); sent: a message sent here directly (payment link)
const emit = defineEmits(['rewrite', 'sent'])

const root = ref(null)
const open = ref(false)
const modal = ref('')
const busy = ref(false)
const error = ref('')
const config = ref({ timeZone: 'Asia/Riyadh', meetingLink: null, google: { available: false, connected: false, email: null }, places: [], payments: { connected: false } })
const payments = computed(() => config.value.payments || { connected: false })
const t = (ar, en) => (props.isAr ? ar : en)

// How many buttons each channel draws before they become a list (server: channel.kinds)
const REPLY_BUTTONS = { META_CLOUD: 3, TIKTOK: 3, WEBCHAT: 10, MESSENGER: 10, INSTAGRAM: 10, API: 10 }
const replyButtons = computed(() => REPLY_BUTTONS[props.kind] || 3)
const maxChoices = computed(() => (props.kind === 'TIKTOK' ? 3 : 10))

const actions = computed(() => [
  { key: 'payment', icon: 'fas fa-credit-card', bg: '#e0e7ff', fg: '#4338ca', title: t('رابط دفع', 'Payment link'), sub: payments.value.connected ? t('مدى، Apple Pay، بطاقات', 'mada, Apple Pay, cards') : t('اربط Moyasar أو Tap', 'Connect Moyasar or Tap') },
  { key: 'meeting', icon: 'fas fa-video', bg: '#e0f2fe', fg: '#0369a1', title: t('رابط اجتماع', 'Meeting link'), sub: t('Google Meet أو Zoom أو رابط فوري', 'Google Meet, Zoom or an instant room') },
  { key: 'question', icon: 'fas fa-list-check', bg: '#fef3c7', fg: '#b45309', title: t('سؤال بأزرار', 'Question with buttons'), sub: t('العميل يرد بضغطة', 'The customer answers with a tap') },
  { key: 'link', icon: 'fas fa-arrow-up-right-from-square', bg: '#ede9fe', fg: '#6d28d9', title: t('رابط بزر', 'Link button'), sub: t('منتج، نموذج، أي صفحة', 'Product, form, any page') },
  { key: 'location', icon: 'fas fa-location-dot', bg: '#dcfce7', fg: '#15803d', title: t('موقعنا', 'Our location'), sub: props.kind === 'META_CLOUD' ? t('دبوس على الخريطة', 'A pin on the map') : t('رابط Google Maps', 'A Google Maps link') },
  {
    key: 'translate', icon: 'fas fa-language', bg: '#fce7f3', fg: '#be185d', title: t('ترجم ردّي', 'Translate my reply'), sub: t('إلى لغة العميل', 'Into the customer\'s language'),
    disabled: !props.aiConfigured || !props.hasDraft, why: !props.aiConfigured ? t('فعّل الذكاء الاصطناعي أولاً', 'Set up AI first') : t('اكتب ردك أولاً', 'Type your reply first')
  },
  {
    key: 'polish', icon: 'fas fa-spell-check', bg: '#ffedd5', fg: '#c2410c', title: t('حسّن صياغتي', 'Polish my reply'), sub: t('إملاء ووضوح بنفس لغتك', 'Spelling and clarity'),
    disabled: !props.aiConfigured || !props.hasDraft, why: !props.aiConfigured ? t('فعّل الذكاء الاصطناعي أولاً', 'Set up AI first') : t('اكتب ردك أولاً', 'Type your reply first')
  }
])
const current = computed(() => actions.value.find(a => a.key === modal.value) || actions.value[0])

async function loadConfig() {
  try {
    config.value = (await axios.get('/api/v1/chat/quick-actions')).data.data
  } catch { /* the menu still works with the defaults */ }
}

function pick(key) {
  open.value = false
  if (key === 'translate' || key === 'polish') return emit('rewrite', key)
  error.value = ''
  meetingDone.value = null
  paymentDone.value = null
  if (key === 'payment') Object.assign(pay, { amount: '', description: '', reference: '', hours: 72, lang: props.isAr ? 'ar' : 'en', note: '' })
  if (key === 'meeting') resetMeeting()
  if (key === 'question') Object.assign(question, { body: '', options: ['', ''], listLabel: '' })
  if (key === 'link') Object.assign(link, { body: '', url: '', text: t('فتح الرابط', 'Open the link') })
  if (key === 'location') Object.assign(place, { choice: config.value.places[0]?.id || 'new', link: '', found: null, name: '', address: '', save: props.canManagePlaces, resolving: false })
  modal.value = key
  loadConfig().then(() => {
    if (key === 'meeting' && !meeting.touched) meeting.provider = defaultProvider()
    if (key === 'location' && place.choice === 'new' && config.value.places[0]) place.choice = config.value.places[0].id
  })
}
const closeModal = () => { modal.value = ''; meetingDone.value = null; paymentDone.value = null }

// ─── Payment link (server: payments/payment.service builds the same message) ───
const PAY_HOURS = [
  { hours: 24, ar: '24 ساعة', en: '24 hours' },
  { hours: 72, ar: '3 أيام', en: '3 days' },
  { hours: 168, ar: 'أسبوع', en: '1 week' }
]
const pay = reactive({ amount: '', description: '', reference: '', hours: 72, lang: 'ar', note: '' })
const paymentDone = ref(null)
const amountInput = ref(null)
const DECIMALS = { KWD: 3, BHD: 3, OMR: 3, JOD: 3 }
const SYMBOL_AR = { SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', BHD: 'د.ب', QAR: 'ر.ق', OMR: 'ر.ع', JOD: 'د.أ', EGP: 'ج.م' }
/** Arabic-Indic digits and separators typed on an Arabic keyboard → 250.5 */
const asciiDigits = (v) => String(v).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[٫,،]/g, '.').replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1')
const payAmount = computed(() => {
  const n = Number(pay.amount)
  const d = DECIMALS[payments.value.currency] ?? 2
  return pay.amount !== '' && Number.isFinite(n) && n > 0 && Math.abs(n * 10 ** d - Math.round(n * 10 ** d)) < 1e-6 ? n : null
})
function payMoney(amount, lang) {
  const cur = payments.value.currency || 'SAR'
  const d = DECIMALS[cur] ?? 2
  const n = Number(amount).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  return lang === 'ar' ? `${n} ${SYMBOL_AR[cur] || cur}` : `${cur} ${n}`
}
function paymentBody() {
  const ar = pay.lang === 'ar'
  const until = new Intl.DateTimeFormat(ar ? 'ar-u-ca-gregory-nu-latn' : 'en-US', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: config.value.timeZone })
    .format(new Date(Date.now() + pay.hours * 3600 * 1000))
  const lines = [
    ar ? '💳 طلب دفع' : '💳 Payment request',
    pay.description.trim() || (ar ? '…' : '…'),
    `${ar ? 'المبلغ' : 'Amount'}: ${payAmount.value ? payMoney(payAmount.value, pay.lang) : '…'}`
  ]
  if (pay.note.trim()) lines.push('', pay.note.trim())
  lines.push('', ar ? `الرابط صالح حتى ${until}` : `Valid until ${until}`, ar ? 'ادفع بأمان من الزر أدناه 👇' : 'Pay securely with the button below 👇')
  return lines.join('\n')
}

// ─── Meeting ─────────────────────────────────────────────────────
const WHEN = [
  { key: 'now', ar: 'الآن', en: 'Now' },
  { key: 'hour', ar: 'بعد ساعة', en: 'In an hour' },
  { key: 'tomorrow', ar: 'غداً 10 ص', en: 'Tomorrow 10 am' },
  { key: 'custom', ar: 'وقت آخر', en: 'Other time' }
]
const meeting = reactive({ when: 'now', at: '', duration: 30, provider: 'instant', myLink: '', email: '', lang: 'ar', body: '', button: '', edited: false, touched: false })
const meetingDone = ref(null)
const connecting = ref(false)
const copied = ref(false)

const defaultProvider = () => (config.value.google.connected ? 'google' : config.value.meetingLink ? 'personal' : 'instant')
function resetMeeting() {
  Object.assign(meeting, { when: 'now', at: toLocalInput(nextHalfHour()), duration: 30, provider: defaultProvider(), myLink: config.value.meetingLink || '', email: props.customerEmail || '', lang: props.isAr ? 'ar' : 'en', edited: false, touched: false })
  meeting.button = meeting.lang === 'ar' ? 'الانضمام للاجتماع' : 'Join the meeting'
  meeting.body = meetingBody()
}
function nextHalfHour() {
  const d = new Date(Date.now() + 60 * 60 * 1000)
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0)
  return d
}
function setWhen(key) {
  meeting.when = key
  if (key === 'hour') meeting.at = toLocalInput(nextHalfHour())
  if (key === 'tomorrow') { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); meeting.at = toLocalInput(d) }
}
function setLang(lang) {
  meeting.lang = lang
  meeting.button = lang === 'ar' ? 'الانضمام للاجتماع' : 'Join the meeting'
  meeting.edited = false
  meeting.body = meetingBody()
}
const startDate = () => (meeting.when === 'now' ? new Date() : new Date(meeting.at))
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }
function serviceName() {
  if (meeting.provider === 'google') return 'Google Meet'
  if (meeting.provider === 'instant') return ''
  const host = hostOf(meeting.myLink || config.value.meetingLink || '')
  if (/zoom\./.test(host)) return 'Zoom'
  if (/teams\.(microsoft|live)\./.test(host)) return 'Microsoft Teams'
  if (/meet\.google\./.test(host)) return 'Google Meet'
  return ''
}
function meetingBody() {
  const ar = meeting.lang === 'ar'
  const start = startDate()
  const when = meeting.when === 'now' || Number.isNaN(start.getTime())
    ? (ar ? 'الآن' : 'Now')
    : new Intl.DateTimeFormat(ar ? 'ar-u-nu-latn' : 'en-US', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: config.value.timeZone }).format(start)
  const service = serviceName()
  return ar
    ? `📹 اجتماعنا ${service ? `عبر ${service}` : 'بالفيديو'}\n🗓 ${when}\n⏱ المدة: ${meeting.duration} دقيقة\n\nالانضمام من الزر أدناه 👇`
    : `📹 Our video call${service ? ` on ${service}` : ''}\n🗓 ${when}\n⏱ ${meeting.duration} minutes\n\nJoin with the button below 👇`
}
watch(() => [meeting.when, meeting.at, meeting.duration, meeting.provider, meeting.myLink, config.value.timeZone], () => {
  if (modal.value === 'meeting' && !meeting.edited) meeting.body = meetingBody()
})
const setProvider = (p) => { meeting.provider = p; meeting.touched = true }

async function chooseGoogle() {
  if (!config.value.google.available) return
  if (config.value.google.connected) return setProvider('google')
  // Opened before the request, so the browser does not block it
  const popup = window.open('', 'wakeel-google', 'width=520,height=680')
  connecting.value = true
  error.value = ''
  try {
    const { url } = (await axios.post('/api/v1/integrations/google/connect/start')).data.data
    if (popup) popup.location.href = url
    else window.location.href = url
  } catch (err) {
    popup?.close()
    connecting.value = false
    error.value = errorText(err)
  }
}
async function onGoogleMessage(e) {
  if (e.origin !== window.location.origin || e.data?.type !== 'wakeel-google') return
  connecting.value = false
  await loadConfig()
  if (e.data.ok && config.value.google.connected) setProvider('google')
  else if (e.data.error) error.value = e.data.error
}
async function disconnectGoogle() {
  try {
    await axios.delete('/api/v1/integrations/google')
    await loadConfig()
    meeting.provider = defaultProvider()
  } catch (err) {
    error.value = errorText(err)
  }
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); copied.value = true; setTimeout(() => { copied.value = false }, 1500) } catch { /* nothing */ }
}

// ─── Question / link / place ─────────────────────────────────────
const PRESETS = [
  { ar: ['نعم', 'لا'], en: ['Yes', 'No'] },
  { ar: ['اليوم', 'غداً', 'لاحقاً'], en: ['Today', 'Tomorrow', 'Later'] },
  { ar: ['صباحاً', 'مساءً'], en: ['Morning', 'Evening'] },
  { ar: ['اتصال', 'واتساب', 'إيميل'], en: ['Call', 'WhatsApp', 'E-mail'] }
]
const LINK_TEXTS = [
  { ar: 'ادفع الآن', en: 'Pay now' },
  { ar: 'شاهد المنتج', en: 'View product' },
  { ar: 'احجز موعدك', en: 'Book a time' },
  { ar: 'تتبع الطلب', en: 'Track order' }
]
const question = reactive({ body: '', options: ['', ''], listLabel: '' })
const link = reactive({ body: '', url: '', text: '' })
const place = reactive({ choice: 'new', link: '', found: null, name: '', address: '', save: false, resolving: false })
const cleanOptions = computed(() => question.options.map(o => o.trim()).filter(Boolean))
const asList = computed(() => cleanOptions.value.length > replyButtons.value)
const mapsUrl = (p) => `https://maps.google.com/?q=${p.latitude},${p.longitude}`
const validUrl = (v) => { try { return ['http:', 'https:'].includes(new URL(v).protocol) } catch { return false } }

async function resolvePlace() {
  if (!place.link) return
  place.resolving = true
  error.value = ''
  try {
    place.found = (await axios.post('/api/v1/chat/places/resolve', { link: place.link })).data.data
    if (place.found.name && !place.name) place.name = place.found.name
  } catch (err) {
    place.found = null
    error.value = errorText(err, t('ما لقينا إحداثيات بهالرابط. افتح المكان على Google Maps وانسخ الرابط من شريط العنوان، أو اكتب الإحداثيات مثل 24.7136, 46.6753', 'No coordinates in this link. Open the place in Google Maps and copy the address bar link, or type coordinates like 24.7136, 46.6753'))
  } finally {
    place.resolving = false
  }
}
async function removePlace(p) {
  if (!window.confirm(t(`حذف «${p.name}» من الأماكن المحفوظة؟`, `Remove "${p.name}" from saved places?`))) return
  try {
    config.value.places = (await axios.delete(`/api/v1/chat/places/${p.id}`)).data.data
    if (place.choice === p.id) place.choice = config.value.places[0]?.id || 'new'
  } catch (err) {
    error.value = errorText(err)
  }
}
const chosenPlace = computed(() => {
  if (place.choice !== 'new') return config.value.places.find(p => p.id === place.choice) || null
  return place.found ? { ...place.found, name: place.name || place.found.name, address: place.address || null } : null
})

// ─── Preview, checks, sending ────────────────────────────────────
const preview = computed(() => {
  if (modal.value === 'payment') return payments.value.connected ? { body: paymentBody(), buttons: [{ text: pay.lang === 'ar' ? 'ادفع الآن' : 'Pay now', icon: 'fas fa-arrow-up-right-from-square' }] } : null
  if (modal.value === 'meeting') return { body: meeting.body, buttons: [{ text: meeting.button || '…', icon: 'fas fa-arrow-up-right-from-square' }] }
  if (modal.value === 'question') {
    const opts = cleanOptions.value
    if (!question.body && !opts.length) return null
    return { body: question.body, buttons: asList.value ? [{ text: question.listLabel || t('اختر', 'Choose'), icon: 'fas fa-list-ul' }] : opts.map(o => ({ text: o })) }
  }
  if (modal.value === 'link') return (link.body || link.url) ? { body: link.body, buttons: [{ text: link.text || '…', icon: 'fas fa-arrow-up-right-from-square' }] } : null
  if (modal.value === 'location') {
    const p = chosenPlace.value
    if (!p) return null
    return props.kind === 'META_CLOUD'
      ? { pin: { name: p.name || t('الموقع', 'Location'), address: p.address }, body: '', buttons: [] }
      : { body: `📍 ${p.name || t('الموقع', 'Location')}${p.address ? `\n${p.address}` : ''}\n${mapsUrl(p)}`, buttons: [] }
  }
  return null
})

const ready = computed(() => {
  if (modal.value === 'payment') return payments.value.connected && !!payAmount.value && !!pay.description.trim()
  if (modal.value === 'meeting') {
    if (!meeting.body.trim() || !meeting.button.trim()) return false
    if (meeting.when !== 'now' && Number.isNaN(new Date(meeting.at).getTime())) return false
    if (meeting.provider === 'personal') return validUrl(meeting.myLink)
    if (meeting.provider === 'google') return config.value.google.connected
    return true
  }
  if (modal.value === 'question') return !!question.body.trim() && cleanOptions.value.length >= 1 && new Set(cleanOptions.value).size === cleanOptions.value.length
  if (modal.value === 'link') return !!link.body.trim() && !!link.text.trim() && validUrl(link.url)
  if (modal.value === 'location') return !!chosenPlace.value && (place.choice !== 'new' || !!place.name || !place.save)
  return false
})
const submitLabel = computed(() => {
  if (modal.value === 'payment') return t('إنشاء الرابط وإرسال', 'Create and send')
  if (modal.value === 'meeting') return meeting.provider === 'personal' ? t('إرسال الرابط', 'Send the link') : t('إنشاء الرابط وإرسال', 'Create and send')
  return t('إرسال', 'Send')
})

function errorText(err, fallback) {
  const code = err?.response?.data?.error?.code
  const known = {
    GOOGLE_RECONNECT: t('انتهى ربط Google. اضغط على Google Meet واربطه من جديد.', 'The Google connection ended. Click Google Meet to connect again.'),
    GOOGLE_NOT_CONNECTED: t('اربط حساب Google أولاً.', 'Connect your Google account first.'),
    GOOGLE_SCOPE_MISSING: t('لازم تسمح لوكيل بالوصول لتقويم Google. اربط من جديد وخلي خيار التقويم مفعّل.', 'Allow Wakeel to use your Google Calendar: connect again and keep the calendar option ticked.'),
    GOOGLE_MEET_PENDING: t('Google لسا عم يجهّز رابط Meet. جرّب بعد لحظات.', 'Google is still preparing the Meet link. Try again in a moment.'),
    NOT_CONFIGURED: t('ربط Google غير مفعّل على المنصة بعد.', 'Google is not enabled on the platform yet.'),
    NO_MEETING_LINK: t('احفظ رابط غرفتك أولاً.', 'Save your room link first.'),
    PAYMENTS_NOT_CONNECTED: t('بوابة الدفع مش مربوطة. اربطها من صفحة المدفوعات.', 'No payment gateway is connected. Connect one on the Payments page.'),
    PAYMENTS_RECONNECT: t('لازم مدير الحساب يربط بوابة الدفع من جديد من صفحة المدفوعات.', 'An account manager needs to connect the payment gateway again on the Payments page.'),
    PAYMENT_KEY_INVALID: t('بوابة الدفع رفضت المفتاح المحفوظ. لازم مدير الحساب يربطها من جديد من صفحة المدفوعات.', 'The gateway refused the saved key. An account manager needs to connect it again on the Payments page.'),
    PAYMENT_AMOUNT_TOO_SMALL: t('أقل مبلغ بتقبله البوابة هو 1.00.', 'The gateway accepts 1.00 and up.'),
    PAYMENT_GATEWAY_DOWN: t('بوابة الدفع مش عم ترد هلق. جرّب بعد شوي.', 'The payment gateway is not answering right now. Try again shortly.')
  }
  return known[code] || fallback || err?.response?.data?.error?.message || err?.message || t('حدث خطأ', 'Something went wrong')
}

async function submit() {
  if (!ready.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (modal.value === 'payment') {
      const sent = (await axios.post(`/api/v1/chat/threads/${props.threadId}/payment-links`, {
        amount: payAmount.value,
        description: pay.description.trim(),
        reference: pay.reference.trim() || undefined,
        note: pay.note.trim() || undefined,
        expiresInHours: pay.hours,
        lang: pay.lang
      })).data.data
      emit('sent', sent.message)
      paymentDone.value = sent.link
    } else if (modal.value === 'meeting') {
      if (meeting.provider === 'personal' && meeting.myLink !== config.value.meetingLink) {
        config.value.meetingLink = (await axios.put('/api/v1/chat/quick-actions/meeting-link', { link: meeting.myLink })).data.data.meetingLink
      }
      const made = (await axios.post('/api/v1/chat/meetings', {
        provider: meeting.provider,
        start: startDate().toISOString(),
        durationMin: meeting.duration,
        threadId: props.threadId,
        inviteEmail: meeting.provider === 'google' ? meeting.email : undefined
      })).data.data
      const ok = await props.send({ interactive: { body: meeting.body.trim(), link: { text: meeting.button.trim(), url: made.url } } })
      if (ok) meetingDone.value = made
    } else if (modal.value === 'question') {
      const ok = await props.send({ interactive: { body: question.body.trim(), options: cleanOptions.value, buttonLabel: asList.value ? (question.listLabel.trim() || t('اختر', 'Choose')) : undefined } })
      if (ok) closeModal()
    } else if (modal.value === 'link') {
      const ok = await props.send({ interactive: { body: link.body.trim(), link: { text: link.text.trim(), url: link.url } } })
      if (ok) closeModal()
    } else if (modal.value === 'location') {
      const p = chosenPlace.value
      if (place.choice === 'new' && place.save && props.canManagePlaces && p.name) {
        config.value.places = (await axios.post('/api/v1/chat/places', { name: p.name, address: p.address, latitude: p.latitude, longitude: p.longitude })).data.data
      }
      const ok = await props.send({ location: { latitude: p.latitude, longitude: p.longitude, name: p.name || null, address: p.address || null } })
      if (ok) closeModal()
    }
  } catch (err) {
    error.value = errorText(err)
  } finally {
    busy.value = false
  }
}

const onOutside = (e) => { if (open.value && root.value && !root.value.contains(e.target)) open.value = false }
const onKey = (e) => { if (e.key === 'Escape') { open.value = false; if (modal.value && !busy.value) closeModal() } }
onMounted(() => {
  document.addEventListener('click', onOutside)
  document.addEventListener('keydown', onKey)
  window.addEventListener('message', onGoogleMessage)
  loadConfig()
})
onUnmounted(() => {
  document.removeEventListener('click', onOutside)
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('message', onGoogleMessage)
})
</script>

<style scoped>
.qa { position: relative; display: inline-flex; }
.qa-trigger { background: none; border: none; font-size: 1.15rem; color: #4a4a4a; cursor: pointer; padding: 10px; border-radius: 12px; transition: color .2s, background .2s; }
.qa-trigger:hover, .qa-trigger.on { color: #FF6600; background: rgba(255, 102, 0, .08); }

.qa-menu { position: absolute; bottom: calc(100% + 8px); inset-inline-start: -8px; z-index: 60; width: 340px; background: #fff; border: 1px solid #e2e8f0; border-radius: 18px; box-shadow: 0 18px 40px -12px rgba(15, 23, 42, .3); padding: 10px; animation: qa-pop .14s ease-out; }
@keyframes qa-pop { from { opacity: 0; transform: translateY(6px) scale(.98); } to { opacity: 1; transform: none; } }
.qa-menu-head { display: flex; justify-content: space-between; align-items: center; padding: 2px 6px 8px; font-size: .72rem; font-weight: 800; letter-spacing: .04em; color: #64748b; text-transform: uppercase; }
.qa-x { border: none; background: none; color: #94a3b8; cursor: pointer; font-size: .95rem; padding: 2px 4px; }
.qa-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.qa-tile { display: flex; align-items: center; gap: 9px; padding: 9px; border: 1px solid #f1f5f9; border-radius: 14px; background: #fff; cursor: pointer; text-align: start; transition: border-color .15s, background .15s, transform .15s; }
.qa-tile:hover:not(:disabled) { border-color: #fed7aa; background: #fffaf5; transform: translateY(-1px); }
.qa-tile:disabled { opacity: .5; cursor: not-allowed; }
.qa-ic { width: 34px; height: 34px; border-radius: 11px; display: grid; place-items: center; flex-shrink: 0; font-size: .95rem; }
.qa-ic.big { width: 40px; height: 40px; font-size: 1.05rem; }
.qa-tt { display: flex; flex-direction: column; min-width: 0; }
.qa-tt b { font-size: .8rem; color: #0f172a; }
.qa-tt small { font-size: .67rem; color: #64748b; line-height: 1.3; }

.qm-wrap { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; }
.qm-backdrop { position: absolute; inset: 0; background: rgba(15, 23, 42, .45); backdrop-filter: blur(3px); }
.qm { position: relative; width: 100%; max-width: 500px; max-height: 92vh; display: flex; flex-direction: column; background: #fff; border-radius: 20px; box-shadow: 0 24px 60px rgba(15, 23, 42, .3); overflow: hidden; }
.qm-head { display: flex; align-items: center; gap: 12px; padding: 14px 18px; border-bottom: 1px solid #f1f5f9; background: #f8fafc; }
.qm-head > div { flex: 1; min-width: 0; }
.qm-head h3 { margin: 0; font-size: 1rem; font-weight: 800; color: #0f172a; }
.qm-head p { margin: 2px 0 0; font-size: .75rem; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qm-body { padding: 12px 18px 6px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
.qm-body > * { flex-shrink: 0; }
.qm-label { font-size: .75rem; font-weight: 700; color: #475569; margin-top: 6px; }
.qm-label small { font-weight: 500; color: #94a3b8; }
.qm-label-row { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; }
.qm-input { width: 100%; padding: 8px 12px; border: 1px solid #cbd5e1; border-radius: 12px; font-size: .85rem; outline: none; background: #fff; box-sizing: border-box; font-family: inherit; }
.qm-input:focus { border-color: #FF6600; box-shadow: 0 0 0 3px rgba(255, 102, 0, .12); }
textarea.qm-input { resize: vertical; line-height: 1.5; }
.qm-row { display: flex; gap: 8px; }
.qm-dur { width: 120px; flex-shrink: 0; }
.qm-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.qm-chips button, .qm-lang button { border: 1px solid #e2e8f0; background: #f8fafc; color: #475569; font-size: .72rem; font-weight: 600; border-radius: 999px; padding: 4px 11px; cursor: pointer; }
.qm-chips button.on, .qm-lang button.on { background: #fff7ed; border-color: #FF6600; color: #c2410c; }
.qm-lang { display: flex; gap: 4px; }

.qm-providers { display: flex; flex-direction: column; gap: 6px; }
.qm-prov { display: flex; align-items: center; gap: 10px; padding: 9px 11px; border: 1.5px solid #e2e8f0; border-radius: 14px; background: #fff; cursor: pointer; text-align: start; transition: border-color .15s, background .15s; }
.qm-prov:hover:not(:disabled) { border-color: #fdba74; }
.qm-prov.on { border-color: #FF6600; background: #fff7ed; }
.qm-prov.off { opacity: .55; cursor: not-allowed; }
.qm-prov-ic { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; color: #fff; flex-shrink: 0; }
.qm-prov-ic.gmeet { background: linear-gradient(135deg, #00832d, #0066da); }
.qm-prov-ic.mine { background: #2563eb; }
.qm-prov-ic.jitsi { background: #1e293b; }
.qm-prov-tt { display: flex; flex-direction: column; min-width: 0; }
.qm-prov-tt b { font-size: .82rem; color: #0f172a; }
.qm-prov-tt small { font-size: .7rem; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.qm-hint { margin: 0; font-size: .72rem; color: #64748b; line-height: 1.5; }
.qm-hint.ok { color: #15803d; }
.qm-hint a, .qm-link { color: #FF6600; font-weight: 700; background: none; border: none; padding: 0; cursor: pointer; font-size: .72rem; }
.qm-opt { display: flex; align-items: center; gap: 6px; }
.qm-count { font-size: .65rem; color: #94a3b8; width: 34px; text-align: center; flex-shrink: 0; }
.qm-del { border: none; background: none; color: #cbd5e1; cursor: pointer; padding: 4px 6px; }
.qm-del:hover { color: #dc2626; }
.qm-add { align-self: flex-start; border: 1px dashed #cbd5e1; background: none; color: #475569; font-size: .75rem; font-weight: 600; border-radius: 10px; padding: 5px 11px; cursor: pointer; }
.qm-small { border: none; background: #0f172a; color: #fff; border-radius: 12px; padding: 0 14px; font-weight: 700; font-size: .78rem; cursor: pointer; white-space: nowrap; }
.qm-small:disabled { opacity: .5; }
.qm-check { display: flex; align-items: center; gap: 6px; font-size: .78rem; color: #334155; }

.qm-places { display: flex; flex-direction: column; gap: 6px; }
.qm-place { display: flex; align-items: center; gap: 10px; padding: 9px 11px; border: 1.5px solid #e2e8f0; border-radius: 14px; cursor: pointer; }
.qm-place > i { color: #16a34a; width: 16px; text-align: center; }
.qm-place.new > i { color: #64748b; }
.qm-place span { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.qm-place b { font-size: .82rem; color: #0f172a; }
.qm-place small { font-size: .7rem; color: #64748b; }
.qm-place.on { border-color: #FF6600; background: #fff7ed; }

/* What the customer sees: a WhatsApp-like bubble */
.qm-preview { margin-top: 8px; padding: 12px; border-radius: 16px; background: #efeae2 radial-gradient(rgba(0, 0, 0, .035) 1px, transparent 1px) 0 0 / 14px 14px; }
.qm-preview-label { font-size: .65rem; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: .05em; margin-bottom: 6px; }
.qm-bubble { max-width: 86%; background: #fff; border-radius: 12px 12px 12px 4px; padding: 8px 10px; box-shadow: 0 1px 1px rgba(0, 0, 0, .08); }
.qm-bubble p { margin: 0; font-size: .82rem; color: #111b21; white-space: pre-wrap; line-height: 1.45; }
.qm-pin { display: flex; gap: 8px; align-items: center; padding: 18px 10px; margin: -2px -4px 0; border-radius: 9px; background: linear-gradient(135deg, #dcfce7, #e0f2fe); }
.qm-pin i { color: #dc2626; font-size: 1.3rem; }
.qm-pin span { display: flex; flex-direction: column; }
.qm-pin b { font-size: .8rem; color: #0f172a; }
.qm-pin small { font-size: .7rem; color: #475569; }
.qm-bubble-btns { max-width: 86%; display: flex; flex-direction: column; gap: 3px; margin-top: 3px; }
.qm-bubble-btns span { background: #fff; border-radius: 10px; padding: 7px; text-align: center; color: #027eb5; font-size: .8rem; font-weight: 600; box-shadow: 0 1px 1px rgba(0, 0, 0, .08); }

.qm-err { color: #dc2626; font-size: .8rem; margin: 4px 0 0; line-height: 1.5; }
.qm-actions { display: flex; gap: 10px; padding: 12px 18px 16px; border-top: 1px solid #f1f5f9; }
.qm-cancel, .qm-send { flex: 1; padding: 10px; border-radius: 12px; font-weight: 700; font-size: .85rem; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.qm-cancel { border: 1px solid #e2e8f0; background: #fff; color: #475569; }
.qm-send { border: none; background: #FF6600; color: #fff; }
.qm-send:disabled { opacity: .5; cursor: not-allowed; }

.qm-done { align-items: center; text-align: center; padding: 22px 18px 10px; gap: 10px; }
.qm-done-ic { width: 54px; height: 54px; border-radius: 50%; display: grid; place-items: center; background: #dcfce7; color: #16a34a; font-size: 1.4rem; }
.qm-done b { font-size: .95rem; color: #0f172a; }
.qm-primary, .qm-ghost { width: 100%; max-width: 300px; padding: 9px; border-radius: 12px; font-weight: 700; font-size: .82rem; display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none; cursor: pointer; }
.qm-primary { background: #0f172a; color: #fff; border: none; }
.qm-ghost { background: #fff; color: #334155; border: 1px solid #e2e8f0; }

/* Phones: the menu is a sheet at the bottom of the screen, the windows take the whole width */
/* Payment link */
.qm-amount { position: relative; }
.qm-amount .qm-input { font-size: 1.35rem; font-weight: 800; padding: 10px 70px 10px 14px; letter-spacing: .01em; }
.qm-amount span { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); font-size: .8rem; font-weight: 800; color: #64748b; background: #f1f5f9; border-radius: 8px; padding: 3px 8px; }
.qm-hint.warn { color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 6px 10px; }
.qm-connect { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px; padding: 14px 6px 6px; }
.qm-connect > i { width: 52px; height: 52px; border-radius: 16px; display: grid; place-items: center; background: #e0e7ff; color: #4338ca; font-size: 1.3rem; }
.qm-connect b { font-size: .95rem; color: #0f172a; }
.qm-connect p { margin: 0; font-size: .8rem; color: #475569; line-height: 1.6; }

@media (max-width: 640px) {
  .qa-menu { position: fixed; inset-inline: 8px; bottom: 76px; width: auto; }
  .qm-wrap { align-items: flex-end; padding: 0; }
  .qm { max-width: none; border-radius: 20px 20px 0 0; max-height: 94vh; }
}
@media (prefers-reduced-motion: reduce) { .qa-menu { animation: none; } .qa-tile:hover:not(:disabled) { transform: none; } }
</style>
