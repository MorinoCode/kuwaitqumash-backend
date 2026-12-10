import test from "node:test";
import assert from "node:assert/strict";
import {
  dispatchAutoInvoiceEmails,
  getEmailStatus,
} from "./salesEmail.controller.js";
import { clearMockOutbox, getMockOutbox } from "../../utils/email.service.js";

test("getEmailStatus returns provider status JSON", async () => {
  const prevProvider = process.env.EMAIL_PROVIDER;
  const prevEnv = process.env.NODE_ENV;
  process.env.EMAIL_PROVIDER = "mock";
  process.env.NODE_ENV = "test";
  try {
    let payload = null;
    const res = {
      json(body) {
        payload = body;
      },
    };
    await getEmailStatus({}, res);
    assert.equal(payload.success, true);
    assert.equal(payload.data.configured, true);
    assert.equal(payload.data.provider, "mock");
  } finally {
    if (prevProvider === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = prevProvider;
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
});

test("dispatchAutoInvoiceEmails sends owner and customer copies for finalized sales but skips Proforma", async () => {
  const prevProvider = process.env.EMAIL_PROVIDER;
  const prevEnv = process.env.NODE_ENV;
  process.env.EMAIL_PROVIDER = "mock";
  process.env.NODE_ENV = "test";
  clearMockOutbox();

  try {
    const proformaRes = await dispatchAutoInvoiceEmails({
      schema: "tenant_test",
      invoice: {
        id: 1,
        invoice_number: "PRF-1-1",
        status: "Proforma",
        total_amount: 50,
        payments: [],
      },
      items: [],
      customer: { full_name: "Ali", phone: "99112233", email: "ali@example.com" },
      branch: {
        id: 1,
        name: "Salmiya",
        email_invoice_enabled: true,
        email_invoice_to_store_enabled: true,
        email_invoice_to_store_address: "owner@store.kw",
      },
      tenant: { name: "Al-Noor Fabrics" },
      pdfBuffer: Buffer.from("%PDF-1.4"),
    });
    assert.equal(proformaRes.skipped, true);
    assert.equal(getMockOutbox().length, 0);

    const paidRes = await dispatchAutoInvoiceEmails({
      schema: "tenant_test",
      invoice: {
        id: 2,
        invoice_number: "INV-1-2",
        status: "Paid",
        total_amount: 75,
        payments: [{ method: "K-Net", amount: 75 }],
      },
      items: [
        {
          item_name: "Silk Plain",
          fabric_type: "Silk",
          color: "Navy",
          meters: 5,
          quantity: 1,
          total_price: 75,
        },
      ],
      customer: { full_name: "Ali", phone: "99112233", email: "ali@example.com" },
      branch: {
        id: 1,
        name: "Salmiya",
        email_invoice_enabled: true,
        email_invoice_to_store_enabled: true,
        email_invoice_to_store_address: "owner@store.kw",
      },
      tenant: { name: "Al-Noor Fabrics" },
      pdfBuffer: Buffer.from("%PDF-1.4"),
    });

    assert.equal(paidRes.skipped, false);
    assert.equal(paidRes.results.length, 2);
    const outbox = getMockOutbox();
    assert.equal(outbox.length, 2);
    assert.equal(outbox[0].to, "owner@store.kw");
    assert.equal(outbox[1].to, "ali@example.com");
    assert.equal(outbox[0].attachments[0].filename, "invoice-INV-1-2.pdf");
  } finally {
    clearMockOutbox();
    if (prevProvider === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = prevProvider;
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
});
