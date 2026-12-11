import { createRouter, createWebHistory } from 'vue-router'
import Login from '../views/Login.vue'
import Register from '../views/Register.vue'
import Dashboard from '../views/Dashboard.vue'
import Connect from '../views/Connect.vue'
import ApiKeys from '../views/ApiKeys.vue'
import Logs from '../views/Logs.vue'
import Billing from '../views/Billing.vue'
import Settings from '../views/Settings.vue'
import Chatbot from '../views/Chatbot.vue'
import SubUsers from '../views/SubUsers.vue'
import Contacts from '../views/Contacts.vue'
import Tickets from '../views/Tickets.vue'
import QuickReplies from '../views/QuickReplies.vue'

import Landing from '../views/Landing.vue'
import InvoiceView from '../views/InvoiceView.vue'
import LiveChat from '../views/LiveChat.vue'
import PrivacyPolicy from '../views/PrivacyPolicy.vue'
import TermsOfService from '../views/TermsOfService.vue'

import MessageSend from '../views/MessageSend.vue'
import Templates from '../views/Templates.vue'
import Campaigns from '../views/Campaigns.vue'
import CampaignDetails from '../views/CampaignDetails.vue'

import MetaTemplates from '../views/MetaTemplates.vue'
import MetaCampaigns from '../views/MetaCampaigns.vue'
import MetaAutoReply from '../views/MetaAutoReply.vue'
import MetaSendMessage from '../views/MetaSendMessage.vue'
import MetaChatbot from '../views/MetaChatbot.vue'
import MetaBusinessProfile from '../views/MetaBusinessProfile.vue'
import MetaFlows from '../views/MetaFlows.vue'
import { tenantHasQr } from '../utils/qr-access'
import { tenantHasMeta } from '../utils/meta-access'

const routes = [
  { path: '/login', component: Login, meta: { guest: true } },
  // Admin "log in as customer" landing page (see admin TenantDetail)
  { path: '/impersonate', component: () => import('../views/Impersonate.vue'), meta: { hideSidebar: true } },
  { path: '/register', component: Register, meta: { guest: true } },
  { path: '/', component: Landing },
  { path: '/privacy', component: PrivacyPolicy, meta: { hideSidebar: true } },
  { path: '/terms', component: TermsOfService, meta: { hideSidebar: true } },
  { path: '/invoice/:id', component: InvoiceView, meta: { hideSidebar: true } },
  { path: '/dashboard', component: Dashboard, meta: { requiresAuth: true } },
  { path: '/connect', component: Connect, meta: { requiresAuth: true } },
  { path: '/connect-meta', component: () => import('../views/ConnectMeta.vue'), meta: { requiresAuth: true } },
  { path: '/live-chat', component: LiveChat, meta: { requiresAuth: true } },
  // Google sends a team member back here after connecting Google Meet (Live Chat quick actions)
  { path: '/google-connected', component: () => import('../views/GoogleConnected.vue'), meta: { requiresAuth: true, hideSidebar: true } },
  { path: '/tickets', component: Tickets, meta: { requiresAuth: true } },
  { path: '/ticket-categories', component: () => import('../views/TicketCategories.vue'), meta: { requiresAuth: true } },
  { path: '/ticket-settings', component: () => import('../views/TicketSettings.vue'), meta: { requiresAuth: true } },
  { path: '/inbox-settings', component: () => import('../views/InboxSettings.vue'), meta: { requiresAuth: true } },
  { path: '/payments', component: () => import('../views/Payments.vue'), meta: { requiresAuth: true } },
  { path: '/webchat', component: () => import('../views/WebchatWidgets.vue'), meta: { requiresAuth: true } },
  { path: '/stores', component: () => import('../views/StoreApps.vue'), meta: { requiresAuth: true } },
  { path: '/connect-social', component: () => import('../views/ConnectSocial.vue'), meta: { requiresAuth: true } },
  { path: '/teams', component: () => import('../views/TeamsShifts.vue'), meta: { requiresAuth: true } },
  { path: '/analytics/meta', component: () => import('../views/AnalyticsMeta.vue'), meta: { requiresAuth: true } },
  { path: '/analytics/qr', component: () => import('../views/AnalyticsQr.vue'), meta: { requiresAuth: true } },
  { path: '/analytics/tickets', component: () => import('../views/AnalyticsTickets.vue'), meta: { requiresAuth: true } },
  { path: '/flows', component: () => import('../views/Flows.vue'), meta: { requiresAuth: true } },
  { path: '/ai-agent', component: () => import('../views/AiAgent.vue'), meta: { requiresAuth: true } },
  { path: '/team-chat', component: () => import('../views/TeamChat.vue'), meta: { requiresAuth: true } },
  { path: '/tasks', component: () => import('../views/Tasks.vue'), meta: { requiresAuth: true } },
  { path: '/meta-guide', component: () => import('../views/MetaGuide.vue'), meta: { requiresAuth: true } },
  { path: '/flows/:channelId', component: () => import('../views/FlowEditor.vue'), meta: { requiresAuth: true } },
  { path: '/quick-replies', component: QuickReplies, meta: { requiresAuth: true } },
  { path: '/send-message', component: MessageSend, meta: { requiresAuth: true } },
  { path: '/chatbot', component: Chatbot, meta: { requiresAuth: true } },
  { path: '/templates', component: Templates, meta: { requiresAuth: true } },
  { path: '/campaigns', component: Campaigns, meta: { requiresAuth: true } },
  { path: '/campaigns/:id', component: CampaignDetails, meta: { requiresAuth: true } },
  { path: '/keys', component: ApiKeys, meta: { requiresAuth: true } },
  { path: '/logs', component: Logs, meta: { requiresAuth: true } },
  { path: '/billing', component: Billing, meta: { requiresAuth: true } },
  { path: '/settings', component: Settings, meta: { requiresAuth: true } },
  { path: '/developer', component: () => import('../views/DeveloperTools.vue'), meta: { requiresAuth: true } },
  { path: '/sub-users', component: SubUsers, meta: { requiresAuth: true } },
  { path: '/contacts', component: Contacts, meta: { requiresAuth: true } },

  // Meta Cloud Routes
  { path: '/meta-send-message', component: MetaSendMessage, meta: { requiresAuth: true } },
  { path: '/meta-templates', component: MetaTemplates, meta: { requiresAuth: true } },
  { path: '/meta-campaigns', component: MetaCampaigns, meta: { requiresAuth: true } },
  { path: '/meta-chatbot', component: MetaChatbot, meta: { requiresAuth: true } },
  { path: '/meta-autoreply', component: MetaAutoReply, meta: { requiresAuth: true } },
  { path: '/meta-business-profile', component: MetaBusinessProfile, meta: { requiresAuth: true } },
  { path: '/meta-flows', component: MetaFlows, meta: { requiresAuth: true } },
  { path: '/meta-agent', component: () => import('../views/MetaAgent.vue'), meta: { requiresAuth: true } },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition
    // e.g. /privacy#data-deletion (the data deletion instructions URL given to Meta)
    if (to.hash) return { el: to.hash, top: 80 }
    return { top: 0 }
  }
})

