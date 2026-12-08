<!--
  One customer account, for the platform admin.
    • Header: who it is, its state, and the numbers that matter (messages this month, wallet, numbers, team, access)
    • Smart notes: what blocks this customer right now (limit reached, empty wallet with charges on, Meta closed,
      unpaid invoices…), each with the button that fixes it
    • Tabs: Overview · Plan & access · Wallet & billing · Numbers & API · Support & security
  Settings (limit, access, billing rules, AI quota, currency) are edited anywhere and saved together from the bar
  that appears when something changed. Server: src/modules/admin (admin.routes / admin.service).
-->
<template>
  <div class="td min-h-screen bg-slate-50 p-4 md:p-8 text-slate-800" :class="{ 'pb-36': dirty }">
    <router-link to="/tenants" class="td-back">
      <svg viewBox="0 0 24 24" class="td-ic flip-rtl" v-html="ICONS.back"></svg>
      {{ t('كل العملاء', 'All tenants') }}
    </router-link>

    <div v-if="loading && !tenant" class="td-card text-center py-16 text-slate-400">{{ t('جاري تحميل الحساب…', 'Loading the account…') }}</div>
    <div v-else-if="error" class="td-card text-red-600">{{ error }}</div>

    <template v-else-if="tenant">
      <!-- ══ HEADER ══ -->
      <section class="td-hero">
        <div class="td-hero-top">
          <div class="td-avatar" :class="{ off: !tenant.isActive }">{{ initials }}</div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <h1 class="td-name">{{ tenant.name }}</h1>
              <span class="td-pill" :class="tenant.isActive ? 'green' : 'red'"><i class="td-dot"></i>{{ tenant.isActive ? t('نشط', 'Active') : t('موقوف', 'Disabled') }}</span>
              <span class="td-pill blue">{{ planLabel(tenant.plan) }}</span>
              <span v-if="openSession" class="td-pill amber"><i class="td-dot pulse"></i>{{ t('جلسة دعم مفتوحة', 'Support session open') }}</span>
            </div>
            <div class="td-sub">
              <span dir="ltr">{{ tenant.email }}</span>
              <template v-if="tenant.companyName"> · {{ tenant.companyName }}</template>
              · {{ t('انضم', 'Joined') }} {{ joinedAgo }}
            </div>
          </div>
          <div class="td-hero-actions">
            <button type="button" class="td-btn dark" :disabled="impersonating || !tenant.isActive" :title="tenant.isActive ? t('يفتح لوحة العميل 30 دقيقة، والعميل ما بيوصله إشعار', 'Opens the customer dashboard for 30 minutes; the customer is not notified') : t('فعّل الحساب أولاً', 'Enable the account first')" @click="impersonate">
              <svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.login"></svg>
              {{ impersonating ? t('جاري الفتح…', 'Opening…') : t('ادخل كهذا العميل', 'Log in as customer') }}
            </button>
            <button type="button" class="td-btn" @click="openInvoiceModal">
              <svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.receipt"></svg>
              {{ t('فاتورة', 'Receipt') }}
            </button>
            <div class="relative">
              <button type="button" class="td-btn square" :aria-label="t('المزيد', 'More')" @click.stop="menuOpen = !menuOpen">
                <svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.more"></svg>
              </button>
              <div v-if="menuOpen" class="td-menu" @click="menuOpen = false">
                <button type="button" @click="openPasswordModal"><svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.key"></svg>{{ t('تعيين كلمة سر جديدة', 'Set a new password') }}</button>
                <button type="button" @click="copyId"><svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.copy"></svg>{{ t('نسخ رقم الحساب', 'Copy account ID') }}</button>
                <button type="button" :class="tenant.isActive ? 'danger' : 'ok'" @click="toggleStatus">
                  <svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.power"></svg>{{ tenant.isActive ? t('إيقاف الحساب', 'Disable account') : t('تفعيل الحساب', 'Enable account') }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="td-kpis">
          <button type="button" class="td-kpi" @click="goTo('access', 'limit')">
            <span class="td-kpi-label">{{ t('رسائل هالشهر', 'Messages this month') }}</span>
            <span class="td-kpi-value">{{ fmt(sentThisMonth) }} <small>/ {{ unlimited ? '∞' : fmt(savedLimit) }}</small></span>
            <span v-if="!unlimited" class="td-bar"><i :style="{ width: usagePct + '%' }" :class="usagePct >= 100 ? 'red' : usagePct >= 80 ? 'amber' : ''"></i></span>
            <span v-else class="td-kpi-hint">{{ t('بلا حد', 'No limit') }}</span>
          </button>
          <button type="button" class="td-kpi" @click="goTo('billing')">
            <span class="td-kpi-label">{{ t('المحفظة', 'Wallet') }}</span>
            <span class="td-kpi-value" :class="{ 'text-red-600': chargesOn && balance <= 0 }">{{ money(balance) }}</span>
            <span class="td-kpi-hint">{{ chargesOn ? t('الحملات بتنخصم منها', 'Campaigns are charged') : t('بدون خصم', 'Not charged') }}</span>
          </button>
          <button type="button" class="td-kpi" @click="goTo('channels')">
            <span class="td-kpi-label">{{ t('أرقام واتساب الرسمية', 'Official numbers') }}</span>
            <span class="td-kpi-value">{{ tenant.channels?.length || 0 }}<small v-if="limitOf('NUMBERS')"> / {{ limitOf('NUMBERS') }}</small></span>
            <span class="td-kpi-hint">QR: {{ qrConnected ? t('مربوط', 'connected') : t('غير مربوط', 'not linked') }}</span>
          </button>
          <button type="button" class="td-kpi" @click="goTo('overview', 'limits')">
            <span class="td-kpi-label">{{ t('أعضاء الفريق', 'Team members') }}</span>
            <span class="td-kpi-value">{{ addons?.limits?.USERS?.used ?? '—' }}<small v-if="limitOf('USERS')"> / {{ limitOf('USERS') }}</small></span>
            <span class="td-kpi-hint">{{ t('حسب الباقة والإضافات', 'Plan + add-ons') }}</span>
          </button>
          <button type="button" class="td-kpi" @click="goTo('access', 'features')">
            <span class="td-kpi-label">{{ t('الميزات المفتوحة', 'Features open') }}</span>
            <span class="td-kpi-value">{{ openCount }} <small>/ {{ ALL_FEATURE_KEYS.length }}</small></span>
            <span class="td-kpi-hint">Meta {{ metaOpen ? '✓' : '✗' }} · {{ t('المحادثات', 'Live Chat') }} {{ effectiveFeatures.includes('LIVE_CHAT') ? '✓' : '✗' }}</span>
          </button>
        </div>
      </section>

      <!-- ══ SMART NOTES ══ -->
      <section v-if="insights.length" class="td-insights">
        <div v-for="n in insights" :key="n.key" class="td-insight" :class="n.level">
          <svg viewBox="0 0 24 24" class="td-ic lg" v-html="n.level === 'info' ? ICONS.info : ICONS.alert"></svg>
          <div class="flex-1 min-w-0">
            <b>{{ n.title }}</b>
            <span>{{ n.text }}</span>
          </div>
          <button v-if="n.action" type="button" class="td-btn sm" @click="n.action.run">{{ n.action.label }}</button>
        </div>
      </section>

      <!-- ══ TABS ══ -->
      <nav class="td-tabs" role="tablist">
        <button v-for="tb in tabs" :key="tb.key" type="button" role="tab" :aria-selected="tab === tb.key" :class="{ on: tab === tb.key }" @click="setTab(tb.key)">
          <svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS[tb.icon]"></svg>
          {{ tb.label }}
          <i v-if="tb.dirty" class="td-tab-dot" :title="t('فيه تغييرات ما انحفظت', 'Unsaved changes')"></i>
        </button>
      </nav>

      <!-- ── Overview ── -->
      <div v-show="tab === 'overview'" class="td-grid">
        <section class="td-card">
          <h2 class="td-h2">{{ t('معلومات الحساب', 'Account') }}</h2>
          <dl class="td-dl">
            <div><dt>{{ t('الإيميل', 'E-mail') }}</dt><dd dir="ltr">{{ tenant.email }}</dd></div>
            <div><dt>{{ t('الشركة', 'Company') }}</dt><dd>{{ tenant.companyName || '—' }}</dd></div>
            <div><dt>{{ t('تاريخ التسجيل', 'Signed up') }}</dt><dd>{{ dateTime(tenant.createdAt) }}</dd></div>
            <div><dt>{{ t('الباقة', 'Plan') }}</dt><dd>{{ planLabel(tenant.plan) }}</dd></div>
            <div><dt>{{ t('العملة', 'Currency') }}</dt><dd>{{ tenant.currency || 'SAR' }}</dd></div>
            <div><dt>{{ t('رقم الحساب', 'Account ID') }}</dt><dd dir="ltr" class="font-mono text-xs">{{ tenant.id }}</dd></div>
          </dl>
        </section>

        <section class="td-card">
          <div class="flex items-center justify-between gap-2 mb-3">
            <h2 class="td-h2 m-0">{{ t('الرسائل آخر 6 شهور', 'Messages, last 6 months') }}</h2>
            <span class="td-legend"><i class="sent"></i>{{ t('مرسلة', 'Sent') }} <i class="failed"></i>{{ t('فاشلة', 'Failed') }}</span>
          </div>
          <div v-if="usageMonths.length" class="td-chart">
            <div v-for="m in usageMonths" :key="m.key" class="td-col" :title="`${m.label}: ${m.sent} / ${m.failed}`">
              <span class="td-col-num">{{ fmt(m.sent) }}</span>
              <div class="td-col-bars">
                <i class="sent" :style="{ height: m.sentPct + '%' }"></i>
                <i class="failed" :style="{ height: m.failedPct + '%' }"></i>
              </div>
              <span class="td-col-label">{{ m.label }}</span>
            </div>
          </div>
          <p v-else class="td-empty">{{ t('ما بعت أي رسالة لسا.', 'No messages sent yet.') }}</p>
        </section>

        <section id="limits" class="td-card">
          <h2 class="td-h2">{{ t('الحدود والإضافات', 'Limits & add-ons') }}</h2>
          <div v-if="addons" class="grid grid-cols-2 gap-3">
            <div v-for="(l, kind) in addons.limits" :key="kind" class="td-stat">
              <span class="td-stat-label">{{ kind === 'USERS' ? t('أعضاء الفريق', 'Team members') : kind === 'QR_NUMBERS' ? t('أرقام الباركود (QR)', 'QR numbers') : t('أرقام واتساب (ميتا)', 'WhatsApp numbers (Meta)') }}</span>
              <span class="td-stat-value">{{ l.used }} <small>/ {{ l.limit === null ? '∞' : l.limit }}</small></span>
              <span class="td-stat-hint">{{ l.custom ? t('خاص بالحساب', 'This account') : t('الباقة', 'Plan') }} {{ l.included === null ? t('بلا حد', 'no limit') : l.included }}{{ l.extra ? ` + ${l.extra} ${t('إضافة', 'add-on')}` : '' }}</span>
            </div>
          </div>
          <div v-if="addons?.purchases?.length" class="mt-3">
            <div v-for="a in addons.purchases" :key="a.id" class="td-row">
              <span>{{ a.kind === 'USERS' ? t('عضو فريق', 'Team member') : a.kind === 'QR_NUMBERS' ? t('رقم باركود', 'QR number') : t('رقم ميتا', 'Meta number') }} × {{ a.quantity }} · {{ a.unitPrice }} {{ t('ر.س/شهر', 'SAR/mo') }}</span>
              <span class="flex items-center gap-2">
                <span class="td-tag" :class="a.status === 'ACTIVE' ? 'green' : a.status === 'PENDING' ? 'amber' : ''">{{ a.status === 'PENDING' ? t('بانتظار الدفع', 'Awaiting payment') : a.status === 'ACTIVE' ? t('فعّالة', 'Active') : t('ملغاة', 'Cancelled') }}</span>
                <button v-if="a.status !== 'CANCELLED'" type="button" class="td-link danger" @click="cancelAddon(a)">{{ t('إلغاء', 'Cancel') }}</button>
              </span>
            </div>
          </div>
          <p v-else-if="addons" class="td-empty">{{ t('ما في إضافات.', 'No add-ons.') }}</p>
        </section>
      </div>

      <!-- ── Plan & access ── -->
      <div v-show="tab === 'access'" class="td-stack">
        <section class="td-card">
          <h2 class="td-h2">{{ t('الباقة', 'Plan') }}</h2>
          <p class="td-help">{{ t('تغيير الباقة بيغيّر الميزات الأساسية، وبيرجّع حد الرسائل الشهري لحد الباقة الجديدة. الميزات اللي فتحتيها له بإيدك بتضل مفتوحة.', 'Changing the plan changes the base features and resets the monthly message limit to the new plan\'s limit. Features you opened by hand stay open.') }}</p>
          <div class="td-plans">
            <button v-for="p in dbPlans" :key="p.planCode" type="button" class="td-plan" :class="{ on: selectedPlan === p.planCode, current: tenant.plan === p.planCode }" @click="selectedPlan = p.planCode">
              <span class="td-plan-name">{{ planLabel(p.planCode) }}</span>
              <span class="td-plan-meta">{{ p.limit === 0 || p.limit > 100000 ? t('رسائل بلا حد', 'Unlimited messages') : `${fmt(p.limit)} ${t('رسالة/شهر', 'msgs/mo')}` }}</span>
              <span class="td-plan-meta">{{ (p.featureFlags || []).filter(k => ALL_FEATURE_KEYS.includes(k)).length }} {{ t('ميزة', 'features') }}</span>
              <span v-if="tenant.plan === p.planCode" class="td-plan-badge">{{ t('الحالية', 'Current') }}</span>
            </button>
          </div>
          <div class="flex items-center gap-3 mt-4 flex-wrap">
            <button type="button" class="td-btn primary" :disabled="isUpdatingPlan || selectedPlan === tenant.plan || dirty" @click="updatePlan">{{ isUpdatingPlan ? t('جاري التطبيق…', 'Applying…') : t('طبّق الباقة', 'Apply plan') }}</button>
            <span v-if="dirty && selectedPlan !== tenant.plan" class="text-xs text-amber-700">{{ t('احفظ التغييرات أولاً', 'Save your changes first') }}</span>
          </div>
        </section>

        <section id="limit" class="td-card">
          <h2 class="td-h2">{{ t('حد الرسائل الشهري', 'Monthly message limit') }}</h2>
          <p class="td-help">{{ t('أقصى عدد رسائل واتساب بيبعتها هالحساب بالشهر: ردود المحادثات والإرسال من الـ API ورموز التحقق OTP. الحملات مش محسوبة هون لأنها بتنخصم من المحفظة. لما يوصل للحد، الإرسال بيوقف لأول الشهر الجاي.', 'The most WhatsApp messages this account sends in a month: chat replies, API sends and OTP codes. Campaigns are not counted here because the wallet pays for them. At the limit, sending stops until next month.') }}</p>
          <div class="flex items-center gap-3 flex-wrap">
            <input v-model.number="settingsForm.monthlyLimit" type="number" min="0" step="1" dir="ltr" class="td-input w-40" />
            <div class="td-chips">
              <button type="button" :class="{ on: settingsForm.monthlyLimit === planLimit }" @click="settingsForm.monthlyLimit = planLimit">{{ t('حسب الباقة', 'Plan') }} ({{ planLimit === 0 ? '∞' : fmt(planLimit) }})</button>
              <button v-for="n in [1000, 10000]" :key="n" type="button" :class="{ on: settingsForm.monthlyLimit === n }" @click="settingsForm.monthlyLimit = n">{{ fmt(n) }}</button>
              <button type="button" :class="{ on: settingsForm.monthlyLimit === 0 }" @click="settingsForm.monthlyLimit = 0">{{ t('بلا حد', 'No limit') }}</button>
            </div>
          </div>
          <p class="td-note">
            {{ t('استخدم هالشهر', 'Used this month') }}: <b>{{ fmt(sentThisMonth) }}</b>
            <template v-if="settingsForm.monthlyLimit > 0"> {{ t('من', 'of') }} {{ fmt(settingsForm.monthlyLimit) }}</template>
            <template v-else> · {{ t('0 يعني بلا حد', '0 means no limit') }}</template>
            <template v-if="tenant.plan === 'ENTERPRISE'"> · {{ t('باقة ENTERPRISE دايماً بلا حد', 'ENTERPRISE is always unlimited') }}</template>
          </p>
        </section>

        <section id="features" class="td-card">
          <div class="flex items-start justify-between gap-3 flex-wrap mb-2">
            <div>
              <h2 class="td-h2 m-0">{{ t('الميزات اللي بيشوفها', 'What the customer can use') }}</h2>
              <p class="td-help mt-1">{{ t('المعلّم بيظهر بقائمته ويشتغل؛ غير المعلّم بيختفي. «خاص» يعني مختلف عن الباقة ومحفوظ لهالحساب بس.', 'Ticked shows in their menu and works; unticked is hidden. "Custom" means different from the plan, kept for this account only.') }}</p>
            </div>
            <div class="td-chips">
              <button type="button" @click="openEverything">{{ t('افتح كل شي', 'Open everything') }}</button>
              <button type="button" @click="effectiveFeatures = [...META_FEATURE_KEYS, ...effectiveFeatures.filter(k => !META_FEATURE_KEYS.includes(k)), 'LIVE_CHAT']">{{ t('Meta + المحادثات', 'Meta + Live Chat') }}</button>
              <button type="button" @click="resetFeatures">{{ t('رجّع حسب الباقة', 'Reset to plan') }}</button>
            </div>
          </div>
          <FeatureGroups v-model="effectiveFeatures" :plan-default="planFeatures" />
          <p class="td-note">{{ t('المحادثات (Live Chat) بتشمل التذاكر ومحادثات الفريق وويدجت الموقع وInstagram وMessenger.', 'Live Chat includes tickets, team chat, the website widget, Instagram and Messenger.') }}</p>
        </section>

        <section class="td-card">
          <h2 class="td-h2">{{ t('حصة الذكاء الاصطناعي', 'AI quota') }}</h2>
          <p class="td-help">{{ t('كم توكن بالشهر بيستهلك من مفتاح Gemini المشترك (الموظف الذكي، اقتراح الردود، الترجمة). فاضي = حسب الباقة. 0 = ما بيستخدم المفتاح المشترك أبداً (بيقدر يحط مفتاحه).', 'Tokens per month on the shared Gemini key (AI agent, reply suggestions, translation). Empty = the plan\'s quota. 0 = never uses the shared key (they can add their own).') }}</p>
          <div class="flex items-center gap-3 flex-wrap">
            <input v-model="aiQuotaTokens" type="number" min="0" step="1000" dir="ltr" :placeholder="t('حسب الباقة', 'Plan quota')" class="td-input w-48" />
            <div class="td-chips">
              <button type="button" :class="{ on: aiQuotaTokens === '' }" @click="aiQuotaTokens = ''">{{ t('حسب الباقة', 'Plan') }}</button>
              <button v-for="n in [100000, 1000000]" :key="n" type="button" :class="{ on: aiQuotaTokens === n }" @click="aiQuotaTokens = n">{{ fmt(n) }}</button>
              <button type="button" :class="{ on: aiQuotaTokens === 0 }" @click="aiQuotaTokens = 0">{{ t('بدون', 'None') }}</button>
            </div>
          </div>
        </section>

        <section id="number-limits" class="td-card">
          <h2 class="td-h2">{{ t('حد الأرقام لهالحساب', 'Number limits for this account') }}</h2>
          <p class="td-help">{{ t('كم رقم بيقدر يربط هالحساب، بدل حد الباقة. فاضي = حسب الباقة. 0 = ما بيقدر يربط. الإضافات اللي بيشتريها بتنزاد فوق هالحد.', 'How many numbers this account can link, in place of the plan\'s limit. Empty = the plan. 0 = none. Add-ons they buy count on top.') }}</p>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div v-for="row in numberLimitRows" :key="row.key" class="flex flex-col gap-2">
              <b class="text-sm">{{ row.label }}</b>
              <div class="flex items-center gap-3 flex-wrap">
                <input v-model="row.model.value" type="number" min="0" step="1" dir="ltr" :placeholder="planLimitText(row.planKey)" class="td-input w-32" />
                <div class="td-chips">
                  <button type="button" :class="{ on: row.model.value === '' }" @click="row.model.value = ''">{{ t('حسب الباقة', 'Plan') }}</button>
                  <button type="button" :class="{ on: row.model.value === 0 }" @click="row.model.value = 0">{{ t('ولا رقم', 'None') }}</button>
                </div>
              </div>
              <small class="td-note m-0">{{ t('الباقة', 'Plan') }}: {{ planLimitText(row.planKey) }}<template v-if="addons?.limits?.[row.kind]"> · {{ t('مربوط هلق', 'Linked now') }}: {{ addons.limits[row.kind].used }}</template></small>
            </div>
          </div>
        </section>

        <section id="qr-safety" class="td-card">
          <h2 class="td-h2">{{ t('حماية أرقام الباركود من الحظر', 'QR number ban protection') }}</h2>
          <p class="td-help">{{ t('كل رقم باركود ببعت رسالة وحدة بكل مرة، بفاصل عشوائي بين الرسالة والتانية، ولحد يومي. الرقم المربوط جديد بيبلش بحد أقل وبيكبر خلال أسبوعين. فاضي = الافتراضي. التغيير بيوصل للإرسال خلال دقيقة.', 'Each QR number sends one message at a time, a random gap apart, up to a daily limit. A newly linked number starts lower and grows over two weeks. Empty = the default. A change reaches the sending within a minute.') }}</p>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div class="flex flex-col gap-2">
              <b class="text-sm">{{ t('الحد اليومي لكل رقم', 'Daily limit per number') }}</b>
              <div class="flex items-center gap-3 flex-wrap">
                <input v-model="qrDailyLimit" type="number" min="0" step="1" dir="ltr" :placeholder="String(qrSafety?.defaults?.dailyLimit ?? '')" class="td-input w-28" />
                <div class="td-chips">
                  <button type="button" :class="{ on: qrDailyLimit === '' }" @click="qrDailyLimit = ''">{{ t('الافتراضي', 'Default') }}</button>
                  <button type="button" :class="{ on: qrDailyLimit === 0 }" @click="qrDailyLimit = 0">{{ t('بلا حد', 'No limit') }}</button>
                </div>
              </div>
              <small class="td-note m-0">{{ t('الافتراضي', 'Default') }}: {{ qrSafety?.defaults?.dailyLimit ?? '—' }} {{ t('رسالة باليوم', 'a day') }}</small>
            </div>
            <div class="flex flex-col gap-2">
              <b class="text-sm">{{ t('الفاصل بين الرسائل (بالثواني)', 'Gap between messages (seconds)') }}</b>
              <div class="flex items-center gap-2" dir="ltr">
                <input v-model="qrGapMin" type="number" min="1" max="300" step="1" :placeholder="String(qrSafety?.defaults?.gapMin ?? '')" class="td-input w-20" :aria-label="t('أقل فاصل', 'Shortest gap')" />
                <span>–</span>
                <input v-model="qrGapMax" type="number" min="1" max="600" step="1" :placeholder="String(qrSafety?.defaults?.gapMax ?? '')" class="td-input w-20" :aria-label="t('أطول فاصل', 'Longest gap')" />
              </div>
              <small class="td-note m-0">{{ t('الافتراضي', 'Default') }}: {{ qrSafety?.defaults?.gapMin ?? '—' }}–{{ qrSafety?.defaults?.gapMax ?? '—' }} · {{ t('الفاصل بينختار عشوائياً بكل مرة', 'picked at random each time') }}</small>
            </div>
            <div class="flex flex-col gap-2">
              <b class="text-sm">{{ t('تسخين الرقم الجديد', 'Warm-up of a new number') }}</b>
              <div class="td-chips">
                <button type="button" :class="{ on: qrWarmup }" @click="qrWarmup = true">{{ t('شغّال', 'On') }}</button>
                <button type="button" :class="{ on: !qrWarmup }" @click="qrWarmup = false">{{ t('موقّف', 'Off') }}</button>
              </div>
              <small v-if="qrSafety" class="td-note m-0">{{ t(`بيبلش بـ ${qrSafety.defaults.warmupStart} رسالة باليوم وبيوصل للحد اليومي بعد ${qrSafety.defaults.warmupDays} يوم`, `Starts at ${qrSafety.defaults.warmupStart} a day and reaches the daily limit after ${qrSafety.defaults.warmupDays} days`) }}</small>
            </div>
          </div>
          <div v-if="qrSafety?.numbers?.length" class="overflow-x-auto mt-4">
            <table class="td-table">
              <thead><tr><th>{{ t('الرقم', 'Number') }}</th><th>{{ t('الحالة', 'Status') }}</th><th>{{ t('بعت اليوم / الحد', 'Sent today / limit') }}</th><th>{{ t('التسخين', 'Warm-up') }}</th></tr></thead>
              <tbody>
                <tr v-for="n in qrSafety.numbers" :key="n.id">
                  <td><span dir="ltr">{{ n.phoneNumber ? `+${n.phoneNumber}` : '—' }}</span><small v-if="n.name" class="td-note"> · {{ n.name }}</small></td>
                  <td><span class="td-tag" :class="n.error === 'BANNED' ? 'amber' : n.status === 'CONNECTED' ? 'green' : ''">{{ qrStatusText(n) }}</span></td>
                  <td dir="ltr">{{ n.sentToday ?? '—' }} / {{ n.limit ?? '∞' }}</td>
                  <td>{{ n.warmupDay ? t(`اليوم ${n.warmupDay} من ${qrSafety.defaults.warmupDays}`, `Day ${n.warmupDay} of ${qrSafety.defaults.warmupDays}`) : '—' }}</td>
                </tr>
              </tbody>
            </table>
            <small class="td-note">{{ t('حسب الإعدادات المحفوظة. اليوم بتوقيت الرياض.', 'Per the saved settings. Days are in Riyadh time.') }}</small>
          </div>
        </section>
      </div>

      <!-- ── Wallet & billing ── -->
      <div v-show="tab === 'billing'" class="td-stack">
        <div class="td-grid">
          <section class="td-card">
            <div class="flex items-start justify-between gap-3">
              <div>
                <h2 class="td-h2 m-0">{{ t('المحفظة', 'Wallet') }}</h2>
                <div class="td-balance" :class="{ neg: balance < 0 }">{{ money(balance) }}</div>
                <div class="td-note m-0" v-if="walletSummary">{{ t('صرف هالشهر', 'Spent this month') }}: {{ money(walletSummary.spentThisMonth) }}</div>
              </div>
            </div>
            <div class="td-seg mt-4">
              <button v-for="a in WALLET_ACTIONS" :key="a.key" type="button" :class="{ on: walletForm.action === a.key }" @click="walletForm.action = a.key">{{ t(a.ar, a.en) }}</button>
            </div>
            <div class="flex gap-2 mt-3">
              <input v-model="walletForm.amount" type="number" step="0.01" min="0" dir="ltr" class="td-input flex-1" placeholder="0.00" />
              <button type="button" class="td-btn primary" :disabled="isUpdatingWallet || !(Number(walletForm.amount) > 0)" @click="updateWallet">{{ isUpdatingWallet ? '…' : t('نفّذ', 'Apply') }}</button>
            </div>
            <input v-model="walletForm.note" maxlength="500" class="td-input mt-2" :placeholder="t('ملاحظة بتظهر للعميل بسجل محفظته، مثال: تحويل بنكي #1042', 'Note the customer sees in their wallet history, e.g. Bank transfer #1042')" />
            <p v-if="Number(walletForm.amount) > 0" class="td-note">{{ t('الرصيد بعد العملية', 'Balance after') }}: <b>{{ money(balanceAfter) }}</b></p>
          </section>

          <section class="td-card">
            <h2 class="td-h2">{{ t('قواعد الفوترة', 'Billing rules') }}</h2>

            <label class="td-switch-row">
              <span class="flex-1 min-w-0">
                <b>{{ t('اخصم الحملات والاشتراكات من محفظته', 'Charge campaigns and subscriptions to the wallet') }}</b>
                <small>{{ settingsForm.deductBalance
                  ? t('مفعّل: كل حملة بتنخصم من رصيده قبل ما تنبعت (وما بتنبعت إذا الرصيد ما بيكفي)، والاشتراك الشهري لقنوات Instagram وMessenger وTikTok والويدجت كمان. الرسائل الفاشلة بترجع لمحفظته.', 'On: each campaign is charged before it sends (and does not send without enough balance), and so is the monthly fee of Instagram, Messenger, TikTok and widget channels. Failed messages are refunded.')
                  : t('مطفّي: بيبعت حملات وبيستخدم القنوات ببلاش، بدون ما يمس رصيده. مناسب للتجربة أو لعميل بيدفع بفاتورة شهرية.', 'Off: campaigns and channels are free for this account, the wallet is not touched. Good for a trial or a customer billed by invoice.') }}</small>
                <small v-if="!platformCharges" class="text-amber-700">{{ t('الخصم مطفّي على مستوى المنصة كلها (الإعدادات)، فهالخيار ما إله أثر هلق.', 'Wallet charges are off for the whole platform (Settings), so this has no effect now.') }}</small>
              </span>
              <input v-model="settingsForm.deductBalance" type="checkbox" class="td-switch" />
            </label>

            <div class="td-field">
              <b>{{ t('مين بيدفع رسوم Meta على رسائل الحملات؟', 'Who pays Meta for campaign messages?') }}</b>
              <div class="td-options">
                <label v-for="o in payerOptions" :key="o.value" class="td-option" :class="{ on: metaFeesPaidBy === o.value }">
                  <input v-model="metaFeesPaidBy" type="radio" :value="o.value" class="sr-only" />
                  <span class="td-option-title">{{ o.title }}</span>
                  <span class="td-option-text">{{ o.text }}</span>
                  <span class="td-option-price">{{ t('رسالة تسويقية', 'Marketing message') }} ≈ <b dir="ltr">{{ o.price }}</b></span>
                </label>
              </div>
              <small class="td-note">{{ t('بيتطبق على الحملات الجديدة. الأسعار من إعدادات المنصة.', 'Applies to new campaigns. Prices come from the platform settings.') }}</small>
            </div>

            <div class="td-field">
              <b>{{ t('عملة الحساب', 'Account currency') }}</b>
              <div class="td-seg">
                <button v-for="c in ['SAR', 'USD']" :key="c" type="button" :class="{ on: settingsForm.currency === c }" @click="settingsForm.currency = c">{{ c === 'SAR' ? t('ريال سعودي', 'Saudi riyal') : t('دولار', 'US dollar') }}</button>
              </div>
              <small class="td-note">{{ t('بالعملة هاي بينحسب رصيده وأسعار حملاته.', 'His wallet and campaign prices are in this currency.') }}</small>
            </div>
          </section>
        </div>

        <section class="td-card">
          <div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
            <h2 class="td-h2 m-0">{{ t('الفواتير', 'Invoices') }}</h2>
            <button type="button" class="td-btn sm" @click="openInvoiceModal">+ {{ t('فاتورة جديدة', 'New receipt') }}</button>
          </div>
          <div class="overflow-x-auto">
            <table v-if="tenant.invoices?.length" class="td-table">
              <thead><tr><th>{{ t('التاريخ', 'Date') }}</th><th>{{ t('المبلغ', 'Amount') }}</th><th>{{ t('الدورة', 'Cycle') }}</th><th>{{ t('الحالة', 'Status') }}</th><th></th></tr></thead>
              <tbody>
                <tr v-for="inv in tenant.invoices" :key="inv.id">
                  <td>{{ dateOnly(inv.createdAt) }}</td>
                  <td class="font-bold" dir="ltr">{{ inv.amount }}</td>
                  <td>{{ inv.billingCycle || '—' }}</td>
                  <td>
                    <select v-model="inv.status" class="td-select" :class="statusClass(inv.status)" @change="updateInvoiceStatus(inv.id, inv.status)">
                      <option value="PENDING">{{ t('بانتظار الدفع', 'Pending') }}</option>
                      <option value="PAID">{{ t('مدفوعة', 'Paid') }}</option>
                      <option value="CANCELLED">{{ t('ملغاة', 'Cancelled') }}</option>
                    </select>
                  </td>
                  <td><a :href="getInvoiceUrl(inv.id)" target="_blank" rel="noopener" class="td-link">{{ t('عرض', 'View') }}</a></td>
                </tr>
              </tbody>
            </table>
            <p v-else class="td-empty">{{ t('ما في فواتير.', 'No invoices.') }}</p>
          </div>
        </section>

        <section class="td-card">
          <h2 class="td-h2">{{ t('سجل المحفظة', 'Wallet history') }}</h2>
          <div class="overflow-x-auto">
            <table v-if="walletTx.length" class="td-table">
              <thead><tr><th>{{ t('التاريخ', 'Date') }}</th><th>{{ t('النوع', 'Type') }}</th><th>{{ t('التفاصيل', 'Details') }}</th><th class="text-end">{{ t('المبلغ', 'Amount') }}</th><th class="text-end">{{ t('الرصيد', 'Balance') }}</th></tr></thead>
              <tbody>
                <tr v-for="tx in walletTx" :key="tx.id">
                  <td class="whitespace-nowrap">{{ dateTime(tx.createdAt) }}</td>
                  <td class="whitespace-nowrap"><span class="td-tag">{{ txLabel(tx.type) }}</span></td>
                  <td>{{ tx.description || '—' }}</td>
                  <td class="text-end font-bold whitespace-nowrap" dir="ltr" :class="tx.amount >= 0 ? 'text-emerald-600' : 'text-red-600'">{{ tx.amount >= 0 ? '+' : '' }}{{ tx.amount }}</td>
                  <td class="text-end whitespace-nowrap" dir="ltr">{{ tx.balanceAfter }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="td-empty">{{ t('ما في حركات بالمحفظة.', 'No wallet activity yet.') }}</p>
          </div>
          <button v-if="walletPage < walletPages" type="button" class="td-btn sm mt-3" @click="loadWalletTx(false)">{{ t('عرض المزيد', 'Load more') }}</button>
        </section>
      </div>

      <!-- ── Numbers & API ── -->
      <div v-show="tab === 'channels'" class="td-stack">
        <section class="td-card">
          <div class="flex items-center justify-between gap-2 mb-1 flex-wrap">
            <h2 class="td-h2 m-0">{{ t('أرقام واتساب الرسمية (Meta)', 'Official WhatsApp numbers (Meta)') }}</h2>
            <button v-if="!showMetaForm" type="button" class="td-btn sm" @click="openMetaForm()">+ {{ t('إضافة رقم يدوياً', 'Add a number by hand') }}</button>
          </div>
          <p class="td-help">{{ t('العادة إنو العميل يربط رقمه بنفسه من «ربط Meta». الإضافة اليدوية للحالات الخاصة بس.', 'Customers usually connect their number themselves from "Meta connection". Adding by hand is for special cases.') }}</p>

          <div v-if="!showMetaForm">
            <div v-for="channel in tenant.channels" :key="channel.id" class="td-channel">
              <div class="td-channel-ic"><svg viewBox="0 0 24 24" class="td-ic lg" v-html="ICONS.phone"></svg></div>
              <div class="flex-1 min-w-0">
                <div class="font-bold" dir="ltr">{{ channel.displayPhoneNumber || channel.phoneNumber }}</div>
                <div class="text-xs text-slate-500 truncate" dir="ltr">ID {{ channel.metaPhoneNumberId }} · WABA {{ channel.metaWabaId }}</div>
              </div>
              <button type="button" class="td-btn sm" @click="testMetaConnection(channel)">{{ t('اختبار', 'Test') }}</button>
              <button type="button" class="td-link" @click="openMetaForm(channel)">{{ t('تعديل', 'Edit') }}</button>
            </div>
            <p v-if="!tenant.channels?.length" class="td-empty">{{ t('ما ربط أي رقم رسمي لسا.', 'No official number connected yet.') }}</p>
          </div>

          <div v-else class="td-form">
            <label><span>{{ t('الرقم المعروض', 'Display number') }}</span><input v-model="metaForm.displayPhoneNumber" dir="ltr" class="td-input" placeholder="+966 50 000 0000" /></label>
            <label><span>{{ t('الرقم مع رمز الدولة', 'Number with country code') }}</span><input v-model="metaForm.phoneNumber" dir="ltr" class="td-input" placeholder="966500000000" /></label>
            <label><span>Phone Number ID</span><input v-model="metaForm.metaPhoneNumberId" dir="ltr" class="td-input" /></label>
            <label><span>WABA ID</span><input v-model="metaForm.metaWabaId" dir="ltr" class="td-input" /></label>
            <label class="col-span-full"><span>Permanent Access Token</span>
              <span class="td-secret"><input v-model="metaForm.metaAccessToken" :type="showSecrets ? 'text' : 'password'" dir="ltr" autocomplete="off" class="td-input" /><button type="button" @click="showSecrets = !showSecrets"><svg viewBox="0 0 24 24" class="td-ic" v-html="showSecrets ? ICONS.eyeOff : ICONS.eye"></svg></button></span>
            </label>
            <label class="col-span-full"><span>App Secret</span>
              <span class="td-secret"><input v-model="metaForm.metaAppSecret" :type="showSecrets ? 'text' : 'password'" dir="ltr" autocomplete="off" class="td-input" /><button type="button" @click="showSecrets = !showSecrets"><svg viewBox="0 0 24 24" class="td-ic" v-html="showSecrets ? ICONS.eyeOff : ICONS.eye"></svg></button></span>
            </label>
            <div class="col-span-full flex gap-2">
              <button type="button" class="td-btn primary" :disabled="isSavingMeta" @click="saveMetaConfig">{{ isSavingMeta ? '…' : t('حفظ الرقم', 'Save number') }}</button>
              <button type="button" class="td-btn" @click="showMetaForm = false">{{ t('إلغاء', 'Cancel') }}</button>
            </div>
          </div>
        </section>

        <section class="td-card">
          <h2 class="td-h2">{{ t('ربط QR (واتساب ويب)', 'QR link (WhatsApp Web)') }}</h2>
          <div class="flex items-center gap-2">
            <span class="td-tag" :class="qrConnected ? 'green' : ''">{{ tenant.sessionStatus || 'DISCONNECTED' }}</span>
            <span class="text-sm text-slate-500">{{ qrConnected ? t('عنده رقم مربوط بالباركود.', 'A number is linked by QR.') : t('ما في رقم مربوط بالباركود.', 'No number is linked by QR.') }}</span>
          </div>
        </section>

        <section class="td-card">
          <h2 class="td-h2">{{ t('مفاتيح الـ API', 'API keys') }}</h2>
          <div class="overflow-x-auto">
            <table v-if="tenant.apiKeys?.length" class="td-table">
              <thead><tr><th>{{ t('الاسم', 'Label') }}</th><th>{{ t('البداية', 'Prefix') }}</th><th>{{ t('آخر استخدام', 'Last used') }}</th><th>{{ t('الحالة', 'State') }}</th></tr></thead>
              <tbody>
                <tr v-for="key in tenant.apiKeys" :key="key.id">
                  <td class="font-semibold">{{ key.label || 'Default' }}</td>
                  <td><code class="td-code" dir="ltr">sk_{{ key.keyPrefix }}…</code></td>
                  <td>{{ key.lastUsedAt ? dateOnly(key.lastUsedAt) : t('أبداً', 'Never') }}</td>
                  <td><span class="td-tag" :class="key.isActive === false ? '' : 'green'">{{ key.isActive === false ? t('موقوف', 'Off') : t('فعّال', 'Active') }}</span></td>
                </tr>
              </tbody>
            </table>
            <p v-else class="td-empty">{{ t('ما عمل أي مفتاح.', 'No API keys.') }}</p>
          </div>
        </section>
      </div>

      <!-- ── Support & security ── -->
      <div v-show="tab === 'support'" class="td-stack">
        <section class="td-card">
          <div class="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 class="td-h2 m-0">{{ t('الدخول كهذا العميل', 'Logging in as this customer') }}</h2>
              <p class="td-help mt-1">{{ t('جلسة 30 دقيقة بلوحته. ما فيك تغيّر كلمة السر ولا الإيميل ولا مفاتيح الـ API من جوا. كل تغيير بينسجّل هون، والعميل ما بيوصله إشعار.', '30 minutes in their dashboard. The password, e-mail and API keys cannot be changed inside. Every change is listed here; the customer is not notified.') }}</p>
            </div>
            <button type="button" class="td-btn dark" :disabled="impersonating || !tenant.isActive" @click="impersonate">{{ t('ادخل الآن', 'Log in now') }}</button>
          </div>
          <div v-for="s in sessions" :key="s.id" class="td-row">
            <div class="min-w-0">
              <div class="font-semibold text-sm">{{ s.adminEmail }}</div>
              <div class="text-xs text-slate-500">{{ dateTime(s.startedAt) }} · {{ s.actions.length }} {{ t('تغيير', s.actions.length === 1 ? 'change' : 'changes') }}</div>
              <details v-if="s.actions.length" class="mt-1">
                <summary class="td-link text-xs">{{ t('عرض التغييرات', 'Show changes') }}</summary>
                <ul class="td-log"><li v-for="(a, i) in s.actions" :key="i" dir="ltr">{{ timeOnly(a.at) }} {{ a.method }} {{ a.path }} → {{ a.status }}</li></ul>
              </details>
            </div>
            <span class="td-tag" :class="sessionOpen(s) ? 'green' : ''">{{ sessionOpen(s) ? t('مفتوحة الآن', 'Open now') : t('انتهت', 'Ended') }}</span>
          </div>
          <p v-if="!sessions.length" class="td-empty">{{ t('ما في جلسات لسا.', 'No sessions yet.') }}</p>
        </section>

        <section class="td-card">
          <h2 class="td-h2">{{ t('كلمة السر', 'Password') }}</h2>
          <p class="td-help">{{ t('إذا نسي كلمة السر: عيّن وحدة جديدة وابعتله ياها بطريقة آمنة.', 'If they forgot it: set a new one and send it to them safely.') }}</p>
          <button type="button" class="td-btn" @click="openPasswordModal"><svg viewBox="0 0 24 24" class="td-ic" v-html="ICONS.key"></svg>{{ t('تعيين كلمة سر جديدة', 'Set a new password') }}</button>
        </section>

        <section class="td-card danger">
          <h2 class="td-h2">{{ tenant.isActive ? t('إيقاف الحساب', 'Disable the account') : t('تفعيل الحساب', 'Enable the account') }}</h2>
          <p class="td-help">{{ tenant.isActive ? t('الحساب الموقوف ما بيقدر يدخل ولا يبعت رسائل، وبياناته بتضل محفوظة. فيك ترجّعه بأي وقت.', 'A disabled account cannot log in or send, and its data is kept. You can enable it again any time.') : t('الحساب موقوف هلق. التفعيل بيرجّعله الدخول والإرسال.', 'The account is disabled. Enabling restores login and sending.') }}</p>
          <button type="button" class="td-btn" :class="tenant.isActive ? 'red' : 'primary'" @click="toggleStatus">{{ tenant.isActive ? t('إيقاف الحساب', 'Disable account') : t('تفعيل الحساب', 'Enable account') }}</button>
        </section>
      </div>
    </template>

    <!-- ══ SAVE BAR ══ -->
    <transition name="td-up">
      <div v-if="dirty" class="td-savebar" role="region" :aria-label="t('تغييرات غير محفوظة', 'Unsaved changes')">
        <div class="min-w-0">
          <b>{{ t('عندك تغييرات ما انحفظت', 'You have unsaved changes') }}</b>
          <span>{{ changedLabels.join(' · ') }}</span>
        </div>
        <div class="flex gap-2 shrink-0">
          <button type="button" class="td-btn" @click="discardChanges">{{ t('تجاهل', 'Discard') }}</button>
          <button type="button" class="td-btn primary" :disabled="isUpdatingSettings" @click="updateSettings">{{ isUpdatingSettings ? t('جاري الحفظ…', 'Saving…') : t('حفظ التغييرات', 'Save changes') }}</button>
        </div>
      </div>
    </transition>

    <!-- ══ TOAST ══ -->
    <transition name="td-fade">
      <div v-if="toast" class="td-toast" :class="toast.kind">{{ toast.text }}</div>
    </transition>

    <!-- ══ CONFIRM ══ -->
    <div v-if="ask.open" class="td-modal-wrap" @click.self="answer(false)">
      <div class="td-modal sm" role="alertdialog" aria-modal="true">
        <h3>{{ ask.title }}</h3>
        <p>{{ ask.text }}</p>
        <div class="td-modal-actions">
          <button type="button" class="td-btn" @click="answer(false)">{{ t('رجوع', 'Back') }}</button>
          <button type="button" class="td-btn" :class="ask.danger ? 'red' : 'primary'" @click="answer(true)">{{ ask.ok }}</button>
        </div>
      </div>
    </div>

    <!-- ══ RECEIPT ══ -->
    <div v-if="showInvoiceModal" class="td-modal-wrap">
      <div class="td-modal lg">
        <h3>{{ t('فاتورة جديدة', 'New receipt') }}</h3>
        <div v-if="loadingUnbilled" class="text-center py-8 text-slate-500">{{ t('عم نحسب الاستهلاك غير المفوتر…', 'Calculating unbilled usage…') }}</div>
        <template v-else>
          <div class="flex items-end justify-between gap-3 mb-4 flex-wrap">
            <label class="td-form-field">
              <span>{{ t('دورة الفوترة', 'Billing cycle') }}</span>
              <select v-model="billingCycle" class="td-input">
                <option value="Monthly">{{ t('شهري', 'Monthly') }}</option>
                <option value="Yearly">{{ t('سنوي', 'Yearly') }}</option>
                <option value="One-time">{{ t('مرة وحدة', 'One-time') }}</option>
              </select>
            </label>
            <button type="button" class="td-btn sm" @click="addInvoiceItem">+ {{ t('بند يدوي', 'Manual item') }}</button>
          </div>
          <div class="overflow-x-auto border border-slate-200 rounded-xl mb-4">
            <table class="td-table">
              <thead><tr><th>{{ t('البند', 'Item') }}</th><th>{{ t('الوصف', 'Description') }}</th><th class="w-20">{{ t('الكمية', 'Qty') }}</th><th class="w-28">{{ t('السعر', 'Rate') }}</th><th class="w-24">{{ t('المجموع', 'Total') }}</th><th class="w-10"></th></tr></thead>
              <tbody>
                <tr v-for="(item, index) in invoiceItems" :key="item.id">
                  <td><input v-model="item.name" class="td-input sm" /></td>
                  <td><input v-model="item.description" class="td-input sm" /></td>
                  <td><input v-model.number="item.qty" type="number" min="1" class="td-input sm" dir="ltr" @input="updateItemTotal(item)" /></td>
                  <td><input v-model.number="item.rate" type="number" step="0.0001" class="td-input sm" dir="ltr" @input="updateItemTotal(item)" /></td>
                  <td class="font-mono" dir="ltr">{{ parseFloat(item.total).toFixed(2) }}</td>
                  <td><button type="button" class="td-link danger" @click="removeInvoiceItem(index)">×</button></td>
                </tr>
                <tr v-if="!invoiceItems.length"><td colspan="6" class="td-empty">{{ t('ما في بنود.', 'No items.') }}</td></tr>
              </tbody>
            </table>
          </div>
          <div class="td-totals">
            <div><span>{{ t('المجموع', 'Subtotal') }}</span><span dir="ltr">{{ invoiceSubtotal.toFixed(2) }}</span></div>
            <div><span>{{ t('الضريبة', 'VAT') }} ({{ taxRate }}%)</span><span dir="ltr">{{ invoiceTaxAmount.toFixed(2) }}</span></div>
            <div class="grand"><span>{{ t('الإجمالي', 'Total') }}</span><span dir="ltr">{{ invoiceGrandTotal.toFixed(2) }}</span></div>
          </div>
          <div class="td-modal-actions">
            <button type="button" class="td-btn" @click="showInvoiceModal = false">{{ t('إلغاء', 'Cancel') }}</button>
            <button type="button" class="td-btn primary" :disabled="isCreatingInvoice || !invoiceItems.length" @click="createInvoice">{{ isCreatingInvoice ? '…' : t('إنشاء الفاتورة', 'Create invoice') }}</button>
          </div>
        </template>
      </div>
    </div>

    <!-- ══ PASSWORD ══ -->
    <div v-if="showPasswordModal" class="td-modal-wrap" @click.self="showPasswordModal = false">
      <div class="td-modal sm">
        <h3>{{ t('كلمة سر جديدة', 'New password') }}</h3>
        <p>{{ t('لحساب', 'For') }} {{ tenant?.name }}</p>
        <div class="td-secret">
          <input v-model="newPassword" :type="showPasswordText ? 'text' : 'password'" autocomplete="new-password" dir="ltr" class="td-input" :placeholder="t('6 أحرف عالأقل', 'At least 6 characters')" />
          <button type="button" @click="showPasswordText = !showPasswordText"><svg viewBox="0 0 24 24" class="td-ic" v-html="showPasswordText ? ICONS.eyeOff : ICONS.eye"></svg></button>
        </div>
        <button type="button" class="td-link text-xs mt-2" @click="generateRandomPassword">{{ t('ولّد كلمة سر قوية', 'Generate a strong one') }}</button>
        <div class="td-modal-actions">
          <button type="button" class="td-btn" @click="showPasswordModal = false">{{ t('إلغاء', 'Cancel') }}</button>
          <button type="button" class="td-btn primary" :disabled="isResettingPassword || newPassword.length < 6" @click="resetPassword">{{ isResettingPassword ? '…' : t('حفظ', 'Save') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import axios from 'axios'
import FeatureGroups from '../components/FeatureGroups.vue'
import { ALL_FEATURE_KEYS, META_FEATURE_KEYS, effectiveFeatures as effectiveOf, toOverrides, metaEnabledFor } from '../utils/featureCatalog'

const route = useRoute()
const router = useRouter()
const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')
const t = (ar, en) => (isAr.value ? ar : en)
const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('admin_token')}` } })
const api = (path) => `/api/admin/tenants/${route.params.id}${path}`

// Small line icons (24×24, stroke = currentColor)
const ICONS = {
  back: '<path d="M15 18l-6-6 6-6"/>',
  login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/>',
  receipt: '<path d="M4 2v20l3-2 3 2 3-2 3 2 3-2 1 .7V2l-1 .7-3-2-3 2-3-2-3 2-3-2z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M16 7l3 3M18 5l2 2"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  power: '<path d="M18.4 6.6a9 9 0 1 1-12.8 0"/><path d="M12 2v10"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  wallet: '<path d="M20 12V8H6a2 2 0 0 1 0-4h12v4"/><path d="M4 6v12a2 2 0 0 0 2 2h14v-4"/><path d="M18 12a2 2 0 0 0 0 4h4v-4z"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M17.9 17.9A10.1 10.1 0 0 1 12 20c-7 0-11-8-11-8a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M1 1l22 22"/>'
}

const WALLET_ACTIONS = [
  { key: 'ADD', ar: 'إضافة رصيد', en: 'Add' },
  { key: 'DEDUCT', ar: 'خصم', en: 'Deduct' },
  { key: 'SET', ar: 'تعيين الرصيد', en: 'Set to' }
]
const TX_LABELS = {
  TOPUP: ['شحن', 'Top-up'], ADMIN_ADJUSTMENT: ['تعديل من الأدمن', 'Admin adjustment'], CAMPAIGN_CHARGE: ['حملة', 'Campaign'],
  REFUND: ['استرجاع', 'Refund'], CHANNEL_FEE: ['اشتراك قناة', 'Channel fee'], ADDON: ['إضافة', 'Add-on'], REFERRAL_REWARD: ['مكافأة إحالة', 'Referral reward']
}

// ─── State ───────────────────────────────────────────────────────
const tenant = ref(null)
const loading = ref(true)
const error = ref('')
const dbPlans = ref([])
const platform = ref({}) // the platform settings (prices, wallet switch, Meta payer default)
const selectedPlan = ref('')
const isUpdatingPlan = ref(false)
const isUpdatingSettings = ref(false)
const menuOpen = ref(false)

const settingsForm = ref({ monthlyLimit: 20, metaEnabled: false, deductBalance: true, customFeatures: {}, currency: 'SAR' })
const saved = ref('') // the settings as last loaded / saved, to know what changed
// JSON with sorted keys: the same settings always give the same text, whatever order keys were set in
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x))
const snapshot = () => stable(settingsForm.value)

// ─── Formatting ──────────────────────────────────────────────────
const nf = computed(() => new Intl.NumberFormat(isAr.value ? 'ar-u-nu-latn' : 'en-US'))
const fmt = (n) => nf.value.format(Number(n) || 0)
const currency = computed(() => tenant.value?.currency || 'SAR')
const money = (n) => {
  const v = (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return isAr.value ? `${v} ${currency.value === 'SAR' ? 'ر.س' : '$'}` : `${currency.value} ${v}`
}
const dtf = (opts) => new Intl.DateTimeFormat(isAr.value ? 'ar-u-ca-gregory-nu-latn' : 'en-GB', opts)
const dateTime = (d) => dtf({ day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(d))
const dateOnly = (d) => dtf({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d))
const timeOnly = (d) => dtf({ hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(d))
const joinedAgo = computed(() => {
  const days = Math.floor((Date.now() - new Date(tenant.value.createdAt).getTime()) / 864e5)
  const rtf = new Intl.RelativeTimeFormat(isAr.value ? 'ar' : 'en', { numeric: 'auto' })
  if (days < 1) return rtf.format(0, 'day')
  if (days < 31) return rtf.format(-days, 'day')
  if (days < 365) return rtf.format(-Math.round(days / 30), 'month')
  return rtf.format(-Math.round(days / 365), 'year')
})
const initials = computed(() => (tenant.value?.name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase())
const planLabel = (code) => {
  const p = dbPlans.value.find(x => x.planCode === code)
  return (p && (isAr.value ? p.nameAr : p.nameEn)) || code
}
const txLabel = (type) => (TX_LABELS[type] ? t(...TX_LABELS[type]) : type)
const statusClass = (s) => ({ 'text-amber-600': s === 'PENDING' || s === 'UNPAID', 'text-emerald-600': s === 'PAID', 'text-red-600': s === 'CANCELLED' })

// ─── Usage & limits ──────────────────────────────────────────────
const monthKey = (d) => new Date(d).toISOString().slice(0, 7)
const sentThisMonth = computed(() => tenant.value?.usageRecords?.find(u => monthKey(u.month) === monthKey(new Date()))?.messagesSent || 0)
const savedLimit = computed(() => tenant.value?.monthlyLimit ?? 0)
const unlimited = computed(() => tenant.value?.plan === 'ENTERPRISE' || savedLimit.value <= 0)
const usagePct = computed(() => (unlimited.value ? 0 : Math.min(100, Math.round((sentThisMonth.value / savedLimit.value) * 100))))
const planLimit = computed(() => dbPlans.value.find(p => p.planCode === tenant.value?.plan)?.limit ?? 0)
const usageMonths = computed(() => {
  const rows = [...(tenant.value?.usageRecords || [])].sort((a, b) => new Date(a.month) - new Date(b.month))
  const max = Math.max(1, ...rows.map(r => (r.messagesSent || 0) + (r.messagesFailed || 0)))
  return rows.map(r => ({
    key: r.id,
    label: dtf({ month: 'short', timeZone: 'UTC' }).format(new Date(r.month)),
    sent: r.messagesSent || 0,
    failed: r.messagesFailed || 0,
    sentPct: ((r.messagesSent || 0) / max) * 100,
    failedPct: ((r.messagesFailed || 0) / max) * 100
  }))
})
const qrConnected = computed(() => String(tenant.value?.sessionStatus || '').toLowerCase() === 'connected')
const limitOf = (kind) => {
  const l = addons.value?.limits?.[kind]
  return l && l.limit !== null ? l.limit : null
}

// ─── Access (features) ───────────────────────────────────────────
const planFeatures = computed(() => {
  const plan = dbPlans.value.find(p => p.planCode === tenant.value?.plan)
  return Array.isArray(plan?.featureFlags) ? plan.featureFlags : []
})
// What the tenant really has: the plan, then this account's overrides (the rule the API applies)
const effectiveFeatures = computed({
  get: () => effectiveOf(planFeatures.value, settingsForm.value.customFeatures),
  set(next) {
    settingsForm.value.customFeatures = toOverrides(next, planFeatures.value, settingsForm.value.customFeatures)
    settingsForm.value.metaEnabled = metaEnabledFor(next)
  }
})
const openCount = computed(() => effectiveFeatures.value.filter(k => ALL_FEATURE_KEYS.includes(k)).length)
const metaOpen = computed(() => META_FEATURE_KEYS.some(k => effectiveFeatures.value.includes(k)))
const openEverything = () => { effectiveFeatures.value = [...new Set([...effectiveFeatures.value, ...ALL_FEATURE_KEYS])] }
const resetFeatures = () => { effectiveFeatures.value = [...planFeatures.value] }

// Overrides kept in customFeatures next to the feature keys
const setCustom = (key, value) => {
  const features = { ...(settingsForm.value.customFeatures || {}) }
  if (value === undefined) delete features[key]
  else features[key] = value
  settingsForm.value.customFeatures = features
}
const metaFeesPaidBy = computed({
  get: () => settingsForm.value.customFeatures?.billing?.metaFeesPaidBy || '',
  set: (value) => {
    const billing = { ...(settingsForm.value.customFeatures?.billing || {}) }
    if (value) billing.metaFeesPaidBy = value
    else delete billing.metaFeesPaidBy
    setCustom('billing', Object.keys(billing).length ? billing : undefined)
  }
})
// The account's own number limits (customFeatures.limits), in place of the plan's: addon.service reads them
const ownLimit = (planKey) => computed({
  get: () => settingsForm.value.customFeatures?.limits?.[planKey] ?? '',
  set: (value) => {
    const n = value === '' || value === null ? null : Math.max(0, Math.floor(Number(value)))
    const limits = { ...(settingsForm.value.customFeatures?.limits || {}) }
    if (n === null || Number.isNaN(n)) delete limits[planKey]
    else limits[planKey] = n
    setCustom('limits', Object.keys(limits).length ? limits : undefined)
  }
})
const metaNumberLimit = ownLimit('maxNumbers')
const qrNumberLimit = ownLimit('maxQrNumbers')
const numberLimitRows = computed(() => [
  { key: 'meta', kind: 'NUMBERS', planKey: 'maxNumbers', label: t('أرقام واتساب الرسمية (ميتا)', 'Official WhatsApp numbers (Meta)'), model: metaNumberLimit },
  { key: 'qr', kind: 'QR_NUMBERS', planKey: 'maxQrNumbers', label: t('أرقام الباركود (QR)', 'QR numbers'), model: qrNumberLimit }
])
const planLimitText = (planKey) => {
  const plan = dbPlans.value.find(p => p.planCode === tenant.value?.plan)
  if (!plan) return '—'
  const n = plan[planKey]
  return n === null || n === undefined ? t('بلا حد', 'no limit') : String(n)
}
// The account's own QR anti-ban values (customFeatures.qrSafety, read by qr.pacer.js); empty = the default
const qrSafety = ref(null)
const loadQrSafety = async () => {
  try { qrSafety.value = (await axios.get(api('/qr-safety'), auth())).data.data } catch { /* the card shows the inputs only */ }
}
const setQrSafety = (change) => {
  const own = { ...(settingsForm.value.customFeatures?.qrSafety || {}) }
  change(own)
  setCustom('qrSafety', Object.keys(own).length ? own : undefined)
}
const ownQr = (key) => computed({
  get: () => settingsForm.value.customFeatures?.qrSafety?.[key] ?? '',
  set: (value) => {
    const n = value === '' || value === null ? null : Math.max(0, Math.floor(Number(value)))
    setQrSafety(own => { if (n === null || Number.isNaN(n)) delete own[key]; else own[key] = n })
  }
})
const qrDailyLimit = ownQr('dailyLimit')
const qrGapMin = ownQr('gapMin')
const qrGapMax = ownQr('gapMax')
const qrWarmup = computed({
  get: () => settingsForm.value.customFeatures?.qrSafety?.warmup !== false,
  set: (on) => setQrSafety(own => { if (on) delete own.warmup; else own.warmup = false })
})
const qrStatusText = (n) => n.error === 'BANNED' ? t('محظور', 'Banned')
  : n.status === 'CONNECTED' ? t('متصل', 'Connected')
  : n.status === 'CONNECTING' ? t('عم يرتبط', 'Linking')
  : t('مفصول', 'Disconnected')
const aiQuotaTokens = computed({
  get: () => settingsForm.value.customFeatures?.aiQuota?.monthlyTokens ?? '',
  set: (value) => {
    const n = value === '' || value === null ? null : Math.max(0, Math.floor(Number(value)))
    setCustom('aiQuota', n === null || Number.isNaN(n) ? undefined : { monthlyTokens: n })
  }
})

// ─── Billing ─────────────────────────────────────────────────────
const balance = computed(() => Number(tenant.value?.walletBalance) || 0)
const platformCharges = computed(() => platform.value.enableWalletDeduction !== false)
const chargesOn = computed(() => platformCharges.value && tenant.value?.deductBalance !== false)
// One marketing message, the way campaign.billing prices it
const marketingPrice = (payer) => {
  const num = (v, d) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? d : Number(v))
  const base = num(platform.value.marketingBaseCost, 0.0501)
  const markup = num(platform.value.marketingMarkupPercent, 20)
  const rate = num(platform.value.exchangeRateUsdToSar, 3.75) || 3.75
  const usd = payer === 'PLATFORM' ? base * (1 + markup / 100) : base * (markup / 100)
  const cur = settingsForm.value.currency
  return cur === 'USD' ? `$${usd.toFixed(4)}` : `${(usd * rate).toFixed(4)} SAR`
}
const platformPayer = computed(() => (platform.value.metaFeesPaidBy === 'PLATFORM' ? 'PLATFORM' : 'CUSTOMER'))
const payerOptions = computed(() => [
  {
    value: '',
    title: t('حسب إعداد المنصة', 'Platform default'),
    text: platformPayer.value === 'PLATFORM' ? t('هلق: نحنا منحاسب Meta', 'Now: we pay Meta') : t('هلق: العميل بيدفع لـ Meta', 'Now: the customer pays Meta'),
    price: marketingPrice(platformPayer.value)
  },
  {
    value: 'CUSTOMER',
    title: t('العميل بيدفع لـ Meta', 'The customer pays Meta'),
    text: t('ببطاقته المضافة بحسابه على Meta. المحفظة بتاخد عمولتنا بس.', 'With the card on their own Meta account. The wallet takes only our markup.'),
    price: marketingPrice('CUSTOMER')
  },
  {
    value: 'PLATFORM',
    title: t('نحنا مندفع لـ Meta', 'We pay Meta'),
    text: t('على خط الائتمان تبعنا. المحفظة بتاخد تكلفة Meta + عمولتنا.', 'On our credit line. The wallet takes Meta\'s cost + our markup.'),
    price: marketingPrice('PLATFORM')
  }
])

// ─── Unsaved changes ─────────────────────────────────────────────
const dirty = computed(() => !!saved.value && snapshot() !== saved.value)
const changed = computed(() => {
  if (!dirty.value) return {}
  const before = JSON.parse(saved.value)
  const now = settingsForm.value
  const pick = (cf = {}, keys) => stable(Object.fromEntries(Object.entries(cf || {}).filter(([k]) => keys(k))))
  const isFeature = (k) => ALL_FEATURE_KEYS.includes(k)
  return {
    limit: before.monthlyLimit !== now.monthlyLimit,
    features: pick(before.customFeatures, isFeature) !== pick(now.customFeatures, isFeature),
    ai: pick(before.customFeatures, k => k === 'aiQuota') !== pick(now.customFeatures, k => k === 'aiQuota'),
    numbers: pick(before.customFeatures, k => k === 'limits') !== pick(now.customFeatures, k => k === 'limits'),
    qr: pick(before.customFeatures, k => k === 'qrSafety') !== pick(now.customFeatures, k => k === 'qrSafety'),
    billing: before.deductBalance !== now.deductBalance || before.currency !== now.currency
      || pick(before.customFeatures, k => k === 'billing') !== pick(now.customFeatures, k => k === 'billing')
  }
})
const changedLabels = computed(() => [
  changed.value.limit && t('حد الرسائل', 'Message limit'),
  changed.value.features && t('الميزات', 'Features'),
  changed.value.ai && t('حصة الذكاء الاصطناعي', 'AI quota'),
  changed.value.numbers && t('حد الأرقام', 'Number limits'),
  changed.value.qr && t('حماية أرقام الباركود', 'QR protection'),
  changed.value.billing && t('قواعد الفوترة', 'Billing rules')
].filter(Boolean))
const discardChanges = () => { settingsForm.value = JSON.parse(saved.value) }
const beforeUnload = (e) => { if (dirty.value) { e.preventDefault(); e.returnValue = '' } }

// ─── Tabs ────────────────────────────────────────────────────────
const TAB_KEYS = ['overview', 'access', 'billing', 'channels', 'support']
const tab = ref(TAB_KEYS.includes(String(route.hash).slice(1)) ? String(route.hash).slice(1) : 'overview')
const tabs = computed(() => [
  { key: 'overview', icon: 'grid', label: t('نظرة عامة', 'Overview') },
  { key: 'access', icon: 'sliders', label: t('الباقة والصلاحيات', 'Plan & access'), dirty: changed.value.limit || changed.value.features || changed.value.ai || changed.value.numbers || changed.value.qr },
  { key: 'billing', icon: 'wallet', label: t('المحفظة والفوترة', 'Wallet & billing'), dirty: changed.value.billing },
  { key: 'channels', icon: 'phone', label: t('الأرقام والـ API', 'Numbers & API') },
  { key: 'support', icon: 'shield', label: t('الدعم والأمان', 'Support & security') }
])
const setTab = (key) => {
  tab.value = key
  router.replace({ hash: `#${key}` })
}
const goTo = (key, anchor) => {
  setTab(key)
  if (anchor) setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
}

// ─── Smart notes: what blocks this customer now ──────────────────
const sessions = ref([])
const sessionOpen = (s) => !s.endedAt && new Date(s.expiresAt) > new Date()
const openSession = computed(() => sessions.value.some(sessionOpen))
const unpaid = computed(() => (tenant.value?.invoices || []).filter(i => i.status === 'PENDING' || i.status === 'UNPAID'))
const insights = computed(() => {
  const tn = tenant.value
  if (!tn) return []
  const out = []
  if (!tn.isActive) out.push({ key: 'off', level: 'danger', title: t('الحساب موقوف', 'The account is disabled'), text: t('ما بيقدر يدخل ولا يبعت أي رسالة.', 'They cannot log in or send anything.'), action: { label: t('فعّله', 'Enable'), run: toggleStatus } })
  if (!unlimited.value && sentThisMonth.value >= savedLimit.value) {
    out.push({ key: 'limit', level: 'danger', title: t(`وصل لحد الرسائل (${fmt(sentThisMonth.value)}/${fmt(savedLimit.value)})`, `Message limit reached (${fmt(sentThisMonth.value)}/${fmt(savedLimit.value)})`), text: t('ردوده بالمحادثات والـ API واقفة لأول الشهر الجاي.', 'Their chat replies and API sends are stopped until next month.'), action: { label: t('ارفع الحد', 'Raise the limit'), run: () => goTo('access', 'limit') } })
  } else if (!unlimited.value && usagePct.value >= 80) {
    out.push({ key: 'near', level: 'warn', title: t(`قرّب يخلص حد الرسائل (${usagePct.value}%)`, `Close to the message limit (${usagePct.value}%)`), text: t(`باقي ${fmt(savedLimit.value - sentThisMonth.value)} رسالة لهالشهر.`, `${fmt(savedLimit.value - sentThisMonth.value)} messages left this month.`), action: { label: t('ارفع الحد', 'Raise the limit'), run: () => goTo('access', 'limit') } })
  }
  if (chargesOn.value && balance.value <= 0) out.push({ key: 'wallet', level: 'warn', title: t('محفظته فاضية والخصم مفعّل', 'Empty wallet with charges on'), text: t('أي حملة أو اشتراك قناة رح يتوقف لحد ما يشحن.', 'Campaigns and channel fees will stop until they top up.'), action: { label: t('أضف رصيد', 'Add funds'), run: () => goTo('billing') } })
  if (!metaOpen.value) out.push({ key: 'meta', level: 'info', title: t('قسم Meta مسكّر عنده', 'The Meta area is closed for them'), text: t('ما بيشوف ربط Meta ولا القوالب ولا الحملات الرسمية.', 'They do not see the Meta connection, templates or official campaigns.'), action: { label: t('افتح كل الميزات', 'Open every feature'), run: () => { openEverything(); goTo('access', 'features') } } })
  else if (!effectiveFeatures.value.includes('LIVE_CHAT')) out.push({ key: 'chat', level: 'info', title: t('المحادثات والتذاكر مسكّرة عنده', 'Live Chat and tickets are closed for them'), text: t('ما بيقدر يرد على عملائه من وكيل.', 'They cannot answer their customers from Wakeel.'), action: { label: t('افتحها', 'Open it'), run: () => { effectiveFeatures.value = [...effectiveFeatures.value, 'LIVE_CHAT']; goTo('access', 'features') } } })
  if (!tn.channels?.length && !qrConnected.value) out.push({ key: 'number', level: 'info', title: t('ما ربط أي رقم واتساب لسا', 'No WhatsApp number yet'), text: t('ممكن يحتاج مساعدة بالربط. فيك تدخل كهذا العميل وتساعده.', 'They may need help connecting. You can log in as them to help.'), action: tn.isActive ? { label: t('ادخل كهذا العميل', 'Log in as customer'), run: impersonate } : null })
  if (unpaid.value.length) out.push({ key: 'invoices', level: 'info', title: t(`${unpaid.value.length} فاتورة بانتظار الدفع`, `${unpaid.value.length} unpaid invoice(s)`), text: unpaid.value.map(i => i.amount).join(' + '), action: { label: t('الفواتير', 'Invoices'), run: () => goTo('billing') } })
  return out
})

// ─── Loading ─────────────────────────────────────────────────────
const applyTenant = (data) => {
  tenant.value = data
  selectedPlan.value = data.plan
  settingsForm.value = {
    monthlyLimit: data.monthlyLimit ?? 20,
    metaEnabled: !!data.metaEnabled,
    deductBalance: data.deductBalance !== false,
    customFeatures: data.customFeatures || {},
    currency: data.currency || 'SAR'
  }
  saved.value = snapshot()
}
const fetchTenant = async () => {
  loading.value = true
  error.value = ''
  try {
    const [res, plans] = await Promise.all([axios.get(api(''), auth()), axios.get('/api/plans', auth())])
    dbPlans.value = plans.data.data
    applyTenant(res.data.data)
  } catch (err) {
    error.value = err.response?.data?.error || t('تعذّر تحميل الحساب.', 'Could not load the account.')
  } finally {
    loading.value = false
  }
}
const loadPlatform = async () => {
  try { platform.value = (await axios.get('/api/admin/settings', auth())).data?.data?.data || {} } catch { /* defaults */ }
}
const addons = ref(null)
const loadAddons = async () => {
  try { addons.value = (await axios.get(api('/addons'), auth())).data.data } catch { /* the card stays empty */ }
}
const loadSessions = async () => {
  try { sessions.value = (await axios.get(api('/impersonations'), auth())).data.data } catch { /* nothing */ }
}

// ─── Feedback ────────────────────────────────────────────────────
const toast = ref(null)
let toastTimer = null
const notify = (text, kind = 'ok') => {
  toast.value = { text, kind }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = null }, 3200)
}
const errText = (err, fallback) => err.response?.data?.error?.message || err.response?.data?.error || err.response?.data?.message || fallback
const ask = ref({ open: false })
const confirmAsk = ({ title, text, ok, danger = false }) => new Promise(resolve => { ask.value = { open: true, title, text, ok, danger, resolve } })
const answer = (yes) => { ask.value.resolve?.(yes); ask.value = { open: false } }

