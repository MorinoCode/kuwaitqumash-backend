import express from 'express';
import * as customerController from './customer.controller.js';
import * as customerTagsController from './customer-tags.controller.js';
import * as customerImportController from './customer-import.controller.js';
import { resolveTenant } from '../../middlewares/tenant.middleware.js';
import { protect } from '../../middlewares/auth.middleware.js';
import { restrictTo } from '../../middlewares/role.middleware.js';
import { customerImportRateLimit } from '../../middlewares/rateLimit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  createCustomerBody,
  updateCustomerBody,
  createCustomerTagBody,
  updateCustomerTagBody,
  checkImportDuplicatesBody,
  importCustomersBody,
} from '../../validations/customer.schemas.js';

const router = express.Router();

router.use(resolveTenant);
router.use(protect);

// Customer Tags (mounted BEFORE /:id so Express never matches /tags as an id)
router.get(
  '/tags',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  customerTagsController.getCustomerTags,
);
router.post(
  '/tags',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  validate(createCustomerTagBody),
  customerTagsController.createCustomerTag,
);
router.put(
  '/tags/:tagId',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  validate(updateCustomerTagBody),
  customerTagsController.updateCustomerTag,
);
router.delete(
  '/tags/:tagId',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  customerTagsController.deleteCustomerTag,
);

// Bulk Contact Import (VCF / CSV) — mounted BEFORE /:id
router.post(
  '/import/check-duplicates',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  validate(checkImportDuplicatesBody),
  customerImportController.checkImportDuplicates,
);
router.post(
  '/import',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  customerImportRateLimit,
  validate(importCustomersBody),
  customerImportController.importCustomers,
);

router.get('/', customerController.getCustomers);
router.get('/:id', customerController.getCustomerById);
router.get('/:id/history', customerController.getCustomerHistory);
router.get('/:id/analytics', customerController.getCustomerAnalytics);

router.post('/',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  (req, res, next) => {

    const body = { ...req.body };
    if (body.branch_id) body.branch_id = parseInt(body.branch_id, 10) || null;
    if (body.address === '') body.address = null;
    if (body.notes === '') body.notes = null;
    req.body = body;
    validate(createCustomerBody)(req, res, next);
  },
  customerController.createCustomer
);

router.put('/:id',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  validate(updateCustomerBody),
  customerController.updateCustomer
);

router.delete('/:id',
  restrictTo('store_owner', 'branch_manager', 'sales_man'),
  customerController.deleteCustomer
);

export default router;
