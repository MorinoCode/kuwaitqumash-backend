import fs from "fs";
import { Op } from "sequelize";
import sequelize from "../../config/database.js";
import Invoice from "./invoice.model.js";
import InvoiceItem from "./invoice-item.model.js";
import InvoicePayment from "./payment.model.js";
import InventoryItem from "../inventory/item.model.js";
import Customer from "../customers/customer.model.js";
import User from "../auth/user.model.js";
import Branch from "../store/branch.model.js";
import logger from "../../utils/logger.js";
import { generateInvoicePDF } from "../../utils/invoiceGenerator.js";
import {
  buildInvoiceEmailContent,
  getEmailStatus as getServiceEmailStatus,
  isEmailConfigured,
  isValidEmail,
  normalizeEmail,
  sendEmail,
} from "../../utils/email.service.js";

const loadInvoiceWithDetails = async (schema, invoiceId) => {
  const invoice = await Invoice.schema(schema).findByPk(invoiceId, {
    include: [
      { model: InvoiceItem.schema(schema), as: "items" },
      { model: InvoicePayment.schema(schema), as: "payments" },
      { model: Customer.schema(schema), as: "customer" },
      { model: User.schema(schema), as: "creator", attributes: ["id", "full_name"] },
    ],
  });
  if (!invoice) return null;

  const inventoryItemIds = (invoice.items || [])
    .map((item) => item.inventory_item_id)
    .filter((itemId) => itemId != null);

  const inventoryItems =
    inventoryItemIds.length > 0
      ? await InventoryItem.schema(schema).findAll({
          where: { id: { [Op.in]: inventoryItemIds } },
          attributes: [
            "id",
            "barcode",
            "rfid_tag",
            "quantity",
            "item_name_ar",
            "fabric_type",
            "pattern",
            "color",
          ],
        })
      : [];

  const inventoryMap = new Map(inventoryItems.map((item) => [item.id, item]));
  const itemsWithDetails = (invoice.items || []).map((item) => {
    const inventoryItem = inventoryMap.get(item.inventory_item_id);
    const json = typeof item.toJSON === "function" ? item.toJSON() : { ...item };
    return {
      ...json,
      barcode: json.barcode ?? inventoryItem?.barcode ?? null,
      quantity: json.quantity != null ? json.quantity : 1,
      inventoryItem,
    };
  });

  const branch = invoice.branch_id
    ? await Branch.schema(schema).findByPk(invoice.branch_id)
    : null;

  return { invoice, itemsWithDetails, branch };
};

const ensureInvoicePdfBuffer = async ({
  schema,
  invoice,
  itemsWithDetails,
  branch,
  tenant,
  existingBuffer = null,
}) => {
  if (existingBuffer && Buffer.isBuffer(existingBuffer)) {
    return existingBuffer;
  }

  let pdfPath = invoice.pdf_path;
  if (pdfPath) {
    try {
      await fs.promises.access(pdfPath, fs.constants.R_OK);
      return await fs.promises.readFile(pdfPath);
    } catch {
      pdfPath = null;
    }
  }

  let user = invoice.creator || null;
  if (!user && invoice.created_by) {
    try {
      user = await User.schema(schema).findByPk(invoice.created_by, {
        include: [{ model: sequelize.models.Branch.schema(schema), as: "branch" }],
      });
    } catch {
      user = { full_name: "Cashier", id: invoice.created_by };
    }
  }

  const branchName = branch?.name || "Main Branch";
  const storeSettings = {
    name: tenant?.name || "Store",
    phone: tenant?.phone || "",
    branchLocation: branch?.location,
    branchPhone: branch?.phone,
  };

  const pdfResult = await generateInvoicePDF(
    invoice,
    itemsWithDetails,
    invoice.customer,
    user || { full_name: "Cashier" },
    branchName,
    storeSettings,
    branch?.logo_url || null,
  );

  if (pdfResult?.localPath && typeof invoice.save === "function") {
    invoice.pdf_path = pdfResult.localPath;
    await invoice.save().catch(() => {});
  }

  if (pdfResult?.buffer) return pdfResult.buffer;
  if (pdfResult?.localPath) {
    return fs.promises.readFile(pdfResult.localPath);
  }
  return null;
};