// ─── Actions ─────────────────────────────────────────────────────
const updateSettings = async () => {
  isUpdatingSettings.value = true
  try {
    const res = await axios.put(api('/settings'), settingsForm.value, auth())
    applyTenant({ ...tenant.value, ...res.data.data })
    loadAddons() // the account's number limits may have changed
    loadQrSafety() // and its QR numbers' limits
    notify(t('انحفظت التغييرات', 'Changes saved'))
  } catch (err) {
    notify(errText(err, t('ما انحفظت التغييرات', 'Could not save')), 'err')
  } finally {
    isUpdatingSettings.value = false
  }
}

const updatePlan = async () => {
  const ok = await confirmAsk({
    title: t(`تحويله لباقة ${planLabel(selectedPlan.value)}؟`, `Move to ${planLabel(selectedPlan.value)}?`),
    text: t('حد الرسائل الشهري بيصير حد الباقة الجديدة، وميزاتها الأساسية بتتطبق. الميزات اللي فتحتيها له بإيدك بتضل.', 'The monthly limit becomes the new plan\'s limit and its base features apply. Features you opened by hand stay.'),
    ok: t('حوّله', 'Move')
  })
  if (!ok) return
  isUpdatingPlan.value = true
  try {
    await axios.put(api('/plan'), { plan: selectedPlan.value }, auth())
    await fetchTenant()
    notify(t('تغيّرت الباقة', 'Plan changed'))
  } catch (err) {
    notify(errText(err, t('ما تغيّرت الباقة', 'Could not change the plan')), 'err')
  } finally {
    isUpdatingPlan.value = false
  }
}

