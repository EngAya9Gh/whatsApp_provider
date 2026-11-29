<template>
  <div class="app-root">
    <!-- Phones and tablets: a top bar; the sidebar slides in from the side -->
    <header v-if="isAuthenticated" class="topbar">
      <button type="button" class="menu-btn" :aria-label="currentLang === 'ar' ? 'القائمة' : 'Menu'" :aria-expanded="menuOpen" @click="menuOpen = true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
      </button>
      <span class="topbar-title">{{ pageTitle }}</span>
      <img src="/logo.svg" alt="wakeel.." class="topbar-logo" />
    </header>
    <transition name="scrim">
      <div v-if="isAuthenticated && menuOpen" class="scrim" @click="menuOpen = false"></div>
    </transition>

    <!-- Sidebar -->
    <aside v-if="isAuthenticated" class="sidebar" :class="{ open: menuOpen }">
      <div class="sidebar-logo-row">
        <a href="/" class="sidebar-logo" title="Go to Landing Page">
          <img src="/logo.svg" alt="wakeel.." />
          <span class="admin-badge">Admin</span>
        </a>
        <button type="button" class="close-btn" :aria-label="currentLang === 'ar' ? 'إغلاق القائمة' : 'Close menu'" @click="menuOpen = false">✕</button>
      </div>

      <nav class="sidebar-nav">
        <router-link v-for="item in navItems" :key="item.to" :to="item.to" class="nav-item" :exact-active-class="item.exact ? 'active' : ''" :active-class="item.exact ? '' : 'active'">
          <span class="nav-icon">{{ item.icon }}</span> {{ item.label }}
        </router-link>
      </nav>

      <div class="sidebar-footer">
        <div class="admin-info">
          <div class="admin-avatar">A</div>
          <div>
            <div class="admin-name">Administrator</div>
            <div class="admin-role">wakeel.. Admin</div>
          </div>
        </div>
        <button @click="toggleLang" class="lang-btn" title="Change Language">{{ currentLang === 'en' ? 'ع' : 'EN' }}</button>
        <button @click="logout" class="logout-btn" :title="$t('sidebar.logout')">↩</button>
      </div>
    </aside>

    <div class="main-content" :class="{ 'no-sidebar': !isAuthenticated }">
      <router-view />
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { setLanguage } from './i18n'

const router = useRouter()
const route = useRoute()
const { locale, t } = useI18n()
const currentLang = ref(locale.value)
const isAuthenticated = computed(() => !route.meta.guest && !!localStorage.getItem('admin_token'))

const ar = computed(() => currentLang.value === 'ar')
const navItems = computed(() => [
  { to: '/', icon: '📊', label: t('sidebar.overview'), exact: true },
  { to: '/tenants', icon: '👥', label: t('sidebar.tenants') },
  { to: '/billing', icon: '💰', label: t('sidebar.billing') },
  { to: '/plans', icon: '📦', label: t('sidebar.plans') },
  { to: '/settings', icon: '⚙️', label: ar.value ? 'الإعدادات' : 'Settings' },
  { to: '/system', icon: '🩺', label: ar.value ? 'حالة النظام' : 'System health' },
  { to: '/coupons', icon: '🎟️', label: ar.value ? 'الكوبونات والإحالات' : 'Coupons & referrals' },
  { to: '/ai-usage', icon: '🤖', label: ar.value ? 'استهلاك الذكاء الاصطناعي' : 'AI usage' }
])
// The page name in the phone's top bar (a tenant's page counts as Tenants)
const pageTitle = computed(() => {
  const hit = navItems.value.find(i => (i.exact ? route.path === i.to : route.path === i.to || route.path.startsWith(`${i.to}/`)))
  return hit?.label || ''
})

// The sliding menu closes when a page is chosen, with Escape, and keeps the page behind it still
const menuOpen = ref(false)
watch(() => route.fullPath, () => { menuOpen.value = false })
watch(menuOpen, (open) => { document.body.style.overflow = open ? 'hidden' : '' })
const onKey = (e) => { if (e.key === 'Escape') menuOpen.value = false }
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))

const toggleLang = () => {
  const newLang = currentLang.value === 'en' ? 'ar' : 'en'
  currentLang.value = newLang
  setLanguage(newLang)
}

const logout = () => {
  localStorage.removeItem('admin_token')
  router.push('/login')
}
</script>

<style>
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap');

