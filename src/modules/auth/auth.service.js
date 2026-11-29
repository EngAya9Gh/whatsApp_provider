const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../../config/env');
const entitlementService = require('../../services/entitlement.service');
const subUserService = require('../subuser/subuser.service');
const { signupAccess } = require('../../config/features');

const prisma = require('../../config/prisma');

class AuthService {
  async register(data) {
    const existingTenant = await prisma.tenant.findUnique({
      where: { email: data.email }
    });

    if (existingTenant) {
      throw { status: 400, message: 'Email already registered' };
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(data.password, salt);

    // Look up the requested plan in the DB
    const planCode = data.plan || 'FREE';
    const planSetting = await prisma.planSetting.findUnique({
      where: { planCode }
    });
    
    // Default fallback if not found in DB
    const limit = planSetting ? planSetting.limit : 10;

    // A new account can try the product right away: the features chosen in the admin console
    // (Settings › New accounts; everything when not set) are opened on top of its plan
    const settings = await prisma.systemSetting.findUnique({ where: { id: 'GLOBAL' } }).catch(() => null);
    const access = signupAccess(planSetting?.featureFlags, settings?.data);

    const tenant = await prisma.tenant.create({
      data: {
        name: data.name,
        email: data.email,
        passwordHash,
        companyName: data.companyName,
        plan: planCode,
        monthlyLimit: limit,
        metaEnabled: access.metaEnabled,
        ...(Object.keys(access.customFeatures).length ? { customFeatures: access.customFeatures } : {})
      }
    });
    // Signed up through an invite link: the inviter is rewarded when this account's first invoice is paid
    if (data.referralCode) await require('../billing/referral.service').recordSignup(tenant.id, data.referralCode);

    return {
      id: tenant.id,
      name: tenant.name,
      email: tenant.email,
      companyName: tenant.companyName
    };
  }

  async login(email, password) {
    const tenant = await prisma.tenant.findUnique({
      where: { email }
    });

    if (!tenant) {
      throw { status: 401, message: 'Invalid credentials' };
    }

    const isMatch = await bcrypt.compare(password, tenant.passwordHash);
    if (!isMatch) {
      throw { status: 401, message: 'Invalid credentials' };
    }

    const payload = {
      tenantId: tenant.id,
      email: tenant.email
    };

    const token = jwt.sign(payload, config.jwt.secret, {
      expiresIn: config.jwt.expiresIn
    });

    const allowedFeatures = await entitlementService.getTenantFeatures(tenant.id);

    return {
      token,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        email: tenant.email,
        companyName: tenant.companyName,
        customFeatures: tenant.customFeatures,
        sessionStatus: tenant.sessionStatus,
        plan: tenant.plan,
        metaEnabled: tenant.metaEnabled,
        allowedFeatures
      }
    };
  }

  async updateProfile(tenantId, data) {
    const existing = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!existing) throw { status: 404, message: 'Tenant not found' };

    const currentFeatures = (typeof existing.customFeatures === 'object' && existing.customFeatures !== null)
      ? existing.customFeatures
      : {};