const toggleStatus = async () => {
  const off = tenant.value.isActive
  const ok = await confirmAsk({
    title: off ? t('إيقاف هالحساب؟', 'Disable this account?') : t('تفعيل هالحساب؟', 'Enable this account?'),
    text: off ? t('ما رح يقدر يدخل ولا يبعت رسائل لحد ما ترجّعيه.', 'They will not be able to log in or send until you enable it.') : t('بيرجعله الدخول والإرسال.', 'Login and sending come back.'),
    ok: off ? t('أوقفه', 'Disable') : t('فعّله', 'Enable'),
    danger: off
  })
  if (!ok) return
  try {
    await axios.put(api('/toggle'), {}, auth())
    tenant.value.isActive = !off
    notify(off ? t('انوقف الحساب', 'Account disabled') : t('تفعّل الحساب', 'Account enabled'))
  } catch (err) {
    notify(errText(err, t('ما تغيّرت الحالة', 'Could not change it')), 'err')
  }
}

// Wallet
const walletForm = ref({ amount: '', action: 'ADD', note: '' })
const isUpdatingWallet = ref(false)
const walletTx = ref([])
const walletSummary = ref(null)
const walletPage = ref(1)
const walletPages = ref(1)
const balanceAfter = computed(() => {
  const a = Number(walletForm.value.amount) || 0
  return walletForm.value.action === 'ADD' ? balance.value + a : walletForm.value.action === 'DEDUCT' ? balance.value - a : a
})
const loadWalletTx = async (reset = true) => {
  const next = reset ? 1 : walletPage.value + 1
  try {
    const data = (await axios.get(api('/wallet/transactions'), { ...auth(), params: { page: next, limit: 20 } })).data.data
    walletSummary.value = data.summary
    walletTx.value = reset ? data.transactions : [...walletTx.value, ...data.transactions]
    walletPage.value = data.pagination.page
    walletPages.value = data.pagination.pages
  } catch { /* the table stays as it is */ }
}
const updateWallet = async () => {
  const amount = Number(walletForm.value.amount)
  if (!(amount > 0)) return
  const label = { ADD: t('إضافة', 'Add'), DEDUCT: t('خصم', 'Deduct'), SET: t('تعيين الرصيد إلى', 'Set the balance to') }[walletForm.value.action]
  const ok = await confirmAsk({
    title: `${label} ${money(amount)}${isAr.value ? '؟' : '?'}`,
    text: t(`الرصيد بيصير ${money(balanceAfter.value)}.`, `The balance becomes ${money(balanceAfter.value)}.`),
    ok: t('نفّذ', 'Apply'),
    danger: walletForm.value.action !== 'ADD'
  })
  if (!ok) return
  isUpdatingWallet.value = true
  try {
    await axios.put(api('/wallet'), { ...walletForm.value }, auth())
    const fresh = (await axios.get(api(''), auth())).data.data
    tenant.value.walletBalance = fresh.walletBalance
    await loadWalletTx(true)
    walletForm.value = { amount: '', action: 'ADD', note: '' }
    notify(t('تحدّثت المحفظة', 'Wallet updated'))
  } catch (err) {
    notify(errText(err, t('ما تحدّثت المحفظة', 'Could not update the wallet')), 'err')
  } finally {
    isUpdatingWallet.value = false
  }
}

