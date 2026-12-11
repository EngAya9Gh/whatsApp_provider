const express = require('express');
const cors = require('cors');
const logger = require('./utils/logger');

const app = express();

// Website chat widget: its public API is called from any website, so it has its own CORS and body limit
app.use('/api/v1/webchat', require('./modules/webchat/webchat.public.routes'));

// Middleware
app.use(cors({ origin: ['http://localhost:5173', 'http://localhost:5174'], credentials: true }));
// Keep the exact bytes of Meta webhooks: their HMAC signature is computed over the raw body
app.use(express.json({ verify: require('./middleware/rawBody').captureWebhookRawBody }));
app.use(express.urlencoded({ extended: true }));

// Basic Request Logging
app.use((req, res, next) => {
  logger.info(`${req.method} ${req.url}`);
  next();
});

// Serve uploaded files statically
const path = require('path');
// Static Files
app.use('/api/uploads', express.static(path.join(__dirname, '../uploads')));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Routes
const authRoutes = require('./modules/auth/auth.routes');
const apiKeyRoutes = require('./modules/apiKey/apiKey.routes');
const whatsappRoutes = require('./modules/whatsapp/whatsapp.routes');
const otpRoutes = require('./modules/otp/otp.routes');
const billingRoutes = require('./modules/billing/billing.routes');
const logsRoutes = require('./modules/logs/logs.routes');
const adminRoutes = require('./modules/admin/admin.routes');
const messageRoutes = require('./modules/message/message.routes');
const templateRoutes = require('./modules/template/template.routes');
const campaignRoutes = require('./modules/campaign/campaign.routes');
const invoiceRoutes = require('./modules/invoice/invoice.routes');
const planRoutes = require('./modules/plan/plan.routes');
const chatbotRoutes = require('./modules/chatbot/chatbot.routes');
const metaRoutes = require('./modules/meta/meta.routes');
const chatRoutes = require('./modules/chat/chat.routes');
const dashboardRoutes = require('./modules/dashboard/dashboard.routes');
const subUserRoutes = require('./modules/subuser/subuser.routes');
const contactRoutes = require('./modules/contacts/contact.routes');
const ticketsRoutes = require('./modules/tickets/tickets.routes');
const workforceRoutes = require('./modules/workforce/workforce.routes');
const analyticsRoutes = require('./modules/analytics/analytics.routes');
const flowRoutes = require('./modules/flows/flow.routes');
const aiRoutes = require('./modules/ai/ai.routes');
const teamChatRoutes = require('./modules/team-chat/team-chat.routes');

