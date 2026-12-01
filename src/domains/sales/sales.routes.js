import express from 'express';
import * as salesController from './sales.controller.js';
import { resolveTenant } from '../../middlewares/tenant.middleware.js';
import { protect } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  createSaleBody,
  recordInvoicePaymentBody,
  convertProformaBody,
  sendInvoiceEmailBody,
} from '../../validations/sales.schemas.js';

const router = express.Router();

router.use(resolveTenant);
router.use(protect);

router.post('/create', validate(createSaleBody), salesController.createSale);

router.get('/email-status', salesController.getEmailStatus);
router.get('/invoices', salesController.getInvoices);
router.get('/invoices/:id/pdf', salesController.getInvoicePDF);
router.get('/invoices/:id/b2b-export', salesController.exportInvoiceB2B);
router.post('/invoices/:id/payments', validate(recordInvoicePaymentBody), salesController.recordInvoicePayment);
router.post('/invoices/:id/convert-proforma', validate(convertProformaBody), salesController.convertProformaToInvoice);
router.post('/invoices/:id/void', salesController.voidProformaInvoice);
router.post('/invoices/:id/send-whatsapp', salesController.sendInvoiceWhatsApp);
router.post('/invoices/:id/send-email', validate(sendInvoiceEmailBody), salesController.sendInvoiceEmail);
router.get('/report/excel', salesController.downloadSalesExcel);
router.get('/:id', salesController.getInvoiceById);

export default router;