const updateInvoiceStatus = async (id, status) => {
  try {
    await axios.put(`/api/admin/invoices/${id}/status`, { status }, auth())
    notify(t('تحدّثت الفاتورة', 'Invoice updated'))
  } catch {
    notify(t('ما تحدّثت الفاتورة', 'Could not update the invoice'), 'err')
    fetchTenant()
  }
}
const getInvoiceUrl = (id) => {
  const host = window.location.hostname
  const port = host === 'localhost' || host === '127.0.0.1' ? ':5173' : ''
  return `${window.location.protocol}//${host}${port}/invoice/${id}`
}

// Receipt
const showInvoiceModal = ref(false)
const billingCycle = ref('Monthly')
const isCreatingInvoice = ref(false)
const loadingUnbilled = ref(false)
const invoiceItems = ref([])
const taxRate = ref(15)
const invoiceSubtotal = computed(() => invoiceItems.value.reduce((sum, item) => sum + parseFloat(item.total || 0), 0))
const invoiceTaxAmount = computed(() => invoiceSubtotal.value * (taxRate.value / 100))
const invoiceGrandTotal = computed(() => invoiceSubtotal.value + invoiceTaxAmount.value)
const updateItemTotal = (item) => { item.total = (parseFloat(item.qty || 0) * parseFloat(item.rate || 0)).toFixed(2) }
const addInvoiceItem = () => invoiceItems.value.push({ id: 'man-' + Date.now(), name: '', description: '', qty: 1, rate: 0, total: '0.00' })
const removeInvoiceItem = (index) => invoiceItems.value.splice(index, 1)
const openInvoiceModal = async () => {
  showInvoiceModal.value = true
  loadingUnbilled.value = true
  invoiceItems.value = []
  try {
    if (platform.value.taxRate !== undefined) taxRate.value = parseFloat(platform.value.taxRate)
    const usage = await axios.get(api('/unbilled-usage'), auth())
    if (usage.data.success && usage.data.data.length) invoiceItems.value = usage.data.data
    else addInvoiceItem()
  } catch {
    addInvoiceItem()
  } finally {
    loadingUnbilled.value = false
  }
}
const createInvoice = async () => {
  if (!invoiceItems.value.length) return
  isCreatingInvoice.value = true
  try {
    const names = invoiceItems.value.map(i => i.name).join(', ')
    const res = await axios.post(api('/invoices'), {
      amount: invoiceGrandTotal.value.toFixed(2),
      description: billingCycle.value === 'One-time' ? names : `${names} (${billingCycle.value})`,
      billingCycle: billingCycle.value,
      status: 'UNPAID',
      items: invoiceItems.value,
      taxRate: taxRate.value,
      taxAmount: invoiceTaxAmount.value.toFixed(2)
    }, auth())
    window.open(getInvoiceUrl(res.data.data.id), '_blank')
    showInvoiceModal.value = false
    const fresh = (await axios.get(api(''), auth())).data.data
    tenant.value.invoices = fresh.invoices
    notify(t('انعملت الفاتورة', 'Invoice created'))
  } catch (err) {
    notify(errText(err, t('ما انعملت الفاتورة', 'Could not create the invoice')), 'err')
  } finally {
    isCreatingInvoice.value = false
  }
}

