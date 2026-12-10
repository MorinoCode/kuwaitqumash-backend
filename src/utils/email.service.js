import crypto from "crypto";
import axios from "axios";
import nodemailer from "nodemailer";
import logger from "./logger.js";
import {
  resolveArabicInvoiceItemName,
  toArabicPaymentMethod,
} from "./arabicInvoiceLocalization.js";

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/;
const HEADER_INJECTION_RE = /[\r\n]/;
const EMAIL_HTTP_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 2;
const MAX_MOCK_OUTBOX = 50;
const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_NET_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
]);
const TRANSIENT_SMTP_CODES = new Set([421, 450, 451, 452]);

const mockOutbox = [];
let smtpTransportCache = null;
let smtpTransportKey = null;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sanitizeSenderName = (value, fallback = "Qummash POS") => {
  const clean = String(value ?? "")
    .replace(/[\r\n<>"]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean || fallback;
};

const parseMaxRetries = (env = process.env) => {
  const raw = Number.parseInt(env?.EMAIL_MAX_RETRIES ?? "", 10);
  if (Number.isNaN(raw)) return DEFAULT_MAX_RETRIES;
  return Math.max(0, Math.min(3, raw));
};

const sanitizeHeaderValue = (value, fallback = "") => {
  const clean = String(value ?? "").replace(/[\r\n]+/g, " ").trim();
  return clean || fallback;
};

const isTransientEmailError = (err) => {
  const httpStatus = err?.response?.status;
  if (TRANSIENT_HTTP_STATUSES.has(httpStatus)) return true;
  if (TRANSIENT_NET_CODES.has(err?.code)) return true;
  if (TRANSIENT_SMTP_CODES.has(err?.responseCode)) return true;
  return false;
};

const buildProviderError = (provider, err) => {
  const httpStatus = err?.response?.status;
  const rawBodyMsg =
    err?.response?.data?.message ||
    err?.response?.data?.error?.message ||
    (typeof err?.response?.data?.error === "string" ? err.response.data.error : null);
  const cleanMsg = rawBodyMsg
    ? sanitizeHeaderValue(rawBodyMsg).slice(0, 300)
    : err?.message || "Email provider request failed";
  const wrapped = new Error(`${provider} delivery failed: ${cleanMsg}`);
  wrapped.provider = provider;
  wrapped.providerStatus = httpStatus || err?.responseCode || null;
  wrapped.code = err?.code || "EMAIL_PROVIDER_ERROR";
  if (httpStatus && httpStatus >= 400 && httpStatus < 500 && !TRANSIENT_HTTP_STATUSES.has(httpStatus)) {
    wrapped.statusCode = 502;
  }
  return wrapped;
};

const withEmailRetry = async (fn, { maxRetries, sleep = defaultSleep, provider }) => {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < maxRetries && isTransientEmailError(err)) {
        attempt += 1;
        const delayMs = 350 * 2 ** (attempt - 1);
        logger.warn("Transient email error; retrying", {
          component: "email",
          provider,
          attempt,
          maxRetries,
          status: err?.response?.status || err?.responseCode || err?.code,
        });
        await sleep(delayMs);
        continue;
      }
      throw buildProviderError(provider, err);
    }
  }
};

export const normalizeEmail = (value) => {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed;
};

export const isValidEmail = (value) => {
  const normalized = normalizeEmail(value);
  if (!normalized || normalized.length > 255) return false;
  if (HEADER_INJECTION_RE.test(normalized)) return false;
  return EMAIL_RE.test(normalized);
};