router.beforeEach((to, from, next) => {
  const token = localStorage.getItem('token')
  let tenant = null
  try {
    tenant = JSON.parse(localStorage.getItem('tenant') || '{}')
  } catch (e) {}
  
  if (to.meta.requiresAuth && !token) {
    return next('/login')
  } 
  
  if (to.meta.guest && token) {
    return next('/dashboard')
  } 

  // --- Connection pages follow the account's features (the menu hides them too) ---
  // Typing the address must not open a connection the admin switched off for this account.
  if (to.meta.requiresAuth && tenant) {
    if (to.path === '/connect' && !tenantHasQr(tenant)) return next('/dashboard')
    if (to.path === '/connect-meta' && !tenantHasMeta(tenant)) return next('/dashboard')
  }

  // --- Sub-User Permissions Guard ---
  if (to.meta.requiresAuth && tenant && tenant.isSubUser) {
    const perms = tenant.subUser?.permissions || {}
    
    // Map paths to their required permissions
    const routePermMap = {
      '/sub-users': perms.can_manage_sub_users,
      '/keys': perms.can_view_api_keys,
      '/developer': perms.can_view_api_keys,
      '/logs': perms.can_view_logs,
      '/billing': perms.can_view_billing,
      '/settings': perms.can_manage_settings,
      '/connect': perms.can_manage_settings || perms.can_link_own_number, // an employee links their own QR number there
      '/connect-meta': perms.can_manage_settings,
      '/live-chat': perms.can_view_live_chat,
      '/google-connected': perms.can_view_live_chat,
      '/tasks': perms.can_view_live_chat,
      '/tickets': perms.can_view_live_chat, // Using live-chat permission for tickets for now, or true
      '/contacts': perms.can_manage_contacts,
      
      '/send-message': perms.can_send_message,
      '/campaigns': perms.can_view_campaigns,
      '/templates': perms.can_view_templates,
      '/chatbot': perms.can_view_chatbot,
      
      '/meta-send-message': perms.can_send_message,
      '/meta-templates': perms.can_view_templates,
      '/meta-campaigns': perms.can_view_campaigns,
      '/meta-chatbot': perms.can_view_chatbot,
      '/meta-autoreply': perms.can_view_chatbot,
      '/meta-flows': perms.can_view_chatbot,
      '/meta-agent': perms.can_view_chatbot,
      '/meta-business-profile': perms.can_manage_settings,
      '/ticket-categories': perms.can_manage_settings,
      '/ticket-settings': perms.can_manage_settings,
      '/inbox-settings': perms.can_manage_settings,
      '/payments': perms.can_manage_settings,
      '/webchat': perms.can_manage_settings,
      '/connect-social': perms.can_manage_settings,
      '/analytics': perms.can_view_analytics,
      '/flows': perms.can_view_chatbot,
      '/ai-agent': perms.can_view_chatbot,
      '/quick-replies': perms.can_view_live_chat,
    }

    const basePath = '/' + to.path.split('/')[1]
    
    // If the permission evaluates strictly to false, block access
    if (routePermMap[to.path] === false || routePermMap[basePath] === false) {
      return next('/dashboard') // Redirect to dashboard if not allowed
    }
  }

  next()
})

export default router
