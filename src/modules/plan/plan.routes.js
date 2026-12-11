const express = require('express');
const planController = require('./plan.controller');
// The admin guard of admin.auth.js: an admin token opened with the current admin password
const { adminAuth } = require('../admin/admin.auth');

const router = express.Router();

router.get('/', planController.getAllPlans.bind(planController)); // Public API for landing page
router.put('/:id', adminAuth, planController.updatePlan.bind(planController)); // Admin only

module.exports = router;
