const logger = require('../utils/logger');

// Every 2 minutes: asks the gateways about unpaid payment links whose notification never came
// (payments/payment.service sweep decides which links are due). One server process at a time (Redis lock).
class PaymentScheduler {
  constructor() {
    this.intervalId = null;
    this.isRunning = false;
    this.intervalMs = 2 * 60 * 1000;
  }

  start() {
    if (this.intervalId) return;
    logger.info('[PaymentScheduler] Payment link checks started (every 2 minutes)');
    this.intervalId = setInterval(() => this.runCheck(), this.intervalMs);
  }

  async runCheck() {
    if (this.isRunning) return;
    this.isRunning = true;
    const { redisClient } = require('../config/redis');
    try {
      if (redisClient.status === 'ready') {
        const locked = (await redisClient.set('lock:payment-links', `${process.pid}`, 'PX', this.intervalMs - 15 * 1000, 'NX')) === 'OK';
        if (!locked) return;
      }
      const { checked, changed } = await require('../modules/payments/payment.service').sweep();
      if (changed) logger.info(`[PaymentScheduler] ${checked} links checked, ${changed} changed`);
    } catch (err) {
      logger.error(`[PaymentScheduler] Check failed: ${err.message}`);
    } finally {
      this.isRunning = false;
    }
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}

module.exports = new PaymentScheduler();