// Meta numbers added by hand
const showMetaForm = ref(false)
const isSavingMeta = ref(false)
const showSecrets = ref(false)
const metaForm = ref({ displayPhoneNumber: '', phoneNumber: '', metaPhoneNumberId: '', metaWabaId: '', metaAccessToken: '', metaAppSecret: '' })
const openMetaForm = (channel = null) => {
  metaForm.value = channel ? { ...channel } : { displayPhoneNumber: '', phoneNumber: '', metaPhoneNumberId: '', metaWabaId: '', metaAccessToken: '', metaAppSecret: '' }
  showSecrets.value = false
  showMetaForm.value = true
}
const saveMetaConfig = async () => {
  isSavingMeta.value = true
  try {
    await axios.post(api('/meta-channel'), metaForm.value, auth())
    showMetaForm.value = false
    const fresh = (await axios.get(api(''), auth())).data.data
    tenant.value.channels = fresh.channels
    notify(t('انحفظ الرقم', 'Number saved'))
  } catch (err) {
    notify(errText(err, t('ما انحفظ الرقم', 'Could not save the number')), 'err')
  } finally {
    isSavingMeta.value = false
  }
}
const testMetaConnection = async (channel) => {
  try {
    const res = await axios.post(api(`/meta-channels/${channel.id}/test`), {}, auth())
    notify(res.data.message || t('الربط شغّال', 'Connection works'))
  } catch (err) {
    notify(errText(err, t('الربط ما اشتغل', 'Connection failed')), 'err')
  }
}

