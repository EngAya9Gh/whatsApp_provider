const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../../config/env');
const logger = require('../../utils/logger');
const axios = require('axios');

const prisma = require('../../config/prisma');

// Admin credentials are stored in env variables (no DB table needed for single admin)
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@wakeel.tech';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';

class AdminService {
  async login(email, password) {
    if (email !== ADMIN_EMAIL) {
      throw new Error('Invalid credentials');
    }

    // If no hash set, use a default password for first-time setup
    if (!ADMIN_PASSWORD_HASH) {
      if (password !== 'admin123456') {
        throw new Error('Invalid credentials');
      }
    } else {
      const valid = await bcrypt.compare(password, ADMIN_PASSWORD_HASH);
      if (!valid) throw new Error('Invalid credentials');
    }

    const token = jwt.sign(
      { role: 'ADMIN', email },
      config.jwt.secret,
      { expiresIn: '8h' }
    );

    return { token, email, role: 'ADMIN' };
  }

  async getStats() {
    const [totalTenants, activeTenants, totalMessages, failedMessages] = await Promise.all([
      prisma.tenant.count(),
      prisma.tenant.count({ where: { isActive: true } }),
      prisma.messageLog.count({ where: { status: 'SENT' } }),
      prisma.messageLog.count({ where: { status: 'FAILED' } }),
    ]);

    const planCounts = await prisma.tenant.groupBy({
      by: ['plan'],
      _count: { plan: true }
    });

    const recentSignups = await prisma.tenant.findMany({
      take: 5,
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, email: true, plan: true, isActive: true, createdAt: true }
    });

