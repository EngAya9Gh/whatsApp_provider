<template>
  <div class="tenants-page">
    <div class="page-header">
      <div>
        <h1>{{ t('إدارة العملاء', 'Tenants Management') }}</h1>
        <p class="subtitle">{{ t('كل الحسابات المسجلة على المنصة', 'View and manage all registered clients on the platform') }}</p>
      </div>
      <div class="search-box">
        <span class="search-icon">🔍</span>
        <input type="text" v-model="searchQuery" :placeholder="t('ابحث بالاسم أو الإيميل…', 'Search by name or email...')" @input="handleSearch" />
      </div>
    </div>

    <div class="panel">
      <div v-if="loading" class="loading-state">{{ t('جاري تحميل العملاء…', 'Loading tenants...') }}</div>
      <div v-else-if="error" class="error-msg">{{ error }}</div>
      <div v-else class="table-scroll">
        <!-- Phones: each row is a card (labels come from data-label) -->
        <table class="data-table">
          <thead>
            <tr>
              <th>{{ t('العميل', 'Tenant') }}</th>
              <th>{{ t('الحالة', 'Status') }}</th>
              <th>{{ t('الباقة', 'Plan') }}</th>
              <th>{{ t('مفاتيح API', 'API Keys') }}</th>
              <th>{{ t('الرسائل', 'Messages') }}</th>
              <th>{{ t('ربط QR', 'WhatsApp Session') }}</th>
              <th>{{ t('الإجراءات', 'Actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="tenant in tenants" :key="tenant.id">
              <td class="cell-main">
                <router-link :to="`/tenants/${tenant.id}`" class="tenant-name">{{ tenant.name }}</router-link>
                <div class="tenant-email" dir="ltr">{{ tenant.email }}</div>
                <div class="tenant-date">{{ t('انضم', 'Joined') }}: {{ new Date(tenant.createdAt).toLocaleDateString(isAr ? 'ar-u-nu-latn' : undefined) }}</div>
              </td>
              <td :data-label="t('الحالة', 'Status')">
                <span class="status-badge" :class="tenant.isActive ? 'active' : 'disabled'">
                  {{ tenant.isActive ? t('نشط', 'Active') : t('موقوف', 'Disabled') }}
                </span>
              </td>
              <td :data-label="t('الباقة', 'Plan')">
                <span class="badge" :class="tenant.plan.toLowerCase()">{{ tenant.plan }}</span>
              </td>
              <td :data-label="t('مفاتيح API', 'API keys')">{{ tenant._count?.apiKeys || 0 }}</td>
              <td :data-label="t('الرسائل', 'Messages')">{{ tenant._count?.messageLogs || 0 }}</td>
              <td :data-label="t('ربط QR', 'QR session')">
                <span class="session-status" :class="tenant.sessionStatus?.toLowerCase() || 'disconnected'">
                  {{ tenant.sessionStatus || 'DISCONNECTED' }}
                </span>
              </td>
              <td class="cell-action">
                <router-link :to="`/tenants/${tenant.id}`" class="btn-action">{{ t('التفاصيل', 'View Details') }}</router-link>
              </td>
            </tr>
            <tr v-if="tenants.length === 0">
              <td colspan="7" class="empty-state">{{ t('ما في عملاء مطابقين للبحث.', 'No tenants found matching your search.') }}</td>
            </tr>
          </tbody>
        </table>

        <!-- Pagination -->
        <div class="pagination" v-if="totalPages > 1">
          <button :disabled="currentPage === 1" @click="changePage(currentPage - 1)">{{ t('السابق', 'Previous') }}</button>
          <span class="page-info">{{ t('صفحة', 'Page') }} {{ currentPage }} {{ t('من', 'of') }} {{ totalPages }}</span>
          <button :disabled="currentPage === totalPages" @click="changePage(currentPage + 1)">{{ t('التالي', 'Next') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import axios from 'axios'

const { locale } = useI18n()
const isAr = computed(() => locale.value === 'ar')
const t = (ar, en) => (isAr.value ? ar : en)

const tenants = ref([])
const loading = ref(true)
const error = ref('')
const searchQuery = ref('')
const currentPage = ref(1)
const totalPages = ref(1)
let searchTimeout = null

const fetchTenants = async () => {
  loading.value = true
  error.value = ''
  try {
    const token = localStorage.getItem('admin_token')
    const res = await axios.get(`/api/admin/tenants?page=${currentPage.value}&search=${searchQuery.value}`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    tenants.value = res.data.data.tenants
    totalPages.value = res.data.data.pages
  } catch (err) {
    error.value = t('تعذّر تحميل العملاء.', 'Failed to load tenants.')
  } finally {
    loading.value = false
  }
}

const handleSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    currentPage.value = 1
    fetchTenants()
  }, 500)
}

const changePage = (page) => {
  if (page >= 1 && page <= totalPages.value) {
    currentPage.value = page
    fetchTenants()
  }
}

onMounted(fetchTenants)
</script>

<style scoped>
.page-header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 2rem; }
h1 { font-size: 1.75rem; font-weight: 800; color: #0F172A; margin-bottom: 0.25rem; }
.subtitle { color: #64748B; font-size: 0.95rem; }

.search-box {
  position: relative;
  width: 300px;
}
.search-icon { position: absolute; inset-inline-start: 12px; top: 50%; transform: translateY(-50%); font-size: 0.9rem; color: #6b7280; }
.search-box input {
  width: 100%; padding-block: 0.65rem; padding-inline: 2.5rem 1rem; border: 1px solid #E2E8F0;
  border-radius: 8px; font-size: 0.9rem; outline: none; transition: border-color 0.2s;
}
.search-box input:focus { border-color: #FF6600; box-shadow: 0 0 0 3px rgba(255,102,0,0.1); }

.panel { background: white; border-radius: 16px; padding: 1.5rem; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); overflow-x: auto; }

.data-table { width: 100%; border-collapse: collapse; min-width: 800px; }
.data-table th, .data-table td { padding: 1rem; text-align: start; border-bottom: 1px solid #F1F5F9; }
.data-table th { color: #64748B; font-weight: 600; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; background: #F8FAFC; }
.data-table tr:last-child td { border-bottom: none; }

.tenant-name { display: block; font-weight: 700; color: #0F172A; margin-bottom: 0.25rem; }
.tenant-name:hover { color: #FF6600; }
.tenant-email { font-size: 0.85rem; color: #64748B; margin-bottom: 0.25rem; }
.tenant-date { font-size: 0.75rem; color: #6b7280; }

.status-badge { padding: 0.25rem 0.6rem; border-radius: 20px; font-size: 0.75rem; font-weight: 600; }
.status-badge.active { background: #D1FAE5; color: #065F46; }
.status-badge.disabled { background: #FEE2E2; color: #991B1B; }

.badge { padding: 0.25rem 0.6rem; border-radius: 20px; font-size: 0.75rem; font-weight: 700; }
.badge.free { background: #F8FAFC; color: #64748B; }
.badge.starter { background: #EFF6FF; color: #3B82F6; }
.badge.pro { background: #FFF7ED; color: #FF6600; }
.badge.enterprise { background: #F5F3FF; color: #8B5CF6; }

.session-status { font-size: 0.75rem; font-weight: 700; padding: 0.25rem 0.6rem; border-radius: 6px; }
.session-status.connected { background: #DCFCE7; color: #166534; border: 1px solid #BBF7D0; }
.session-status.disconnected { background: #F8FAFC; color: #475569; border: 1px solid #E2E8F0; }

.btn-action {
  display: inline-block; padding: 0.5rem 1rem; background: #FFF7ED; color: #FF6600;
  border-radius: 8px; font-weight: 600; font-size: 0.85rem; transition: all 0.2s;
}
.btn-action:hover { background: #FF6600; color: white; }

.pagination { display: flex; justify-content: center; align-items: center; gap: 1rem; margin-top: 1.5rem; padding-top: 1.5rem; border-top: 1px solid #F1F5F9; }
.pagination button { padding: 0.5rem 1rem; border: 1px solid #E2E8F0; background: white; border-radius: 6px; cursor: pointer; font-weight: 600; color: #334155; }
.pagination button:disabled { opacity: 0.5; cursor: not-allowed; }
.pagination button:hover:not(:disabled) { background: #F8FAFC; border-color: #CBD5E1; }
.page-info { font-size: 0.9rem; color: #64748B; font-weight: 500; }

.loading-state, .empty-state { text-align: center; padding: 3rem; color: #64748B; font-weight: 500; }
.error-msg { background: #FEF2F2; color: #DC2626; padding: 1rem; border-radius: 8px; }

/* Phones: the header stacks, and each tenant is a card */
@media (max-width: 640px) {
  .page-header { flex-direction: column; align-items: stretch; gap: 12px; margin-bottom: 1rem; }
  .search-box { width: 100%; }
  .panel { padding: 0; background: transparent; box-shadow: none; overflow: visible; }
  .data-table { min-width: 0; display: block; }
  .data-table thead { display: none; }
  .data-table tbody { display: flex; flex-direction: column; gap: 10px; }
  .data-table tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; background: #fff; border: 1px solid #EEF2F7; border-radius: 14px; padding: 14px; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06); }
  .data-table td { padding: 0; border: none; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; font-size: 0.88rem; font-weight: 600; color: #334155; }
  .data-table td::before { content: attr(data-label); font-size: 0.68rem; font-weight: 700; color: #94A3B8; text-transform: uppercase; letter-spacing: 0.03em; }
  .data-table td.cell-main, .data-table td.cell-action, .data-table td.empty-state { grid-column: 1 / -1; }
  .data-table td.cell-main::before, .data-table td.cell-action::before, .data-table td.empty-state::before { content: none; }
  .data-table td.cell-main { padding-bottom: 10px; border-bottom: 1px solid #F1F5F9; }
  .data-table td.cell-action { align-items: stretch; }
  .btn-action { text-align: center; padding: 0.65rem 1rem; }
  .data-table td.empty-state { align-items: center; padding: 2rem 0; }
  .pagination { flex-wrap: wrap; }
}
</style>