export const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const resolveEmailProvider = (env = process.env) => {
  const explicit = String(env.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (explicit === "brevo" || explicit === "resend" || explicit === "smtp") {
    return explicit;
  }
  if (explicit === "mock" && env.NODE_ENV !== "production") {
    return "mock";
  }
  if (env.BREVO_API_KEY?.trim()) return "brevo";
  if (env.RESEND_API_KEY?.trim()) return "resend";
  if (env.SMTP_HOST?.trim()) return "smtp";
  return null;
};

export const getEmailStatus = (env = process.env) => {
  const provider = resolveEmailProvider(env);
  if (!provider) {
    const explicit = String(env.EMAIL_PROVIDER || "").trim().toLowerCase();
    return {
      configured: false,
      provider: null,
      from_address: null,
      issues: explicit ? [`Unsupported EMAIL_PROVIDER="${explicit}"`] : ["No email provider configured"],
    };
  }

  const fromAddress =
    normalizeEmail(env.EMAIL_FROM_ADDRESS) ||
    (provider === "smtp" ? normalizeEmail(env.SMTP_USER) : null);

  if (provider === "mock") {
    return {
      configured: true,
      provider: "mock",
      from_address: fromAddress || "noreply@localhost.test",
      issues: [],
    };
  }

  const issues = [];
  if (!isValidEmail(fromAddress)) {
    issues.push("Missing or invalid EMAIL_FROM_ADDRESS");
  }

  if (provider === "brevo") {
    if (!env.BREVO_API_KEY?.trim()) issues.push("Missing BREVO_API_KEY");
    return { configured: issues.length === 0, provider: "brevo", from_address: fromAddress, issues };
  }

  if (provider === "resend") {
    if (!env.RESEND_API_KEY?.trim()) issues.push("Missing RESEND_API_KEY");
    return { configured: issues.length === 0, provider: "resend", from_address: fromAddress, issues };
  }

  if (provider === "smtp") {
    if (!env.SMTP_HOST?.trim()) issues.push("Missing SMTP_HOST");
    if (!env.SMTP_USER?.trim()) issues.push("Missing SMTP_USER");
    if (!env.SMTP_PASS?.trim()) issues.push("Missing SMTP_PASS");
    return { configured: issues.length === 0, provider: "smtp", from_address: fromAddress, issues };
  }

  return { configured: false, provider: null, from_address: null, issues: ["Unsupported provider"] };
};

export const isEmailConfigured = (env = process.env) =>
  getEmailStatus(env).configured;

export const getMockOutbox = () => [...mockOutbox];
export const clearMockOutbox = () => {
  mockOutbox.length = 0;
};

const getSmtpTransporter = (env = process.env) => {
  const host = String(env.SMTP_HOST || "").trim();
  const port = Number.parseInt(env.SMTP_PORT || "587", 10) || 587;
  const secure =
    env.SMTP_SECURE !== undefined
      ? String(env.SMTP_SECURE).toLowerCase() === "true"
      : port === 465;
  const user = String(env.SMTP_USER || "").trim();
  const pass = String(env.SMTP_PASS || "").trim();
  const passDigest = crypto.createHash("sha256").update(pass).digest("hex").slice(0, 12);
  const key = `${host}:${port}:${secure}:${user}:${passDigest}`;

  if (smtpTransportCache && smtpTransportKey === key) {
    return smtpTransportCache;
  }

  smtpTransportKey = key;
  smtpTransportCache = nodemailer.createTransport({
    host,
    port,
    secure,
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    auth: { user, pass },
    connectionTimeout: EMAIL_HTTP_TIMEOUT_MS,
    greetingTimeout: EMAIL_HTTP_TIMEOUT_MS,
    socketTimeout: EMAIL_HTTP_TIMEOUT_MS,
  });
  return smtpTransportCache;
};

export const verifyEmailTransport = async (
  env = process.env,
  { createSmtpTransport = null } = {},
) => {
  const status = getEmailStatus(env);
  if (!status.configured) {
    return { ok: false, ...status };
  }
  if (status.provider === "smtp") {
    const transporter = createSmtpTransport
      ? createSmtpTransport(env)
      : getSmtpTransporter(env);
    await transporter.verify();
  }
  return { ok: true, ...status };
};

const normalizeAttachments = (attachments = []) =>
  (Array.isArray(attachments) ? attachments : [])
    .filter((att) => att && att.filename && att.content)
    .map((att) => {
      const buffer = Buffer.isBuffer(att.content)
        ? att.content
        : Buffer.from(att.content);
      return {
        filename: sanitizeHeaderValue(att.filename, "attachment.pdf"),
        content: buffer,
        contentBase64: buffer.toString("base64"),
        contentType: att.contentType || "application/pdf",
      };
    });

/**
 * Provider-agnostic transactional email sender.
 * Supports Brevo HTTP API (recommended free tier: 300/day), Resend HTTP API, and SMTP (nodemailer).
 */
export const sendEmail = async (
  { to, subject, html, text, replyTo, fromName, attachments = [] },
  { env = process.env, httpClient = axios, createSmtpTransport = null, sleep = defaultSleep } = {},
) => {
  const recipient = normalizeEmail(to);
  if (!isValidEmail(recipient)) {
    const err = new Error("Invalid recipient email address.");
    err.statusCode = 400;
    err.code = "INVALID_EMAIL";
    throw err;
  }

  const status = getEmailStatus(env);
  if (!status.configured) {
    const detail = status.issues?.length ? ` (${status.issues.join(", ")})` : "";
    const err = new Error(
      `Email service is not configured on the server${detail}. Configure BREVO_API_KEY (or RESEND_API_KEY / SMTP) and EMAIL_FROM_ADDRESS.`,
    );
    err.statusCode = 503;
    err.code = "EMAIL_NOT_CONFIGURED";
    throw err;
  }

  const safeSubject = sanitizeHeaderValue(subject, "Invoice");
  const senderName = sanitizeSenderName(
    fromName || env.EMAIL_FROM_NAME || "Qummash POS",
    "Qummash POS",
  );
  const senderEmail = status.from_address;
  const normalizedReplyTo = isValidEmail(replyTo) ? normalizeEmail(replyTo) : null;
  const normalizedAttachments = normalizeAttachments(attachments);
  const maxRetries = parseMaxRetries(env);

  if (status.provider === "mock") {
    const messageId = `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    mockOutbox.push({
      messageId,
      to: recipient,
      from: `${senderName} <${senderEmail}>`,
      subject: safeSubject,
      html,
      text,
      attachments: normalizedAttachments.map((a) => ({
        filename: a.filename,
        size: a.content.length,
        contentType: a.contentType,
      })),
      sentAt: new Date().toISOString(),
    });
    if (mockOutbox.length > MAX_MOCK_OUTBOX) {
      mockOutbox.splice(0, mockOutbox.length - MAX_MOCK_OUTBOX);
    }
    return { ok: true, provider: "mock", messageId, to: recipient };
  }

  if (status.provider === "brevo") {
    const payload = {
      sender: { name: senderName, email: senderEmail },
      to: [{ email: recipient }],
      subject: safeSubject,
      htmlContent: html,
      textContent: text,
      ...(normalizedReplyTo ? { replyTo: { email: normalizedReplyTo } } : {}),
      ...(normalizedAttachments.length > 0
        ? {
            attachment: normalizedAttachments.map((a) => ({
              name: a.filename,
              content: a.contentBase64,
            })),
          }
        : {}),
    };

    const response = await withEmailRetry(
      () =>
        httpClient.post("https://api.brevo.com/v3/smtp/email", payload, {
          headers: {
            "api-key": env.BREVO_API_KEY.trim(),
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          timeout: EMAIL_HTTP_TIMEOUT_MS,
        }),
      { maxRetries, sleep, provider: "brevo" },
    );

    return {
      ok: true,
      provider: "brevo",
      messageId: response?.data?.messageId || null,
      to: recipient,
    };
  }

  if (status.provider === "resend") {
    const payload = {
      from: `${senderName} <${senderEmail}>`,
      to: [recipient],
      subject: safeSubject,
      html,
      text,
      ...(normalizedReplyTo ? { reply_to: normalizedReplyTo } : {}),
      ...(normalizedAttachments.length > 0
        ? {
            attachments: normalizedAttachments.map((a) => ({
              filename: a.filename,
              content: a.contentBase64,
            })),
          }
        : {}),
    };

    const response = await withEmailRetry(
      () =>
        httpClient.post("https://api.resend.com/emails", payload, {
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
            "Content-Type": "application/json",
          },
          timeout: EMAIL_HTTP_TIMEOUT_MS,
        }),
      { maxRetries, sleep, provider: "resend" },
    );

    return {
      ok: true,
      provider: "resend",
      messageId: response?.data?.id || null,
      to: recipient,
    };
  }

  if (status.provider === "smtp") {
    const transporter = createSmtpTransport
      ? createSmtpTransport(env)
      : getSmtpTransporter(env);
    const info = await withEmailRetry(
      () =>
        transporter.sendMail({
          from: `"${senderName}" <${senderEmail}>`,
          to: recipient,
          subject: safeSubject,
          html,
          text,
          ...(normalizedReplyTo ? { replyTo: normalizedReplyTo } : {}),
          attachments: normalizedAttachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
          })),
        }),
      { maxRetries, sleep, provider: "smtp" },
    );

    return {
      ok: true,
      provider: "smtp",
      messageId: info?.messageId || null,
      to: recipient,
    };
  }

  logger.error("Unsupported email provider", {
    component: "email",
    provider: status.provider,
  });
  throw new Error("Unsupported email provider.");
};

const STATUS_META = {
  Paid: { ar: "مدفوعة", en: "Paid", bg: "#dcfce7", color: "#166534" },
  "Partially Paid": {
    ar: "مدفوعة جزئياً",
    en: "Partially Paid",
    bg: "#fef3c7",
    color: "#92400e",
  },
  Unpaid: { ar: "غير مدفوعة (آجل)", en: "Unpaid", bg: "#fee2e2", color: "#991b1b" },
  Proforma: {
    ar: "عرض سعر (فاتورة مبدئية)",
    en: "Proforma Quote",
    bg: "#e0f2fe",
    color: "#075985",
  },
  Refunded: { ar: "مسترجعة", en: "Refunded", bg: "#f3e8ff", color: "#6b21a8" },
  "Partially Refunded": {
    ar: "مسترجعة جزئياً",
    en: "Partially Refunded",
    bg: "#f3e8ff",
    color: "#6b21a8",
  },
};

const formatKwd = (val) => (Number(val) || 0).toFixed(3);

export const buildInvoiceEmailContent = ({
  invoice,
  items = [],
  payments = [],
  customer = {},
  storeName = "Qummash",
  branchName = "",
  recipientType = "customer",
}) => {
  const invoiceNumber = String(invoice?.invoice_number || `#${invoice?.id || ""}`);
  const statusKey = invoice?.status || "Paid";
  const statusInfo = STATUS_META[statusKey] || STATUS_META.Paid;
  const isProforma = statusKey === "Proforma";
  const isOwner = recipientType === "owner";

  const totalAmount = Number(invoice?.total_amount || 0);
  const paidAmount = Array.isArray(payments)
    ? payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
    : Number(invoice?.paid_amount || 0);
  const balanceDue = isProforma ? 0 : Math.max(0, totalAmount - paidAmount);

  const safeStore = escapeHtml(storeName || "Qummash");
  const safeBranch = escapeHtml(branchName || "");
  const safeCustomerName = escapeHtml(customer?.full_name || "عميل نقدي");
  const safeCustomerPhone = escapeHtml(customer?.phone || "-");
  const safeInvNum = escapeHtml(invoiceNumber);

  const subject = isOwner
    ? `[${storeName}] فاتورة مبيعات ${invoiceNumber} — ${formatKwd(totalAmount)} د.ك`
    : isProforma
      ? `عرض سعر ${invoiceNumber} — ${storeName}`
      : `فاتورة ${invoiceNumber} — ${storeName}`;

  const rowsHtml = (items || [])
    .map((item, idx) => {
      const arName = escapeHtml(resolveArabicInvoiceItemName(item));
      const meters = (Number(item.meters) || 0).toFixed(2);
      const qty = Math.max(1, Number.parseInt(item.quantity, 10) || 1);
      const lineTotal = formatKwd(item.total_price);
      return `
        <tr>
          <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:center;">${idx + 1}</td>
          <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600;">${arName}</td>
          <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:center;direction:ltr;">${meters} m × ${qty}</td>
          <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:left;direction:ltr;font-weight:600;">${lineTotal} KWD</td>
        </tr>
      `;
    })
    .join("");

  const paymentsHtml =
    !isProforma && Array.isArray(payments) && payments.length > 0
      ? payments
          .map(
            (p) =>
              `<div style="font-size:13px;color:#374151;">• ${escapeHtml(toArabicPaymentMethod(p.method))}: <strong dir="ltr">${formatKwd(p.amount)} KWD</strong></div>`,
          )
          .join("")
      : "";

  const headingAr = isOwner
    ? "نسخة فاتورة مبيعات للإدارة"
    : isProforma
      ? "عرض سعر / فاتورة مبدئية"
      : "فاتورة مبيعات رسمية";

  const introAr = isOwner
    ? `تم إصدار فاتورة جديدة في فرع <strong>${safeBranch || safeStore}</strong>، والنسخة الرسمية (PDF) مرفقة مع هذا البريد.`
    : isProforma
      ? `مرفق لكم عرض السعر رقم <strong>${safeInvNum}</strong> من <strong>${safeStore}</strong> (صالح لحين تأكيد الطلب وتوفر المخزون).`
      : `شكراً لتسوقكم من <strong>${safeStore}</strong>. مرفق مع هذا البريد النسخة الرسمية من الفاتورة بصيغة PDF.`;

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:Tahoma,Arial,sans-serif;color:#111827;direction:rtl;">
  <div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="background:#0f172a;color:#ffffff;padding:20px 24px;">
      <div style="font-size:20px;font-weight:700;">${safeStore}</div>
      ${safeBranch ? `<div style="font-size:13px;color:#cbd5e1;margin-top:4px;">الفرع: ${safeBranch}</div>` : ""}
    </div>
    <div style="padding:24px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <div style="font-size:18px;font-weight:700;">${headingAr}</div>
        <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${statusInfo.bg};color:${statusInfo.color};">${statusInfo.ar} / ${statusInfo.en}</span>
      </div>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.7;color:#374151;">${introAr}</p>
      <table style="width:100%;border-collapse:collapse;background:#f8fafc;border-radius:8px;margin-bottom:18px;font-size:13px;">
        <tr>
          <td style="padding:8px 12px;color:#64748b;">رقم الفاتورة / Invoice #</td>
          <td style="padding:8px 12px;font-weight:700;direction:ltr;text-align:left;">${safeInvNum}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;color:#64748b;">العميل / Customer</td>
          <td style="padding:8px 12px;font-weight:600;text-align:left;">${safeCustomerName} (${safeCustomerPhone})</td>
        </tr>
      </table>
      ${
        rowsHtml
          ? `<table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:18px;">
              <thead>
                <tr style="background:#f1f5f9;color:#334155;">
                  <th style="padding:8px;text-align:center;">#</th>
                  <th style="padding:8px;text-align:right;">الصنف / Item</th>
                  <th style="padding:8px;text-align:center;">الأمتار / Meters</th>
                  <th style="padding:8px;text-align:left;">الإجمالي / Total</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>`
          : ""
      }
      <div style="border-top:2px solid #0f172a;padding-top:12px;font-size:14px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
          <span>الإجمالي / Grand Total:</span>
          <strong dir="ltr" style="font-size:16px;">${formatKwd(totalAmount)} KWD</strong>
        </div>
        ${
          !isProforma
            ? `<div style="display:flex;justify-content:space-between;margin-bottom:6px;color:#166534;">
                <span>المدفوع / Paid:</span>
                <strong dir="ltr">${formatKwd(paidAmount)} KWD</strong>
              </div>`
            : ""
        }
        ${
          balanceDue > 0.005
            ? `<div style="display:flex;justify-content:space-between;margin-bottom:6px;color:#b91c1c;">
                <span>المتبقي / Balance Due:</span>
                <strong dir="ltr">${formatKwd(balanceDue)} KWD</strong>
              </div>`
            : ""
        }
        ${paymentsHtml ? `<div style="margin-top:10px;">${paymentsHtml}</div>` : ""}
      </div>
    </div>
    <div style="background:#f8fafc;padding:14px 24px;font-size:12px;color:#64748b;text-align:center;">
      النسخة الرسمية مرفقة بصيغة PDF • Official PDF invoice attached
    </div>
  </div>
</body>
</html>`;

  const textLines = [
    `${storeName}${branchName ? ` - ${branchName}` : ""}`,
    `${headingAr}: ${invoiceNumber} (${statusInfo.ar} / ${statusInfo.en})`,
    `Customer: ${customer?.full_name || "Walk-in"} (${customer?.phone || "-"})`,
    `Grand Total: ${formatKwd(totalAmount)} KWD`,
    ...(!isProforma ? [`Paid: ${formatKwd(paidAmount)} KWD`] : []),
    ...(balanceDue > 0.005 ? [`Balance Due: ${formatKwd(balanceDue)} KWD`] : []),
    "Official PDF invoice is attached.",
  ];

  return {
    subject,
    html,
    text: textLines.join("\n"),
  };
};
