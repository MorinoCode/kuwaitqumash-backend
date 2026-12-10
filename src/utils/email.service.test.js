import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidEmail,
  normalizeEmail,
  resolveEmailProvider,
  getEmailStatus,
  sendEmail,
  buildInvoiceEmailContent,
  getMockOutbox,
  clearMockOutbox,
  verifyEmailTransport,
} from "./email.service.js";

test("isValidEmail validates emails and blocks header injection", () => {
  assert.equal(isValidEmail("Owner@Store.KW"), true);
  assert.equal(isValidEmail("customer+vip@example.com"), true);
  assert.equal(isValidEmail("bad-email"), false);
  assert.equal(isValidEmail("a@b\r\nBcc:evil@x.com"), false);
  assert.equal(isValidEmail(""), false);
  assert.equal(normalizeEmail("  Owner@Store.KW "), "owner@store.kw");
});

test("resolveEmailProvider auto-detects brevo, resend, smtp and respects explicit provider", () => {
  assert.equal(resolveEmailProvider({ BREVO_API_KEY: "xkeysib-123" }), "brevo");
  assert.equal(resolveEmailProvider({ RESEND_API_KEY: "re_123" }), "resend");
  assert.equal(resolveEmailProvider({ SMTP_HOST: "smtp.gmail.com" }), "smtp");
  assert.equal(resolveEmailProvider({}), null);
  assert.equal(
    resolveEmailProvider({ EMAIL_PROVIDER: "mock", NODE_ENV: "development" }),
    "mock",
  );
  assert.equal(
    resolveEmailProvider({ EMAIL_PROVIDER: "mock", NODE_ENV: "production" }),
    null,
  );
});

test("getEmailStatus checks required credentials per provider", () => {
  assert.equal(
    getEmailStatus({ BREVO_API_KEY: "x", EMAIL_FROM_ADDRESS: "sales@shop.kw" }).configured,
    true,
  );
  assert.equal(getEmailStatus({ BREVO_API_KEY: "x" }).configured, false);
  assert.equal(
    getEmailStatus({
      SMTP_HOST: "smtp.gmail.com",
      SMTP_USER: "shop@gmail.com",
      SMTP_PASS: "app-pass",
    }).configured,
    true,
  );
});