/**
 * Non-blocking automatic invoice email dispatch after finalized sales
 * (and after Proforma -> Invoice conversion).
 * Never sends owner notification for Proforma quotes.
 */
export const dispatchAutoInvoiceEmails = async ({
  schema,
  invoiceId,
  invoice: providedInvoice = null,
  items: providedItems = null,
  customer: providedCustomer = null,
  branch: providedBranch = null,
  tenant,
  pdfBuffer: providedPdfBuffer = null,
}) => {
  if (!isEmailConfigured()) {
    logger.debug("Skipping auto-email invoice: email provider not configured", {
      component: "sales-email",
      invoiceId: invoiceId || providedInvoice?.id,
    });
    return { skipped: true, reason: "not_configured" };
  }

  let invoice = providedInvoice;
  let itemsWithDetails = providedItems;
  let branch = providedBranch;

  if (!invoice || !itemsWithDetails || !branch) {
    const loaded = await loadInvoiceWithDetails(
      schema,
      invoiceId || providedInvoice?.id,
    );
    if (!loaded) return { skipped: true, reason: "invoice_not_found" };
    invoice = invoice || loaded.invoice;
    itemsWithDetails = itemsWithDetails || loaded.itemsWithDetails;
    branch = branch || loaded.branch;
  }

  // Never auto-send emails for Proforma or Void
  if (invoice.status === "Proforma" || invoice.status === "Void") {
    return { skipped: true, reason: "non_finalized_status" };
  }

  const customer = providedCustomer || invoice.customer || null;
  const ownerEmail =
    branch?.email_invoice_to_store_enabled &&
    isValidEmail(branch?.email_invoice_to_store_address)
      ? normalizeEmail(branch.email_invoice_to_store_address)
      : null;
  const customerEmail =
    branch?.email_invoice_enabled && isValidEmail(customer?.email)
      ? normalizeEmail(customer.email)
      : null;

  if (!ownerEmail && !customerEmail) {
    return { skipped: true, reason: "no_auto_recipients" };
  }

  let pdfBuffer = providedPdfBuffer;
  try {
    pdfBuffer = await ensureInvoicePdfBuffer({
      schema,
      invoice,
      itemsWithDetails,
      branch,
      tenant,
      existingBuffer: pdfBuffer,
    });
  } catch (pdfErr) {
    logger.warn("Auto-email PDF generation failed; sending summary without PDF", {
      component: "sales-email",
      invoiceId: invoice.id,
      error: pdfErr?.message,
    });
  }

  const fileName = `invoice-${invoice.invoice_number}.pdf`;
  const attachments = pdfBuffer
    ? [{ filename: fileName, content: pdfBuffer, contentType: "application/pdf" }]
    : [];
  const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
  const results = [];

  if (ownerEmail) {
    try {
      const content = buildInvoiceEmailContent({
        invoice,
        items: itemsWithDetails,
        payments,
        customer,
        storeName: tenant?.name || "Store",
        branchName: branch?.name || "",
        recipientType: "owner",
      });
      const res = await sendEmail({
        to: ownerEmail,
        subject: content.subject,
        html: content.html,
        text: content.text,
        fromName: tenant?.name || "Qummash POS",
        attachments,
      });
      results.push({ recipientType: "owner", ok: true, to: ownerEmail, provider: res.provider });
    } catch (err) {
      logger.error("Failed to auto-email invoice to store owner", {
        component: "sales-email",
        invoiceId: invoice.id,
        branchId: invoice.branch_id,
        error: err?.message,
      });
      results.push({ recipientType: "owner", ok: false, error: err?.message });
    }
  }

  if (customerEmail) {
    try {
      const content = buildInvoiceEmailContent({
        invoice,
        items: itemsWithDetails,
        payments,
        customer,
        storeName: tenant?.name || "Store",
        branchName: branch?.name || "",
        recipientType: "customer",
      });
      const res = await sendEmail({
        to: customerEmail,
        subject: content.subject,
        html: content.html,
        text: content.text,
        fromName: tenant?.name || "Qummash POS",
        replyTo: ownerEmail || undefined,
        attachments,
      });
      results.push({
        recipientType: "customer",
        ok: true,
        to: customerEmail,
        provider: res.provider,
      });
    } catch (err) {
      logger.error("Failed to auto-email invoice to customer", {
        component: "sales-email",
        invoiceId: invoice.id,
        branchId: invoice.branch_id,
        error: err?.message,
      });
      results.push({ recipientType: "customer", ok: false, error: err?.message });
    }
  }

  return { skipped: false, results };
};