body { font-family: 'Inter', sans-serif; background: #F1F5F9; color: #1E293B; -webkit-font-smoothing: antialiased; }
:root {
  --brand: #FF6600;
  --brand-dark: #cc5200;
  --brand-glow: rgba(255,102,0,0.18);
  --sidebar-bg: #0F172A;
  --sidebar-w: 240px;
}
a { text-decoration: none; color: inherit; }
</style>

<style scoped>
.app-root { display: flex; min-height: 100vh; }

.sidebar {
  width: var(--sidebar-w);
  background: var(--sidebar-bg);
  min-height: 100vh;
  position: fixed;
  top: 0; inset-inline-start: 0;
  display: flex; flex-direction: column;
  border-inline-end: 1px solid rgba(255,255,255,0.05);
}

.sidebar-logo-row { display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.07); }
.sidebar-logo {
  padding: 1.5rem 1.25rem;
  display: flex; align-items: center; gap: 0.75rem;
  text-decoration: none; cursor: pointer;
}
.close-btn { display: none; margin-inline-end: 0.75rem; width: 34px; height: 34px; border-radius: 9px; border: none; background: rgba(255,255,255,0.08); color: #E2E8F0; font-size: 0.95rem; cursor: pointer; }
.sidebar-logo img { height: 32px; filter: brightness(0) invert(1); }
.admin-badge {
  background: var(--brand);
  color: white;
  font-size: 0.65rem;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 20px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.sidebar-nav {
  flex: 1; padding: 1rem 0.75rem;
  display: flex; flex-direction: column; gap: 2px;
}
.nav-item {
  display: flex; align-items: center; gap: 0.75rem;
  padding: 0.65rem 0.875rem; border-radius: 10px;
  color: #94A3B8; font-weight: 500; font-size: 0.875rem;
  transition: all 0.2s;
}
.nav-item:hover { background: rgba(255,255,255,0.06); color: #E2E8F0; }
.nav-item.active { background: var(--brand); color: white; box-shadow: 0 4px 12px var(--brand-glow); }
.nav-icon { width: 20px; text-align: center; }

.sidebar-footer {
  padding: 1rem 0.75rem;
  border-top: 1px solid rgba(255,255,255,0.07);
  display: flex; align-items: center; gap: 0.75rem;
}
.admin-info { display: flex; align-items: center; gap: 0.625rem; flex: 1; }
.admin-avatar {
  width: 34px; height: 34px;
  background: var(--brand); color: white;
  border-radius: 9px; display: flex; align-items: center; justify-content: center;
  font-weight: 700;
}
.admin-name { color: #E2E8F0; font-size: 0.8rem; font-weight: 600; }
.admin-role { color: #64748B; font-size: 0.7rem; }
.lang-btn {
  background: rgba(255,255,255,0.07); border: none; color: #E2E8F0;
  width: 32px; height: 32px; border-radius: 8px; cursor: pointer; font-size: 0.9rem; font-weight: 700;
  display: flex; align-items: center; justify-content: center; transition: all 0.2s;
}
.lang-btn:hover { background: rgba(255,255,255,0.15); }

.logout-btn {
  background: rgba(255,255,255,0.07); border: none; color: #64748B;
  width: 32px; height: 32px; border-radius: 8px; cursor: pointer; font-size: 1rem;
  display: flex; align-items: center; justify-content: center; transition: all 0.2s;
}
.logout-btn:hover { background: rgba(239,68,68,0.15); color: #ef4444; }

.main-content { margin-inline-start: var(--sidebar-w); flex: 1; min-width: 0; padding: 2rem; min-height: 100vh; }
.main-content.no-sidebar { margin-inline-start: 0; display: flex; align-items: center; justify-content: center; padding: 0; }

/* ── Phones and tablets ── */
.topbar { display: none; }
@media (max-width: 1024px) {
  .app-root { flex-direction: column; }
  .topbar {
    display: flex; align-items: center; gap: 10px;
    position: sticky; top: 0; z-index: 40;
    height: 56px; padding: 0 12px;
    background: var(--sidebar-bg); color: #fff;
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.15);
  }
  .menu-btn { width: 40px; height: 40px; border-radius: 10px; border: none; background: rgba(255,255,255,0.08); color: #fff; display: grid; place-items: center; cursor: pointer; flex-shrink: 0; }
  .topbar-title { flex: 1; min-width: 0; font-weight: 700; font-size: 0.95rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .topbar-logo { height: 22px; filter: brightness(0) invert(1); flex-shrink: 0; }

  .sidebar {
    z-index: 60; height: 100dvh; min-height: 0; overflow-y: auto;
    width: min(280px, 84vw);
    transform: translateX(-105%); transition: transform 0.25s ease;
    box-shadow: 0 0 40px rgba(15, 23, 42, 0.35);
  }
  [dir="rtl"] .sidebar { transform: translateX(105%); }
  .sidebar.open, [dir="rtl"] .sidebar.open { transform: none; }
  .close-btn { display: grid; place-items: center; }
  .nav-item { padding: 0.8rem 0.875rem; font-size: 0.95rem; }

  .scrim { position: fixed; inset: 0; z-index: 55; background: rgba(15, 23, 42, 0.5); backdrop-filter: blur(2px); }
  .scrim-enter-active, .scrim-leave-active { transition: opacity 0.2s; }
  .scrim-enter-from, .scrim-leave-to { opacity: 0; }

  .main-content { margin-inline-start: 0; padding: 1rem 0.75rem; min-height: calc(100vh - 56px); }
}
@media (prefers-reduced-motion: reduce) { .sidebar { transition: none; } }
</style>

<style>
/* A card whose table scrolls sideways on narrow screens */
.table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }

/* Every admin page on a phone: the page itself never scrolls sideways; wide tables scroll inside their card */
@media (max-width: 768px) {
  .main-content:not(.no-sidebar) > * { padding-left: 0 !important; padding-right: 0 !important; padding-top: 0.25rem !important; min-width: 0; }
  /* Safety net for a table without its own scrolling wrapper */
  .main-content table:not(.overflow-x-auto > table):not(.table-scroll > table) { display: block; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .main-content h1 { font-size: 1.45rem; line-height: 1.3; }
  .main-content input, .main-content select, .main-content textarea { font-size: 16px; } /* iPhones zoom into smaller fields */
}
</style>