test("sendEmail dispatches Brevo HTTP API payload with Base64 PDF attachment", async () => {
  let captured = null;
  const mockHttp = {
    async post(url, body, config) {
      captured = { url, body, config };
      return { data: { messageId: "<brevo-msg-1>" } };
    },
  };

  const result = await sendEmail(
    {
      to: "owner@store.kw",
      subject: "Invoice INV-1-1",
      html: "<p>Hello</p>",
      text: "Hello",
      fromName: "Al-Noor Textiles",
      attachments: [{ filename: "invoice.pdf", content: Buffer.from("%PDF-1.4") }],
    },
    {
      env: {
        BREVO_API_KEY: "xkeysib-test-key",
        EMAIL_FROM_ADDRESS: "invoices@store.kw",
      },
      httpClient: mockHttp,
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.provider, "brevo");
  assert.equal(result.messageId, "<brevo-msg-1>");
  assert.equal(captured.url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(captured.config.headers["api-key"], "xkeysib-test-key");
  assert.equal(captured.body.sender.email, "invoices@store.kw");
  assert.equal(captured.body.to[0].email, "owner@store.kw");
  assert.equal(captured.body.attachment[0].name, "invoice.pdf");
  assert.equal(
    Buffer.from(captured.body.attachment[0].content, "base64").toString(),
    "%PDF-1.4",
  );
});

test("sendEmail dispatches Resend HTTP API payload", async () => {
  let captured = null;
  const mockHttp = {
    async post(url, body, config) {
      captured = { url, body, config };
      return { data: { id: "re_msg_99" } };
    },
  };

  const result = await sendEmail(
    {
      to: "client@example.com",
      subject: "Proforma PRF-1-5",
      html: "<p>Quote</p>",
      text: "Quote",
    },
    {
      env: {
        RESEND_API_KEY: "re_test_key",
        EMAIL_FROM_ADDRESS: "sales@store.kw",
      },
      httpClient: mockHttp,
    },
  );

  assert.equal(result.provider, "resend");
  assert.equal(result.messageId, "re_msg_99");
  assert.equal(captured.url, "https://api.resend.com/emails");
  assert.equal(captured.config.headers.Authorization, "Bearer re_test_key");
});

test("sendEmail dispatches mock outbox in non-production and rejects unconfigured", async () => {
  clearMockOutbox();
  const res = await sendEmail(
    { to: "buyer@example.com", subject: "Test", html: "<p>Hi</p>", text: "Hi" },
    { env: { EMAIL_PROVIDER: "mock", NODE_ENV: "test" } },
  );
  assert.equal(res.provider, "mock");
  assert.equal(getMockOutbox().length, 1);

  await assert.rejects(
    () =>
      sendEmail(
        { to: "buyer@example.com", subject: "Test", html: "<p>Hi</p>", text: "Hi" },
        { env: {} },
      ),
    (err) => err.code === "EMAIL_NOT_CONFIGURED" && err.statusCode === 503,
  );
});

test("buildInvoiceEmailContent renders Arabic RTL HTML and escapes untrusted input", () => {
  const { subject, html } = buildInvoiceEmailContent({
    invoice: {
      invoice_number: "PRF-1-42",
      status: "Proforma",
      total_amount: 45.5,
    },
    items: [
      {
        item_name: "Cotton Floral",
        fabric_type: "Cotton",
        color: "White",
        meters: 10,
        quantity: 1,
        total_price: 45.5,
      },
    ],
    customer: { full_name: "<script>alert(1)</script>", phone: "99887766" },
    storeName: "Al-Bayan Fabrics",
    branchName: "Salmiya",
    recipientType: "customer",
  });

  assert.match(subject, /عرض سعر/);
  assert.match(html, /PRF-1-42/);
  assert.match(html, /45\.500 KWD/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("sendEmail retries transient 429/503 responses and sanitizes sender display names", async () => {
  let calls = 0;
  let capturedFrom = null;
  const mockHttp = {
    async post(_url, body) {
      calls += 1;
      capturedFrom = body.from;
      if (calls < 2) {
        const err = new Error("Rate limited");
        err.response = { status: 429, data: { message: "Too many requests" } };
        throw err;
      }
      return { data: { id: "re_retried_1" } };
    },
  };

  const result = await sendEmail(
    {
      to: "client@example.com",
      subject: "Invoice",
      html: "<p>OK</p>",
      text: "OK",
      fromName: 'Al-Noor "Fabrics" <Kuwait>',
    },
    {
      env: {
        RESEND_API_KEY: "re_key",
        EMAIL_FROM_ADDRESS: "invoices@qummash.kw",
        EMAIL_MAX_RETRIES: "2",
      },
      httpClient: mockHttp,
      sleep: async () => {},
    },
  );

  assert.equal(calls, 2);
  assert.equal(result.messageId, "re_retried_1");
  assert.equal(capturedFrom, "Al-Noor Fabrics Kuwait <invoices@qummash.kw>");
});

test("sendEmail fails fast on permanent 401/422 errors and surfaces sanitized provider metadata", async () => {
  let calls = 0;
  const mockHttp = {
    async post() {
      calls += 1;
      const err = new Error("Request failed");
      err.response = { status: 401, data: { message: "Key not enabled" } };
      throw err;
    },
  };

  await assert.rejects(
    () =>
      sendEmail(
        { to: "client@example.com", subject: "Test", html: "<p>Hi</p>", text: "Hi" },
        {
          env: {
            BREVO_API_KEY: "xkeysib-bad",
            EMAIL_FROM_ADDRESS: "invoices@qummash.kw",
            EMAIL_MAX_RETRIES: "2",
          },
          httpClient: mockHttp,
          sleep: async () => {},
        },
      ),
    (err) =>
      err.provider === "brevo" &&
      err.providerStatus === 401 &&
      err.statusCode === 502 &&
      err.message.includes("Key not enabled"),
  );
  assert.equal(calls, 1);
});

test("verifyEmailTransport verifies SMTP connectivity and reports missing config issues", async () => {
  const missingRes = await verifyEmailTransport({ BREVO_API_KEY: "xkeysib-1" });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.configured, false);
  assert.ok(missingRes.issues.includes("Missing or invalid EMAIL_FROM_ADDRESS"));

  let verified = false;
  const okSmtp = await verifyEmailTransport(
    {
      SMTP_HOST: "smtp.example.com",
      SMTP_USER: "pos@example.com",
      SMTP_PASS: "secret",
    },
    {
      createSmtpTransport: () => ({
        async verify() {
          verified = true;
          return true;
        },
      }),
    },
  );
  assert.equal(verified, true);
  assert.equal(okSmtp.ok, true);
  assert.equal(okSmtp.provider, "smtp");
});