// Password
const showPasswordModal = ref(false)
const newPassword = ref('')
const showPasswordText = ref(false)
const isResettingPassword = ref(false)
const openPasswordModal = () => { newPassword.value = ''; showPasswordText.value = false; showPasswordModal.value = true }
const generateRandomPassword = () => {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$'
  const bytes = crypto.getRandomValues(new Uint32Array(14))
  newPassword.value = Array.from(bytes, b => chars[b % chars.length]).join('')
  showPasswordText.value = true
}
const resetPassword = async () => {
  if (newPassword.value.length < 6) return
  isResettingPassword.value = true
  try {
    await axios.put(api('/password'), { newPassword: newPassword.value }, auth())
    showPasswordModal.value = false
    notify(t('تغيّرت كلمة السر', 'Password changed'))
  } catch (err) {
    notify(errText(err, t('ما تغيّرت كلمة السر', 'Could not change the password')), 'err')
  } finally {
    isResettingPassword.value = false
  }
}

const copyId = async () => {
  try { await navigator.clipboard.writeText(tenant.value.id); notify(t('انتسخ رقم الحساب', 'Account ID copied')) } catch { /* nothing */ }
}

// "Log in as customer": a 30-minute support session in a new tab
const impersonating = ref(false)
const impersonate = async () => {
  const tab = window.open('', '_blank') // opened first: browsers block tabs opened after an await
  impersonating.value = true
  try {
    const res = await axios.post(api('/impersonate'), {}, auth())
    // The token goes in the #fragment, which browsers never send to the server
    const url = `${window.location.origin}/impersonate#token=${encodeURIComponent(res.data.data.token)}`
    if (tab) tab.location.href = url
    else window.location.href = url
    loadSessions()
  } catch (err) {
    tab?.close()
    notify(errText(err, t('ما انفتحت لوحة العميل', 'Could not open the customer dashboard')), 'err')
  } finally {
    impersonating.value = false
  }
}