    return {
      totalTenants,
      activeTenants,
      totalMessages,
      failedMessages,
      planCounts,
      recentSignups
    };
  }

  async getTenants({ page = 1, limit = 20, search = '' } = {}) {
    const skip = (page - 1) * limit;
    const where = search
      ? { OR: [{ name: { contains: search } }, { email: { contains: search } }] }
      : {};

    const [tenants, total] = await Promise.all([
      prisma.tenant.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, name: true, email: true, plan: true, isActive: true,
          sessionStatus: true, createdAt: true,
          _count: { select: { messageLogs: true, apiKeys: true } }
        }
      }),
      prisma.tenant.count({ where })
    ]);

    return { tenants, total, page, pages: Math.ceil(total / limit) };
  }

  async getTenantById(id) {
    const tenant = await prisma.tenant.findUnique({
      where: { id },
      include: {
        apiKeys: { select: { id: true, keyPrefix: true, label: true, createdAt: true, lastUsedAt: true, isActive: true } },
        usageRecords: { orderBy: { month: 'desc' }, take: 6 },
        messageLogs: { orderBy: { createdAt: 'desc' }, take: 20 },
        invoices: { orderBy: { createdAt: 'desc' } },
        channels: { where: { providerType: 'META_CLOUD' } }
      }
    });
    if (!tenant) throw new Error('Tenant not found');
    delete tenant.passwordHash; // never leaves the server
    
    // Attach metaConfig for frontend convenience
    tenant.metaConfig = tenant.channels && tenant.channels.length > 0 
      ? tenant.channels[0] 
      : null;
      
    return tenant;
  }

  async updateTenantPlan(id, plan) {
    // Limits come from the plans edited in the admin console (plan_settings)
    const planSetting = await prisma.planSetting.findUnique({ where: { planCode: plan } }).catch(() => null);
    if (!planSetting) throw new Error('Invalid plan');

    return prisma.tenant.update({
      where: { id },
      data: { plan, monthlyLimit: planSetting.limit }
    });
  }

  async toggleTenant(id) {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new Error('Tenant not found');

    return prisma.tenant.update({
      where: { id },
      data: { isActive: !tenant.isActive }
    });
  }

  async updateSettings(id, data) {
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new Error('Tenant not found');

    // The account's own QR anti-ban values (qr.pacer.js): kept only when valid, empty ones dropped
    if (data.customFeatures && typeof data.customFeatures === 'object' && 'qrSafety' in data.customFeatures) {
      const qrSafety = require('../whatsapp/qr.pacer').cleanSettings(data.customFeatures.qrSafety);
      data.customFeatures = { ...data.customFeatures };
      if (qrSafety) data.customFeatures.qrSafety = qrSafety;
      else delete data.customFeatures.qrSafety;
    }

    return prisma.tenant.update({
      where: { id },
      data: {
        monthlyLimit: Number.isInteger(data.monthlyLimit) && data.monthlyLimit >= 0 ? data.monthlyLimit : tenant.monthlyLimit,
        metaEnabled: data.metaEnabled !== undefined ? data.metaEnabled : tenant.metaEnabled,
        deductBalance: data.deductBalance !== undefined ? data.deductBalance : tenant.deductBalance,
        customFeatures: data.customFeatures !== undefined ? data.customFeatures : tenant.customFeatures,
        currency: data.currency !== undefined ? data.currency : tenant.currency
      }
    });
  }

  /**
   * The account's QR numbers today, for its admin page: messages sent, the limit (the account's own or the default,
   * lower while a newly linked phone warms up), and the settings in force.
   */
  async getQrSafety(tenantId) {
    const qrPacer = require('../whatsapp/qr.pacer');
    const qrNumbers = require('../whatsapp/qr.numbers');
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { customFeatures: true } });
    if (!tenant) throw Object.assign(new Error('Tenant not found'), { status: 404 });

    const own = qrPacer.cleanSettings(tenant.customFeatures?.qrSafety) || {};
    const settings = qrPacer.settingsFrom(own);
    const rows = await prisma.whatsAppChannel.findMany({
      where: { tenantId, providerType: qrNumbers.PROVIDER, status: { not: qrNumbers.REMOVED } },
      select: { id: true, name: true, phoneNumber: true, status: true, settings: true },
      orderBy: { createdAt: 'asc' }
    });
    const numbers = await Promise.all(rows.map(async (row) => {
      const s = qrNumbers.settingsOf(row);
      const limit = qrPacer.limitFor(s.linkedAt, settings);
      return {
        id: row.id,
        name: row.name || '',
        phoneNumber: row.phoneNumber || null,
        status: row.status,
        error: s.error || null,
        sentToday: await qrPacer.sentToday(row.id),
        limit: Number.isFinite(limit) ? limit : null,
        warmupDay: qrPacer.warmupDayOf(s.linkedAt, settings)
      };
    }));
    const seconds = (ms) => Math.round(ms / 100) / 10;
    return {
      own,
      inForce: { dailyLimit: settings.dailyLimit, gapMin: seconds(settings.gapMinMs), gapMax: seconds(settings.gapMaxMs), warmup: settings.warmup },
      defaults: {
        dailyLimit: qrPacer.DEFAULTS.dailyLimit,
        gapMin: seconds(qrPacer.DEFAULTS.gapMinMs),
        gapMax: seconds(qrPacer.DEFAULTS.gapMaxMs),
        warmupStart: qrPacer.WARMUP_START,
        warmupDays: qrPacer.WARMUP_DAYS
      },
      numbers
    };
  }

  /**
   * Saves the channel, then subscribes our app to its WhatsApp account so incoming messages and delivery
   * statuses arrive (the Embedded Signup popup does this itself; a hand-entered channel would otherwise
   * stay silent). A failed subscription never blocks the save: the tenant's "Check connection" shows it.
   */
  async addMetaChannel(tenantId, channelData) {
    const channel = await this._saveMetaChannel(tenantId, channelData);
    try {
      await axios.post(`https://graph.facebook.com/${process.env.GRAPH_API_VERSION || 'v21.0'}/${channel.metaWabaId}/subscribed_apps`, {}, {
        headers: { Authorization: `Bearer ${channel.metaAccessToken}` }, timeout: 15000
      });
    } catch (e) {
      logger.warn(`[Admin] Could not subscribe WABA ${channel.metaWabaId} to the app webhooks: ${e.response?.data?.error?.message || e.message}`);
    }
    return channel;
  }

  async _saveMetaChannel(tenantId, channelData) {
    const { phoneNumber, metaPhoneNumberId, metaWabaId, metaAccessToken, metaAppSecret, displayPhoneNumber, name } = channelData;
    
    if (!phoneNumber || !metaPhoneNumberId || !metaWabaId || !metaAccessToken || !metaAppSecret) {
      throw new Error('Missing required Meta credentials');
    }

    // Check if channel already exists for tenant
    const existingChannel = await prisma.whatsAppChannel.findFirst({
      where: { tenantId, providerType: 'META_CLOUD' }
    });

    if (existingChannel) {
      // Update existing
      return await prisma.whatsAppChannel.update({
        where: { id: existingChannel.id },
        data: {
          phoneNumber,
          metaPhoneNumberId,
          metaWabaId,
          metaAccessToken,
          metaAppSecret,
          displayPhoneNumber: displayPhoneNumber || phoneNumber,
          name: name || '',
          status: 'CONNECTED'
        }
      });
    }

    // Create new
    return await prisma.whatsAppChannel.create({
      data: {
        tenantId,
        providerType: 'META_CLOUD',
        phoneNumber,
        status: 'CONNECTED',
        metaPhoneNumberId,
        metaWabaId,
        metaAccessToken,
        metaAppSecret,
        displayPhoneNumber: displayPhoneNumber || phoneNumber,
        name: name || ''
      }
    });
  }

  async testMetaConnection(tenantId, channelId) {
    const channel = await prisma.whatsAppChannel.findFirst({
      where: { id: channelId, tenantId, providerType: 'META_CLOUD' }
    });

    if (!channel) {
      throw { status: 404, message: 'Meta channel not found' };
    }

    if (!channel.metaPhoneNumberId || !channel.metaAccessToken) {
      throw { status: 400, message: 'Missing Meta configuration (Phone Number ID or Token)' };
    }

    try {
      // Fetch channel details from Meta Graph API
      const response = await axios.get(`https://graph.facebook.com/v18.0/${channel.metaPhoneNumberId}`, {
        headers: {
          'Authorization': `Bearer ${channel.metaAccessToken}`
        }
      });
      
      // If we got here, request was successful
      return {
        success: true,
        message: 'Connection Successful',
        data: response.data
      };
    } catch (error) {
      throw {
        status: 400,
        message: error.response?.data?.error?.message || 'Connection failed'
      };
    }
  }

  async createInvoice(tenantId, amount, description, billingCycle = 'Monthly', status = 'PENDING', items = null, taxRate = 15.0, taxAmount = '0', buyerDetails = null, sellerDetails = null) {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new Error('Tenant not found');

    // Auto-fetch seller and buyer details if not provided to make invoice immutable
    let finalSellerDetails = sellerDetails;
    if (!finalSellerDetails) {
      const settings = await this.getSystemSettings();
      finalSellerDetails = settings.data;
    }

    let finalBuyerDetails = buyerDetails;
    if (!finalBuyerDetails) {
      const tenantDetails = tenant.customFeatures?.companyDetails || {};
      finalBuyerDetails = {
        name: tenant.companyName || tenant.name,
        vatNumber: tenantDetails.vatNumber || '',
        crn: tenantDetails.crn || '',
        street: tenantDetails.street || '',
        district: tenantDetails.district || '',
        city: tenantDetails.city || '',
        country: tenantDetails.country || '',
        buildingNo: tenantDetails.buildingNo || '',
        postalCode: tenantDetails.postalCode || ''
      };
    }

    const invoice = await prisma.invoice.create({
      data: {
        tenantId,
        amount: amount.toString(),
        description,
        billingCycle,
        status,
        items,
        taxRate,
        taxAmount: taxAmount.toString(),
        buyerDetails: finalBuyerDetails,
        sellerDetails: finalSellerDetails
      }
    });
    if (invoice.status === 'PAID') {
      await require('../billing/addon.service').onInvoicePaid(invoice);
      await require('../billing/referral.service').onInvoicePaid(invoice);
    }
    return invoice;
  }

  async getAllInvoices() {
    return prisma.invoice.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        tenant: {
          select: { id: true, name: true, email: true }
        }
      }
    });
  }

  async getSystemSettings() {
    let settings = await prisma.systemSetting.findUnique({ where: { id: 'GLOBAL' } });
    if (!settings) {
      settings = await prisma.systemSetting.create({
        data: {
          id: 'GLOBAL',
          data: {
            sellerName: 'شركة وكيـل لتقنية المعلومات المحدودة',
            sellerStreet: 'طريق الملك فهد - العليا',
            sellerDistrict: 'حي العليا / Olaya',
            sellerCity: 'الرياض / Riyadh',
            sellerCountry: 'المملكة العربية السعودية KSA',
            sellerBuildingNo: '7233',
            sellerPostalCode: '23448',
            sellerVatNumber: '300300775500003',
            sellerCrn: '4030394715',
            bankName: 'البنك الأهلي السعودي',
            bankAddress: 'الرياض - السعودية',
            bankAccountName: 'WAKEEL INFORMATION TECHNOLOGY CO.',
            bankAccountNumber: '15500001405110',
            bankIban: 'SA5410000015500001405110',
            bankSwift: 'NCBKSAJE',
            taxRate: 15.0,
            utilityBaseCost: 0.0107,
            utilityMarkupPercent: 20,
            marketingBaseCost: 0.0501,
            marketingMarkupPercent: 20,
            authenticationBaseCost: 0.0107,
            authenticationMarkupPercent: 20,
            serviceBaseCost: 0.0150,
            serviceMarkupPercent: 20,
            qrMessagePrice: 0.05,
            exchangeRateUsdToSar: 3.75,
            enableWalletDeduction: true
          }
        }
      });
    }

    // Retroactively inject fields if they don't exist in DB yet
    let requiresUpdate = false;
    if (settings.data && settings.data.qrMessagePrice === undefined) {
      settings.data.qrMessagePrice = 0.05;
      requiresUpdate = true;
    }
    if (settings.data && settings.data.exchangeRateUsdToSar === undefined) {
      settings.data.exchangeRateUsdToSar = 3.75;
      requiresUpdate = true;
    }
    if (settings.data && settings.data.enableWalletDeduction === undefined) {
      settings.data.enableWalletDeduction = true;
      requiresUpdate = true;
    }

    if (requiresUpdate) {
      await prisma.systemSetting.update({
        where: { id: 'GLOBAL' },
        data: { data: settings.data }
      });
    }

    return settings;
  }

  async updateSystemSettings(data) {
    // Merged over what is stored: the pages that save a part of the settings (the Settings page, AI
    // quotas, the referral reward) must not wipe each other's keys
    const current = await prisma.systemSetting.findUnique({ where: { id: 'GLOBAL' } });
    const merged = { ...(current?.data || {}), ...(data || {}) };
    return prisma.systemSetting.upsert({
      where: { id: 'GLOBAL' },
      update: { data: merged },
      create: { id: 'GLOBAL', data: merged }
    });
  }

  async calculateUnbilledUsage(tenantId) {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new Error('Tenant not found');

    const settings = await this.getSystemSettings();
    const config = settings.data;
    const utilityBaseCost = parseFloat(config.utilityBaseCost || 0.0107);
    const utilityMarkup = parseFloat(config.utilityMarkupPercent || 20) / 100;
    
    const marketingBaseCost = parseFloat(config.marketingBaseCost || 0.0501);
    const marketingMarkup = parseFloat(config.marketingMarkupPercent || 20) / 100;
    
    const authenticationBaseCost = parseFloat(config.authenticationBaseCost || 0.0107);
    const authenticationMarkup = parseFloat(config.authenticationMarkupPercent || 20) / 100;
    
    const serviceBaseCost = parseFloat(config.serviceBaseCost || 0.0150);
    const serviceMarkup = parseFloat(config.serviceMarkupPercent || 20) / 100;

    // We fetch current month usage as unbilled proxy
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const messageGroups = await prisma.messageLog.groupBy({
      by: ['messageType'],
      where: {
        tenantId,
        createdAt: { gte: startOfMonth },
        status: { in: ['SENT', 'DELIVERED', 'READ'] },
        // A QR number's keyword auto-replies are in the log for the statistics only: they are not billed
        messageType: { not: 'AUTO_REPLY' }
      },
      _count: {
        id: true
      }
    });

    const campaigns = await prisma.campaign.findMany({
      where: {
        tenantId,
        createdAt: { gte: startOfMonth }
      },
      include: {
        _count: { select: { targets: true } }
      }
    });

    const items = [];
    
    // Add Normal Messages grouped by Type
    for (const group of messageGroups) {
      const count = group._count.id;
      if (count > 0) {
        let baseCost = 0;
        let markup = 0;
        let name = '';
        
        if (group.messageType === 'OTP') {
          baseCost = count * authenticationBaseCost;
          markup = authenticationMarkup;
          name = 'رسائل توثيق / Authentication Messages';
        } else if (group.messageType === 'INTERACTIVE') {
          baseCost = count * utilityBaseCost;
          markup = utilityMarkup;
          name = 'رسائل تفاعلية / Utility Messages';
        } else {
          baseCost = count * serviceBaseCost;
          markup = serviceMarkup;
          name = 'رسائل خدمة / Service Messages';
        }
        
        const totalCost = baseCost + (baseCost * markup);
        items.push({
          id: `msg-${group.messageType}-${Date.now()}`,
          name: name,
          description: `رسائل خلال الشهر الحالي`,
          qty: count,
          rate: (totalCost / count).toFixed(4),
          total: totalCost.toFixed(2)
        });
      }
    }

    // Add Campaigns
    let campIdx = 1;
    for (const camp of campaigns) {
      const count = camp._count.targets;
      if (count > 0) {
        const baseCost = count * marketingBaseCost;
        const totalCost = baseCost + (baseCost * marketingMarkup);
        items.push({
          id: 'camp-' + camp.id,
          name: `حملة إعلانية / Campaign: ${camp.name}`,
          description: `إرسال إلى ${count} مستهدف`,
          qty: count,
          rate: (totalCost / count).toFixed(4),
          total: totalCost.toFixed(2)
        });
        campIdx++;
      }
    }

    // Add Base Subscription fee if needed, or leave it to Admin
    items.push({
      id: 'sub-' + Date.now(),
      name: `باقة الاشتراك / Subscription Plan`,
      description: `باقة ${tenant.plan}`,
      qty: 1,
      rate: '0.00', // Admin fills this
      total: '0.00'
    });

    return items;
  }

  async updateInvoiceStatus(id, status) {
    const validStatuses = ['PENDING', 'PAID', 'CANCELLED'];
    if (!validStatuses.includes(status)) throw new Error('Invalid status');

    const before = await prisma.invoice.findUnique({ where: { id }, select: { status: true } });
    const invoice = await prisma.invoice.update({
      where: { id },
      data: { status }
    });
    // An invited account's first paid invoice rewards whoever invited it
    if (status === 'PAID' && before?.status !== 'PAID') {
      await require('../billing/addon.service').onInvoicePaid(invoice);
      await require('../billing/referral.service').onInvoicePaid(invoice);
    }
    return invoice;
  }

  async resetTenantPassword(id, newPassword) {
    if (!newPassword || newPassword.length < 6) {
      throw new Error('Password must be at least 6 characters long');
    }
    const tenant = await prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new Error('Tenant not found');

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    await prisma.tenant.update({
      where: { id },
      data: { passwordHash }
    });

    return { message: 'Password updated successfully' };
  }
}

module.exports = new AdminService();