export const getEmailStatus = async (_req, res) => {
  const status = getServiceEmailStatus();
  return res.json({
    success: true,
    data: {
      configured: status.configured,
      provider: status.provider,
    },
  });
};

export const sendInvoiceEmail = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const invoiceId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: "Invalid invoice ID." });
    }

    const loaded = await loadInvoiceWithDetails(schema, invoiceId);
    if (!loaded) {
      return res.status(404).json({ message: "Invoice not found." });
    }

    const { invoice, itemsWithDetails, branch } = loaded;

    if (
      req.user.role !== "store_owner" &&
      Number(invoice.branch_id) !== Number(req.user.branch_id)
    ) {
      return res.status(403).json({ message: "Access denied to this invoice." });
    }

    if (invoice.status === "Void") {
      return res
        .status(400)
        .json({ message: "Cannot send a cancelled/void invoice by email." });
    }

    const requestedEmail = normalizeEmail(req.body?.email);
    const targetEmail = requestedEmail || normalizeEmail(invoice.customer?.email);
    if (!isValidEmail(targetEmail)) {
      return res.status(400).json({ message: "A valid email address is required." });
    }

    if (!isEmailConfigured()) {
      return res.status(503).json({
        code: "EMAIL_NOT_CONFIGURED",
        message:
          "Email service is not configured on the server yet. Please configure BREVO_API_KEY, RESEND_API_KEY, or SMTP settings.",
      });
    }

    const pdfBuffer = await ensureInvoicePdfBuffer({
      schema,
      invoice,
      itemsWithDetails,
      branch,
      tenant: req.tenant,
    });

    if (!pdfBuffer) {
      return res.status(500).json({
        message: "PDF generation failed. Please try again.",
      });
    }

    const isOwnerTarget =
      branch?.email_invoice_to_store_address &&
      normalizeEmail(branch.email_invoice_to_store_address) === targetEmail;

    const content = buildInvoiceEmailContent({
      invoice,
      items: itemsWithDetails,
      payments: Array.isArray(invoice.payments) ? invoice.payments : [],
      customer: invoice.customer,
      storeName: req.tenant.name,
      branchName: branch?.name || "",
      recipientType: isOwnerTarget ? "owner" : "customer",
    });

    const result = await sendEmail({
      to: targetEmail,
      subject: content.subject,
      html: content.html,
      text: content.text,
      fromName: req.tenant.name || "Qummash POS",
      replyTo: branch?.email_invoice_to_store_address || undefined,
      attachments: [
        {
          filename: `invoice-${invoice.invoice_number}.pdf`,
          content: pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });

    let customerEmailSaved = false;
    const shouldSaveToCustomer =
      Boolean(req.body?.save_to_customer) ||
      (Boolean(requestedEmail) &&
        invoice.customer &&
        !invoice.customer.email &&
        !isOwnerTarget);

    if (shouldSaveToCustomer && invoice.customer && typeof invoice.customer.update === "function") {
      try {
        await invoice.customer.update({ email: targetEmail });
        customerEmailSaved = true;
      } catch (saveErr) {
        logger.warn("Failed to save customer email after manual send", {
          component: "sales-email",
          customerId: invoice.customer.id,
          error: saveErr?.message,
        });
      }
    }

    return res.json({
      success: true,
      message: "Invoice sent via email successfully.",
      data: {
        to: targetEmail,
        provider: result.provider,
        messageId: result.messageId || null,
        customer_email_saved: customerEmailSaved,
      },
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        code: error.code || undefined,
        message: error.message,
      });
    }
    logger.error("Send Invoice Email Error", {
      component: "sales-email",
      error: error?.message,
      stack: error?.stack,
      invoiceId: req?.params?.id,
    });
    return res.status(500).json({
      message: "Failed to send invoice email. Please check email provider configuration and try again.",
    });
  }
};