app.use('/api/auth', authRoutes);
app.use('/api/keys', apiKeyRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/v1/otp', otpRoutes);
app.use('/api/v1/message', messageRoutes);
app.use('/api/v1/templates', templateRoutes);
app.use('/api/v1/campaigns', campaignRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/logs', logsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/plans', planRoutes);
app.use('/api/v1/chatbot', chatbotRoutes);
app.use('/api/v1/meta', metaRoutes);
app.use('/api/v1/chat', chatRoutes);
app.use('/api/v1/tickets', ticketsRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/sub-users', subUserRoutes);
app.use('/api/v1/subusers', subUserRoutes);
app.use('/api/v1/sub-users', subUserRoutes);
app.use('/api/contacts', contactRoutes);
app.use('/api/v1/workforce', workforceRoutes);
app.use('/api/v1/analytics', analyticsRoutes);
app.use('/api/v1/flows', flowRoutes);
app.use('/api/v1/ai', aiRoutes);
app.use('/api/v1/team-chat', teamChatRoutes);
app.use('/api/v1/tasks', require('./modules/tasks/tasks.routes'));
app.use('/api/v1/channels', require('./modules/channels/channels.routes'));
app.use('/api/v1/webchat', require('./modules/webchat/webchat.routes'));
app.use('/api/v1/api-channels', require('./modules/apichannel/apichannel.routes'));
app.use('/api/v1/social', require('./modules/social/social.routes'));
app.use('/api/v1/tiktok', require('./modules/tiktok/tiktok.routes'));
app.use('/api/v1/integrations/google', require('./modules/integrations/google.routes'));
// Online stores: Salla's notifications (signed, no login) and the dashboard's store pages
app.use('/api/v1/integrations/salla', require('./modules/stores/salla/salla.webhook'));
app.use('/api/v1/stores', require('./modules/stores/stores.routes'));
app.use('/api/v1/payments', require('./modules/payments/payment.routes'));
// Signed webhooks for the account's own systems and partners (message.received, conversation.*)
app.use('/api/v1/webhooks', require('./modules/webhooks/webhooks.routes'));

// The public API reference: /api/docs (interactive page) and /api/openapi.json
app.use('/api', require('./docs/docs.routes'));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Secure System Logs Endpoint (Basic Auth)
app.get('/api/system/logs', (req, res) => {
  const b64auth = (req.headers.authorization || '').split(' ')[1] || '';
  const [login, password] = Buffer.from(b64auth, 'base64').toString().split(':');

  const USERNAME = process.env.LOGS_USER || 'admin';
  const PASSWORD = process.env.LOGS_PASS || 'wakeel_2026';

  if (login && password && login === USERNAME && password === PASSWORD) {
    const path = require('path');
    const os = require('os');
    const { exec } = require('child_process');
    
    let logPath;
    let logTitle = req.query.type || 'out';
    
    if (req.query.type === 'pm2') {
      logPath = path.join(os.homedir(), '.pm2', 'pm2.log');
    } else {
      const logType = req.query.type === 'error' ? 'error' : 'out';
      logTitle = logType;
      logPath = path.join(os.homedir(), '.pm2', 'logs', `whatsapp-api-${logType}.log`);
    }
    
    exec(`tail -n 1500 "${logPath}"`, (err, stdout, stderr) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (err) return res.send(`Error reading log file at ${logPath}: ${err.message}`);
      
      const header = `=== Showing ${logTitle.toUpperCase()} Logs (Last 1500 lines) ===\n(Use ?type=error, ?type=out, or ?type=pm2 in the URL to switch)\n\n`;
      res.send(header + (stdout || "Log is empty."));
    });
  } else {
    res.set('WWW-Authenticate', 'Basic realm="Wakeel System Logs"');
    res.status(401).send('Authentication required. Please enter username and password.');
  }
});

//

// Error handling middleware (should be last)
app.use((err, req, res, next) => {
  // Handle plain objects (e.g. from Meta API errors passed via throw)
  if (err && typeof err === 'object' && !(err instanceof Error)) {
    const status = err.status || err.code || 400;
    const message = err.message || (err.error && err.error.message) || JSON.stringify(err);
    // Meta's numeric error code (e.g. 131030) lets the dashboard explain the failure in plain words
    const metaCode = err.metaCode ?? (typeof err.error?.code === 'number' ? err.error.code : undefined);
    const metaSubcode = err.metaSubcode ?? (typeof err.error?.error_subcode === 'number' ? err.error.error_subcode : undefined);
    logger.error(err, '[API Error]');
    return res.status(typeof status === 'number' ? status : 400).json({
      error: {
        message,
        // e.g. COLUMNS_MISSING, INSUFFICIENT_BALANCE: lets the dashboard explain the problem in plain words
        ...(typeof err.code === 'string' && /^[A-Z0-9_]{3,40}$/.test(err.code) && { code: err.code }),
        ...(metaCode !== undefined && { metaCode }),
        ...(metaSubcode !== undefined && { metaSubcode })
      }
    });
  }
  logger.error(err, 'Unhandled Error');
  res.status(err?.status || 500).json({
    error: {
      message: err?.message || 'Internal Server Error',
      // AI failures carry a code (AI_BUSY, AI_KEY_INVALID…) so the dashboard can explain them in plain words
      ...(typeof err?.code === 'string' && err.code.startsWith('AI_') && { code: err.code }),
      ...(process.env.NODE_ENV === 'development' && { stack: err?.stack })
    }
  });
});

module.exports = app;