const cancelAddon = async (a) => {
  const ok = await confirmAsk({ title: t('إلغاء هالإضافة؟', 'Cancel this add-on?'), text: t('الحساب بيخسر المقاعد الإضافية فوراً.', 'The account loses the extra seats now.'), ok: t('ألغيها', 'Cancel it'), danger: true })
  if (!ok) return
  try {
    await axios.post(`/api/admin/addons/${a.id}/cancel`, {}, auth())
    loadAddons()
  } catch (err) {
    notify(errText(err, t('ما انلغت', 'Could not cancel it')), 'err')
  }
}

const closeMenu = () => { menuOpen.value = false }
watch(() => route.params.id, (id, before) => { if (id && id !== before) init() })
function init() {
  fetchTenant()
  loadPlatform()
  loadWalletTx(true)
  loadSessions()
  loadAddons()
  loadQrSafety()
}
onMounted(() => {
  init()
  document.addEventListener('click', closeMenu)
  window.addEventListener('beforeunload', beforeUnload)
})
onUnmounted(() => {
  document.removeEventListener('click', closeMenu)
  window.removeEventListener('beforeunload', beforeUnload)
  clearTimeout(toastTimer)
})
</script>

<style scoped>
.td { font-family: Inter, system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif; }
.td-ic { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
.td-ic.lg { width: 20px; height: 20px; }
[dir="rtl"] .flip-rtl { transform: scaleX(-1); } /* the back arrow points the reading way */
.td-back { display: inline-flex; align-items: center; gap: 6px; color: #64748b; font-weight: 600; font-size: .85rem; text-decoration: none; margin-bottom: 14px; }
.td-back:hover { color: #FF6600; }

/* Header */
.td-hero { background: #fff; border: 1px solid #e2e8f0; border-radius: 20px; padding: 20px; box-shadow: 0 1px 2px rgba(15, 23, 42, .04); }
.td-hero-top { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.td-avatar { width: 56px; height: 56px; border-radius: 16px; display: grid; place-items: center; font-weight: 900; font-size: 1.2rem; color: #fff; background: linear-gradient(135deg, #FF6600, #ea580c); flex-shrink: 0; }
.td-avatar.off { background: linear-gradient(135deg, #94a3b8, #64748b); }
.td-name { font-size: 1.6rem; font-weight: 900; color: #0f172a; margin: 0; letter-spacing: -.01em; }
.td-sub { margin-top: 4px; font-size: .85rem; color: #64748b; }
.td-pill { display: inline-flex; align-items: center; gap: 6px; font-size: .72rem; font-weight: 800; padding: 4px 10px; border-radius: 999px; background: #f1f5f9; color: #475569; }
.td-pill.green { background: #dcfce7; color: #15803d; }
.td-pill.red { background: #fee2e2; color: #b91c1c; }
.td-pill.blue { background: #e0e7ff; color: #4338ca; }
.td-pill.amber { background: #fef3c7; color: #b45309; }
.td-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; display: inline-block; }
.td-dot.pulse { animation: td-pulse 1.4s ease-in-out infinite; }
@keyframes td-pulse { 50% { opacity: .3; } }
.td-hero-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-inline-start: auto; }

.td-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-top: 18px; }
.td-kpi { text-align: start; display: flex; flex-direction: column; gap: 3px; padding: 12px 14px; border-radius: 14px; border: 1px solid #eef2f7; background: #f8fafc; cursor: pointer; transition: border-color .15s, background .15s; font: inherit; color: inherit; }
.td-kpi:hover { border-color: #fdba74; background: #fffaf5; }
.td-kpi-label { font-size: .72rem; font-weight: 700; color: #64748b; }
.td-kpi-value { font-size: 1.25rem; font-weight: 900; color: #0f172a; }
.td-kpi-value small { font-size: .8rem; font-weight: 700; color: #94a3b8; }
.td-kpi-hint { font-size: .7rem; color: #94a3b8; }
.td-bar { height: 6px; border-radius: 999px; background: #e2e8f0; overflow: hidden; margin-top: 4px; }
.td-bar i { display: block; height: 100%; background: #10b981; border-radius: inherit; }
.td-bar i.amber { background: #f59e0b; }
.td-bar i.red { background: #ef4444; }

/* Smart notes */
.td-insights { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; }
.td-insight { display: flex; align-items: center; gap: 12px; padding: 11px 14px; border-radius: 14px; border: 1px solid; background: #fff; }
.td-insight b { display: block; font-size: .88rem; color: #0f172a; }
.td-insight span { display: block; font-size: .78rem; color: #475569; }
.td-insight.danger { border-color: #fecaca; background: #fef2f2; color: #dc2626; }
.td-insight.warn { border-color: #fde68a; background: #fffbeb; color: #d97706; }
.td-insight.info { border-color: #dbeafe; background: #f8fbff; color: #2563eb; }

/* Tabs */
.td-tabs { display: flex; gap: 4px; margin: 18px 0 14px; padding: 4px; background: #eef2f7; border-radius: 14px; overflow-x: auto; scrollbar-width: none; }
.td-tabs::-webkit-scrollbar { display: none; }
.td-tabs button { position: relative; display: inline-flex; align-items: center; gap: 7px; padding: 9px 14px; border-radius: 10px; border: none; background: transparent; color: #475569; font: inherit; font-weight: 700; font-size: .85rem; cursor: pointer; white-space: nowrap; }
.td-tabs button.on { background: #fff; color: #0f172a; box-shadow: 0 1px 3px rgba(15, 23, 42, .1); }
.td-tab-dot { width: 7px; height: 7px; border-radius: 50%; background: #FF6600; }

/* Cards */
.td-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
.td-grid > .td-card:last-child:nth-child(odd) { grid-column: 1 / -1; }
.td-stack { display: flex; flex-direction: column; gap: 14px; }
.td-stack > .td-grid { margin: 0; }
.td-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 18px; padding: 18px 20px; box-shadow: 0 1px 2px rgba(15, 23, 42, .03); }
.td-card.danger { border-color: #fecaca; }
.td-h2 { font-size: 1rem; font-weight: 800; color: #0f172a; margin: 0 0 10px; }
.td-help { font-size: .8rem; color: #64748b; line-height: 1.7; margin: 0 0 12px; max-width: 72ch; }
.td-note { font-size: .76rem; color: #64748b; margin: 8px 0 0; display: block; line-height: 1.6; }
.td-empty { font-size: .85rem; color: #94a3b8; padding: 10px 0; margin: 0; }
.td-dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; margin: 0; }
.td-dl dt { font-size: .7rem; font-weight: 800; color: #94a3b8; text-transform: uppercase; letter-spacing: .04em; }
.td-dl dd { margin: 2px 0 0; font-weight: 600; color: #1e293b; overflow-wrap: anywhere; }
.td-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 0; border-top: 1px solid #f1f5f9; font-size: .85rem; }
.td-stat { padding: 12px; border-radius: 12px; background: #f8fafc; border: 1px solid #eef2f7; display: flex; flex-direction: column; }
.td-stat-label { font-size: .72rem; font-weight: 700; color: #64748b; }
.td-stat-value { font-size: 1.3rem; font-weight: 900; color: #0f172a; }
.td-stat-value small { font-size: .8rem; color: #94a3b8; }
.td-stat-hint { font-size: .7rem; color: #94a3b8; }
.td-tag { display: inline-block; font-size: .7rem; font-weight: 800; padding: 3px 9px; border-radius: 999px; background: #f1f5f9; color: #64748b; }
.td-tag.green { background: #dcfce7; color: #15803d; }
.td-tag.amber { background: #fef3c7; color: #b45309; }

/* Usage chart */
.td-legend { font-size: .72rem; color: #64748b; display: inline-flex; align-items: center; gap: 6px; }
.td-legend i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
.td-legend i.sent, .td-col-bars i.sent { background: #10b981; }
.td-legend i.failed, .td-col-bars i.failed { background: #f87171; }
.td-chart { display: flex; align-items: flex-end; gap: 10px; height: 170px; padding-top: 6px; }
.td-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; height: 100%; }
.td-col-num { font-size: .7rem; font-weight: 700; color: #475569; }
.td-col-bars { flex: 1; width: 100%; max-width: 46px; display: flex; align-items: flex-end; gap: 3px; background: #f8fafc; border-radius: 8px; padding: 0 4px; }
.td-col-bars i { flex: 1; min-height: 2px; border-radius: 5px 5px 2px 2px; }
.td-col-label { font-size: .7rem; color: #94a3b8; }

/* Plans */
.td-plans { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; }
.td-plan { position: relative; text-align: start; display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border: 1.5px solid #e2e8f0; border-radius: 14px; background: #fff; cursor: pointer; font: inherit; color: inherit; }
.td-plan.on { border-color: #FF6600; background: #fff7ed; }
.td-plan-name { font-weight: 800; color: #0f172a; }
.td-plan-meta { font-size: .74rem; color: #64748b; }
.td-plan-badge { position: absolute; top: 10px; inset-inline-end: 10px; font-size: .62rem; font-weight: 800; color: #4338ca; background: #e0e7ff; border-radius: 999px; padding: 2px 7px; }

/* Inputs */
.td-input { width: 100%; padding: 9px 12px; border: 1px solid #cbd5e1; border-radius: 12px; font: inherit; font-size: .88rem; background: #fff; outline: none; color: #0f172a; box-sizing: border-box; }
.td-input:focus { border-color: #FF6600; box-shadow: 0 0 0 3px rgba(255, 102, 0, .12); }
.td-input.sm { padding: 6px 8px; font-size: .8rem; border-radius: 8px; }
.td-input.w-40 { width: 10rem; } .td-input.w-48 { width: 12rem; }
.td-select { border: 1px solid #e2e8f0; border-radius: 8px; padding: 4px 8px; font: inherit; font-size: .78rem; font-weight: 800; background: #fff; }
.td-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.td-chips button { border: 1px solid #e2e8f0; background: #f8fafc; color: #475569; font: inherit; font-size: .76rem; font-weight: 700; border-radius: 999px; padding: 5px 12px; cursor: pointer; }
.td-chips button:hover { border-color: #fdba74; }
.td-chips button.on { background: #fff7ed; border-color: #FF6600; color: #c2410c; }
.td-seg { display: inline-flex; padding: 3px; background: #f1f5f9; border-radius: 12px; gap: 2px; flex-wrap: wrap; }
.td-seg button { border: none; background: transparent; padding: 7px 12px; border-radius: 9px; font: inherit; font-size: .8rem; font-weight: 700; color: #475569; cursor: pointer; }
.td-seg button.on { background: #fff; color: #0f172a; box-shadow: 0 1px 2px rgba(15, 23, 42, .1); }
.td-field { margin-top: 16px; padding-top: 14px; border-top: 1px solid #f1f5f9; display: flex; flex-direction: column; gap: 8px; }
.td-field > b { font-size: .88rem; color: #0f172a; }
.td-switch-row { display: flex; gap: 14px; align-items: flex-start; cursor: pointer; }
.td-switch-row b { display: block; font-size: .88rem; color: #0f172a; }
.td-switch-row small { display: block; font-size: .78rem; color: #64748b; line-height: 1.6; margin-top: 3px; }
.td-switch { appearance: none; width: 42px; height: 24px; border-radius: 999px; background: #cbd5e1; position: relative; cursor: pointer; flex-shrink: 0; transition: background .15s; margin-top: 2px; }
.td-switch::after { content: ''; position: absolute; top: 3px; inset-inline-start: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .2); transition: inset-inline-start .15s; }
.td-switch:checked { background: #FF6600; }
.td-switch:checked::after { inset-inline-start: 21px; }
.td-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.td-option { display: flex; flex-direction: column; gap: 3px; padding: 11px 12px; border: 1.5px solid #e2e8f0; border-radius: 14px; cursor: pointer; }
.td-option.on { border-color: #FF6600; background: #fff7ed; }
.td-option-title { font-weight: 800; font-size: .82rem; color: #0f172a; }
.td-option-text { font-size: .72rem; color: #64748b; line-height: 1.5; flex: 1; }
.td-option-price { font-size: .7rem; color: #475569; margin-top: 4px; }
.td-balance { font-size: 2rem; font-weight: 900; color: #0f172a; margin-top: 6px; }
.td-balance.neg { color: #dc2626; }

/* Tables */
.td-table { width: 100%; border-collapse: collapse; font-size: .84rem; }
.td-table th { text-align: start; font-size: .7rem; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: .03em; background: #f8fafc; padding: 9px 10px; }
.td-table td { padding: 9px 10px; border-top: 1px solid #f1f5f9; color: #334155; }
.td-code { background: #f1f5f9; padding: 2px 6px; border-radius: 6px; font-size: .75rem; }

/* Numbers */
.td-channel { display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid #eef2f7; border-radius: 14px; margin-top: 8px; }
.td-channel-ic { width: 38px; height: 38px; border-radius: 12px; display: grid; place-items: center; background: #dcfce7; color: #15803d; flex-shrink: 0; }
.td-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; padding: 14px; background: #f8fafc; border: 1px solid #eef2f7; border-radius: 14px; }
.td-form label, .td-form-field { display: flex; flex-direction: column; gap: 4px; font-size: .78rem; font-weight: 700; color: #475569; }
.td-secret { position: relative; display: block; }
.td-secret .td-input { padding-inline-end: 40px; }
.td-secret button { position: absolute; inset-inline-end: 6px; top: 50%; transform: translateY(-50%); border: none; background: none; color: #64748b; cursor: pointer; padding: 6px; }
.td-log { margin: 6px 0 0; padding: 0; list-style: none; font-family: ui-monospace, monospace; font-size: .7rem; color: #475569; max-height: 160px; overflow-y: auto; }

/* Buttons */
.td-btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; padding: 9px 15px; border-radius: 12px; border: 1px solid #e2e8f0; background: #fff; color: #334155; font: inherit; font-weight: 700; font-size: .84rem; cursor: pointer; transition: background .15s, border-color .15s; white-space: nowrap; }
.td-btn:hover:not(:disabled) { border-color: #cbd5e1; background: #f8fafc; }
.td-btn:disabled { opacity: .5; cursor: not-allowed; }
.td-btn.sm { padding: 6px 12px; font-size: .78rem; border-radius: 10px; }
.td-btn.square { padding: 9px; }
.td-btn.dark { background: #0f172a; border-color: #0f172a; color: #fff; }
.td-btn.dark:hover:not(:disabled) { background: #1e293b; }
.td-btn.primary { background: #FF6600; border-color: #FF6600; color: #fff; }
.td-btn.primary:hover:not(:disabled) { background: #ea580c; }
.td-btn.red { background: #dc2626; border-color: #dc2626; color: #fff; }
.td-link { background: none; border: none; padding: 0; color: #FF6600; font: inherit; font-weight: 700; font-size: .82rem; cursor: pointer; text-decoration: none; }
.td-link.danger { color: #dc2626; }
.td-menu { position: absolute; top: calc(100% + 6px); inset-inline-end: 0; z-index: 30; min-width: 220px; background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; box-shadow: 0 18px 40px -12px rgba(15, 23, 42, .3); padding: 6px; }
.td-menu button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 9px 10px; border: none; background: none; border-radius: 9px; font: inherit; font-size: .84rem; font-weight: 600; color: #334155; cursor: pointer; text-align: start; }
.td-menu button:hover { background: #f1f5f9; }
.td-menu button.danger { color: #dc2626; }
.td-menu button.ok { color: #15803d; }

/* Save bar, toast, modals */
.td-savebar { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); z-index: 40; width: min(760px, calc(100% - 32px)); display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 12px 14px 12px 18px; background: #0f172a; color: #fff; border-radius: 16px; box-shadow: 0 20px 50px -12px rgba(15, 23, 42, .5); }
.td-savebar b { display: block; font-size: .9rem; }
.td-savebar span { display: block; font-size: .75rem; color: #94a3b8; }
.td-savebar .td-btn:not(.primary) { background: transparent; color: #e2e8f0; border-color: #334155; }
.td-up-enter-active, .td-up-leave-active { transition: transform .2s ease, opacity .2s ease; }
.td-up-enter-from, .td-up-leave-to { transform: translate(-50%, 20px); opacity: 0; }
.td-toast { position: fixed; top: 18px; left: 50%; transform: translateX(-50%); z-index: 60; padding: 10px 16px; border-radius: 12px; background: #0f172a; color: #fff; font-weight: 700; font-size: .85rem; box-shadow: 0 10px 30px rgba(15, 23, 42, .25); }
.td-toast.err { background: #b91c1c; }
.td-fade-enter-active, .td-fade-leave-active { transition: opacity .2s; }
.td-fade-enter-from, .td-fade-leave-to { opacity: 0; }
.td-modal-wrap { position: fixed; inset: 0; z-index: 50; background: rgba(15, 23, 42, .55); backdrop-filter: blur(3px); display: flex; align-items: center; justify-content: center; padding: 16px; }
.td-modal { width: 100%; background: #fff; border-radius: 20px; padding: 22px; box-shadow: 0 25px 60px rgba(15, 23, 42, .3); max-height: 90vh; overflow-y: auto; }
.td-modal.sm { max-width: 420px; }
.td-modal.lg { max-width: 900px; }
.td-modal h3 { margin: 0 0 6px; font-size: 1.15rem; font-weight: 900; color: #0f172a; }
.td-modal p { margin: 0 0 14px; font-size: .86rem; color: #475569; line-height: 1.6; }
.td-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; padding-top: 14px; border-top: 1px solid #f1f5f9; }
.td-totals { margin-inline-start: auto; width: 260px; font-size: .86rem; color: #475569; }
.td-totals div { display: flex; justify-content: space-between; padding: 3px 0; }
.td-totals .grand { font-weight: 900; font-size: 1.05rem; color: #0f172a; border-top: 1px solid #e2e8f0; margin-top: 4px; padding-top: 6px; }

@media (max-width: 1100px) {
  .td-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 860px) {
  .td-grid, .td-options, .td-form { grid-template-columns: 1fr; }
  .td-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .td-hero-actions { width: 100%; margin-inline-start: 0; }
  .td-savebar { flex-direction: column; align-items: stretch; }
}
@media (max-width: 520px) {
  .td-dl { grid-template-columns: 1fr; }
  .td-name { font-size: 1.3rem; }
}
@media (prefers-reduced-motion: reduce) { .td-dot.pulse { animation: none; } }
</style>