    const updatedFeatures = {
      ...currentFeatures,
      companyDetails: {
        vatNumber: data.vatNumber !== undefined ? data.vatNumber : (currentFeatures.companyDetails?.vatNumber || ''),
        crn: data.crn !== undefined ? data.crn : (currentFeatures.companyDetails?.crn || ''),
        street: data.street !== undefined ? data.street : (currentFeatures.companyDetails?.street || ''),
        district: data.district !== undefined ? data.district : (currentFeatures.companyDetails?.district || ''),
        city: data.city !== undefined ? data.city : (currentFeatures.companyDetails?.city || ''),
        country: data.country !== undefined ? data.country : (currentFeatures.companyDetails?.country || ''),
        buildingNo: data.buildingNo !== undefined ? data.buildingNo : (currentFeatures.companyDetails?.buildingNo || ''),
        postalCode: data.postalCode !== undefined ? data.postalCode : (currentFeatures.companyDetails?.postalCode || '')
      },
      ticketSettings: {
        // Keys this form does not send (reopenHours, ratingEnabled…) are kept
        ...(currentFeatures.ticketSettings || {}),
        ratingMessageText: data.ratingMessageText !== undefined ? data.ratingMessageText : (data.ticketSettings?.ratingMessageText !== undefined ? data.ticketSettings.ratingMessageText : (currentFeatures.ticketSettings?.ratingMessageText || 'تم إغلاق التذكرة الخاصة بك. نأمل أن نكون قد وفقنا في خدمتك! يرجى تقييم الخدمة من 1 إلى 5 (حيث 5 هو الأفضل).')),
        ratingType: data.ratingType !== undefined ? data.ratingType : (data.ticketSettings?.ratingType !== undefined ? data.ticketSettings.ratingType : (currentFeatures.ticketSettings?.ratingType || 'LIST_5_STARS')),
        autoCreateTickets: data.autoCreateTickets !== undefined ? Boolean(data.autoCreateTickets) : (data.ticketSettings?.autoCreateTickets !== undefined ? Boolean(data.ticketSettings.autoCreateTickets) : (currentFeatures.ticketSettings?.autoCreateTickets !== false)),
        autoCloseEnabled: data.autoCloseEnabled !== undefined ? Boolean(data.autoCloseEnabled) : (data.ticketSettings?.autoCloseEnabled !== undefined ? Boolean(data.ticketSettings.autoCloseEnabled) : (currentFeatures.ticketSettings?.autoCloseEnabled !== false)),
        autoCloseHours: data.autoCloseHours !== undefined ? Number(data.autoCloseHours) : (data.ticketSettings?.autoCloseHours !== undefined ? Number(data.ticketSettings.autoCloseHours) : (Number(currentFeatures.ticketSettings?.autoCloseHours) || 24))
      },
      aiSettings: {
        geminiKey: data.geminiKey !== undefined ? data.geminiKey : (data.aiSettings?.geminiKey !== undefined ? data.aiSettings.geminiKey : currentFeatures.aiSettings?.geminiKey)
      }
    };

    const updateData = {
      companyName: data.companyName !== undefined ? data.companyName : existing.companyName,
      customFeatures: updatedFeatures
    };

    // The account name shown in the sidebar (separate from the company name used on invoices)
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw { status: 400, message: 'Account name cannot be empty' };
      if (name.length > 80) throw { status: 400, message: 'Account name is too long (max 80 characters)' };
      updateData.name = name;
    }

    if (data.webhookUrl !== undefined) {
      updateData.webhookUrl = data.webhookUrl;
    }
    if (data.crmBaseUrl !== undefined) {
      updateData.crmBaseUrl = data.crmBaseUrl;
    }
    if (data.crmApiToken !== undefined) {
      updateData.crmApiToken = data.crmApiToken;
    }
    if (data.webhookEvents !== undefined) {
      try {
        updateData.webhookEvents = typeof data.webhookEvents === 'string' 
          ? JSON.parse(data.webhookEvents) 
          : data.webhookEvents;
      } catch (e) {
        updateData.webhookEvents = data.webhookEvents;
      }
    }

    if (data.password) {
      const bcrypt = require('bcryptjs');
      updateData.passwordHash = await bcrypt.hash(data.password, 10);
    }

    const updatedTenant = await prisma.tenant.update({
      where: { id: tenantId },
      data: updateData
    });

    return updatedTenant;
  }

  /**
   * تسجيل دخول مستخدم فرعي (Sub-User)
   * يُنشئ JWT يحمل isSubUser: true + subUserId + tenantId + channelId
   */
  async subLogin(email, password) {
    const result = await subUserService.login(email, password);

    const payload = {
      tenantId:  result.tenant.id,
      subUserId: result.subUser.id,
      email:     result.subUser.email,
      role:      result.subUser.role,
      channelId: result.subUser.channelId,
      isSubUser: true,
    };

    const token = jwt.sign(payload, config.jwt.secret, {
      expiresIn: config.jwt.expiresIn
    });

    return {
      token,
      subUser:  result.subUser,
      tenant:   result.tenant,
    };
  }
}

module.exports = new AuthService();
