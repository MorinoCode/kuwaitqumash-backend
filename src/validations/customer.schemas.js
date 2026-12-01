import { z } from 'zod';

const customerType = z.enum(['Regular', 'VIP', 'Wholesaler']);
const gender = z.enum(['M', 'F']);
const optionalEmail = z
  .union([z.string().trim().max(255), z.null()])
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    return v.toLowerCase();
  })
  .refine(
    (v) =>
      v === undefined ||
      v === null ||
      /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/.test(v),
    { message: 'Please enter a valid email address.' },
  );
const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a valid hex code like #0ea5e9.');

const hasControlChars = (str) =>
  Array.from(str).some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

const tagName = z
  .string()
  .trim()
  .min(1, 'Tag name is required.')
  .max(40, 'Tag name must be 40 characters or fewer.')
  .refine(
    (s) => !hasControlChars(s),
    'Tag name contains invalid control characters.',
  );

const tagIds = z
  .array(z.coerce.number().int().positive())
  .max(15, 'A customer can have at most 15 tags.')
  .optional();

export const createCustomerTagBody = z
  .object({
    name: tagName,
    color: hexColor.optional().default('#0ea5e9'),
  })
  .strict();

export const updateCustomerTagBody = z
  .object({
    name: tagName.optional(),
    color: hexColor.optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.color !== undefined, {
    message: 'At least one of name or color must be provided.',
  });

const inlineNewTags = z
  .array(
    z
      .object({
        name: tagName,
        color: hexColor.optional().default('#0ea5e9'),
      })
      .strict(),
  )
  .max(15, 'At most 15 inline tags can be created at once.')
  .optional();

export const createCustomerBody = z.object({
  full_name: z.string().min(1, 'Full name is required.').max(255).trim(),
  phone: z.string().min(1, 'Phone is required.').max(50).trim(),
  email: optionalEmail,
  address: z.string().max(500).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  branch_id: z.coerce.number().int().positive().optional().nullable(),
  gender: gender.optional(),
  type: customerType.optional(),
  tag_ids: tagIds,
  new_tags: inlineNewTags,
}).strict();

export const updateCustomerBody = z.object({
  full_name: z.string().min(1).max(255).trim().optional(),
  phone: z.string().min(1).max(50).trim().optional(),
  email: optionalEmail,
  address: z.string().max(500).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  branch_id: z.coerce.number().int().positive().optional().nullable(),
  gender: gender.optional(),
  type: customerType.optional(),
  tag_ids: tagIds,
  new_tags: inlineNewTags,
}).strict();

const importContactItem = z
  .object({
    full_name: z.string().trim().min(1).max(255),
    phone: z.string().trim().min(1).max(50),
    email: optionalEmail,
    address: z.string().max(500).optional().nullable(),
    notes: z.string().max(2000).optional().nullable(),
    gender: gender.optional(),
    type: customerType.optional(),
  })
  .strict();

export const checkImportDuplicatesBody = z
  .object({
    phones: z.array(z.string().max(50)).max(5000),
    branch_id: z.coerce.number().int().positive().optional().nullable(),
  })
  .strict();

export const importCustomersBody = z
  .object({
    contacts: z
      .array(importContactItem)
      .min(1, 'At least one contact is required.')
      .max(500, 'At most 500 contacts can be imported per batch.'),
    branch_id: z.coerce.number().int().positive().optional().nullable(),
    default_type: customerType.optional().default('Regular'),
    tag_ids: tagIds,
    new_tags: inlineNewTags,
    tag_existing_duplicates: z.boolean().optional().default(false),
  })
  .strict();
