import { z } from "zod";
import { normalizeToLatinDigits } from "../utils/normalizeNumbers.js";

const paymentMethod = z.enum([
  "Cash",
  "K-Net",
  "Visa/Master",
  "Link",
  "Cheque",
]);

const saleItem = z
  .object({
    id: z.coerce.number().int().positive("Item id is required."),
    meters: z
      .union([
        z.coerce.number().positive("Valid length in meters is required."),
        z.string(),
      ])
      .transform((v) =>
        typeof v === "string" ? parseFloat(normalizeToLatinDigits(v)) : v
      ),
    price_per_meter: z
      .union([z.coerce.number().min(0), z.string()])
      .transform((v) =>
        typeof v === "string" ? parseFloat(normalizeToLatinDigits(v)) : v
      ),
    discount: z
      .union([z.coerce.number().min(0), z.string()])
      .optional()
      .transform((v) =>
        v === undefined || v === null || v === ""
          ? 0
          : typeof v === "string"
            ? parseFloat(normalizeToLatinDigits(v)) || 0
            : v
      ),
    total_price: z
      .union([
        z.coerce.number().positive("Total price is required."),
        z.string(),
      ])
      .transform((v) =>
        typeof v === "string" ? parseFloat(normalizeToLatinDigits(v)) : v
      ),
    quantity: z
      .union([
        z.coerce.number().int().min(1, "Quantity must be at least 1."),
        z.string(),
      ])
      .optional()
      .transform((v) =>
        v === undefined || v === null || v === ""
          ? 1
          : Math.max(1, parseInt(normalizeToLatinDigits(String(v)), 10) || 1)
      ),
  })
  .strict();

const payment = z
  .object({
    method: paymentMethod,
    amount: z
      .union([z.coerce.number().min(0), z.string()])
      .transform((v) =>
        typeof v === "string" ? parseFloat(normalizeToLatinDigits(v)) : v
      ),
    reference_number: z.string().max(100).optional().nullable(),
    reference: z.string().max(100).optional().nullable(),
  })
  .strict()
  .transform((p) => {
    const { reference, ...rest } = p;
    return {
      ...rest,
      reference_number: p.reference_number ?? reference ?? null,
    };
  });

export const createSaleBody = z
  .object({
    customer_id: z.coerce.number().int().positive("Customer ID is required."),
    branch_id: z.coerce.number().int().positive().optional(),
    sale_date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Sale date must be YYYY-MM-DD.")
      .optional()
      .nullable(),
    payment_mode: z
      .enum(["paid", "partial", "unpaid", "proforma"])
      .optional()
      .default("paid"),
    items: z.array(saleItem).min(1, "At least one item is required."),
    payments: z.array(payment).optional().default([]),
    notes: z.string().max(2000).optional().nullable(),
  })
  .strict();

export const updateInvoiceBody = z
  .object({
    customer_id: z.coerce.number().int().positive("Customer ID is required.").optional(),
    sale_date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Sale date must be YYYY-MM-DD.")
      .optional()
      .nullable(),
    items: z.array(saleItem).min(1, "At least one item is required.").optional(),
    payments: z.array(payment).optional(),
    notes: z.string().max(2000).optional().nullable(),
    edit_reason: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

export const recordInvoicePaymentBody = z
  .object({
    method: paymentMethod,
    amount: z
      .union([z.coerce.number().positive("Payment amount must be greater than zero."), z.string()])
      .transform((v) =>
        typeof v === "string" ? parseFloat(normalizeToLatinDigits(v)) : v,
      )
      .refine((v) => Number.isFinite(v) && v > 0, {
        message: "Payment amount must be greater than zero.",
      }),
    reference_number: z.string().max(100).optional().nullable(),
    reference: z.string().max(100).optional().nullable(),
    notes: z.string().max(500).optional().nullable(),
  })
  .strict()
  .transform((p) => {
    const { reference, ...rest } = p;
    return {
      ...rest,
      reference_number: p.reference_number ?? reference ?? null,
    };
  });

export const convertProformaBody = z
  .object({
    payment_mode: z
      .enum(["paid", "partial", "unpaid"])
      .optional()
      .default("paid"),
    payments: z.array(payment).optional().default([]),
    notes: z.string().max(2000).optional().nullable(),
  })
  .strict();

export const sendInvoiceEmailBody = z
  .object({
    email: z
      .union([z.string().trim().max(255), z.null()])
      .optional()
      .transform((v) => {
        if (v === undefined || v === null || v === "") return null;
        return v.toLowerCase();
      })
      .refine(
        (v) =>
          v === null ||
          /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/.test(v),
        { message: "Please enter a valid email address." },
      ),
    save_to_customer: z.boolean().optional().default(false),
  })
  .strict();

const shiftWindowFields = {
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.")
    .optional(),
  start_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Start time must be HH:MM.")
    .optional(),
  end_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "End time must be HH:MM.")
    .optional(),
  branch_id: z.union([z.coerce.number().int().positive(), z.literal("all"), z.null()]).optional(),
  counted_cash: z
    .union([z.coerce.number().min(0), z.string(), z.null()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === null || v === "") return null;
      const n =
        typeof v === "string" ? parseFloat(normalizeToLatinDigits(v)) : v;
      return Number.isFinite(n) && n >= 0 ? n : null;
    }),
};

export const sendShiftSummaryEmailBody = z
  .object({
    ...shiftWindowFields,
    email: z
      .union([z.string().trim().max(255), z.null()])
      .optional()
      .transform((v) => {
        if (v === undefined || v === null || v === "") return null;
        return v.toLowerCase();
      })
      .refine(
        (v) =>
          v === null ||
          /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/.test(v),
        { message: "Please enter a valid email address." },
      ),
  })
  .strict();

export const sendShiftSummaryWhatsAppBody = z
  .object({
    ...shiftWindowFields,
    phone: z.string().trim().max(50).optional().nullable(),
  })
  .strict();
