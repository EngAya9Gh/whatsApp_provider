const logger = require('../utils/logger');

// Every minute: the connected stores' messages whose time came (abandoned cart reminders, review requests;
// modules/stores runDueJobs). One server process at a time (Redis lock).
class StoreScheduler {
  constructor() {
    this.intervalId = null;
    this.isRunning = false;
    this.intervalMs = 60 * 1000;
  }

  start() {
    if (this.intervalId) return;
    logger.info('[StoreScheduler] Store messages started (every minute)');
    this.intervalId = setInterval(() => this.runCheck(), this.intervalMs);
  }

  async runCheck() {
    if (this.isRunning) return;
    this.isRunning = true;
    const { redisClient } = require('../config/redis');
    try {
      if (redisClient.status === 'ready') {
        const locked = (await redisClient.set('lock:store-jobs', `${process.pid}`, 'PX', this.intervalMs - 10 * 1000, 'NX')) === 'OK';
        if (!locked) return;
      }
      const { due, sent } = await require('../modules/stores/store.service').runDueJobs();
      if (due) logger.info(`[StoreScheduler] ${due} due, ${sent} sent`);
    } catch (err) {
      logger.error(`[StoreScheduler] Run failed: ${err.message}`);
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

module.exports = new StoreScheduler();
