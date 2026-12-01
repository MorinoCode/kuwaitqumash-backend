import { z } from 'zod';

const unitEnum = z.enum(['meter', 'roll']);

const addItemBase = {
  fabric_type: z.string().min(1, 'Fabric type is required.').max(100).trim(),
  item_name: z.string().max(255).trim().optional().nullable(),
  item_name_ar: z.string().max(255).trim().optional().nullable(),
  composition: z.string().max(150).trim().optional().nullable(),
  pattern: z.string().max(100).trim().optional().nullable(),
  color: z.string().max(100).trim().optional().nullable(),
  width_cm: z.coerce.number().min(0).optional().nullable(),
  unit: unitEnum.optional().default('meter'),
  length_m: z.coerce.number().min(0).optional().default(0),
  roll_length_m: z.coerce.number().min(0).optional().nullable(),
  quantity: z.coerce.number().int().min(0).optional().default(1),
  min_stock_level: z.coerce.number().min(0).optional().default(5),
  cost_per_meter: z.coerce.number().min(0).optional().default(0),
  price_per_meter: z.coerce.number().min(0, 'Valid price per meter is required.'),
  country_of_origin: z.string().max(100).trim().optional().nullable(),
  description: z.string().max(5000).trim().optional().nullable(),
  description_ar: z.string().max(5000).trim().optional().nullable(),
  barcode: z.string().max(100).trim().optional().nullable(),
  sku: z.string().max(64).trim().optional().nullable(),
  branch_id: z.coerce.number().int().positive().optional().nullable(),
  is_shared_all_branches: z.boolean().optional().default(false),
  shared_branch_ids: z
    .array(z.coerce.number().int().positive())
    .max(50)
    .optional(),
};

export const addItemBody = z.object(addItemBase).strict();

const updateItemBase = {
  fabric_type: z.string().min(1).max(100).trim().optional(),
  item_name: z.string().max(255).trim().optional().nullable(),
  item_name_ar: z.string().max(255).trim().optional().nullable(),
  composition: z.string().max(150).trim().optional().nullable(),
  pattern: z.string().max(100).trim().optional().nullable(),
  color: z.string().max(100).trim().optional().nullable(),
  width_cm: z.coerce.number().min(0).optional().nullable(),
  unit: unitEnum.optional(),
  length_m: z.coerce.number().min(0).optional(),
  roll_length_m: z.coerce.number().min(0).optional().nullable(),
  quantity: z.coerce.number().int().min(0).optional(),
  min_stock_level: z.coerce.number().min(0).optional(),
  cost_per_meter: z.coerce.number().min(0).optional(),
  price_per_meter: z.coerce.number().min(0).optional(),
  country_of_origin: z.string().max(100).trim().optional().nullable(),
  description: z.string().max(5000).trim().optional().nullable(),
  description_ar: z.string().max(5000).trim().optional().nullable(),
  barcode: z.string().max(100).trim().optional().nullable(),
  sku: z.string().max(64).trim().optional().nullable(),
  status: z.enum(['In Stock', 'Sold', 'Reserved', 'Out of Stock']).optional(),
  branch_id: z.coerce.number().int().positive().optional().nullable(),
  is_shared_all_branches: z.boolean().optional(),
  shared_branch_ids: z
    .array(z.coerce.number().int().positive())
    .max(50)
    .optional(),
};

export const updateItemBody = z.object(updateItemBase).strict();

export const createTransferBody = z
  .object({
    from_branch_id: z.coerce.number().int().positive().optional().nullable(),
    to_branch_id: z.coerce.number().int().positive(),
    notes: z.string().max(1000).trim().optional().nullable(),
    items: z
      .array(
        z
          .object({
            inventory_item_id: z.coerce.number().int().positive(),
            meters: z.coerce.number().positive(),
          })
          .strict(),
      )
      .min(1, 'At least one item is required.')
      .max(100),
  })
  .strict();

export const importInventoryBody = z
  .object({
    branch_id: z.coerce.number().int().positive().optional().nullable(),
    merge_by_sku: z.boolean().optional().default(true),
    items: z
      .array(
        z
          .object({
            fabric_type: z.string().min(1).max(100).trim().optional().default('Fabric'),
            item_name: z.string().max(255).trim().optional().nullable(),
            item_name_ar: z.string().max(255).trim().optional().nullable(),
            composition: z.string().max(150).trim().optional().nullable(),
            pattern: z.string().max(100).trim().optional().nullable(),
            color: z.string().max(100).trim().optional().nullable(),
            country_of_origin: z.string().max(100).trim().optional().nullable(),
            width_cm: z.coerce.number().min(0).optional().nullable(),
            unit: unitEnum.optional().default('meter'),
            roll_length_m: z.coerce.number().min(0).optional().nullable(),
            length_m: z.coerce.number().positive(),
            min_stock_level: z.coerce.number().min(0).optional().default(5),
            cost_per_meter: z.coerce.number().min(0).optional().default(0),
            price_per_meter: z.coerce.number().min(0).optional().default(0),
            sku: z.string().max(64).trim().optional().nullable(),
            description: z.string().max(5000).trim().optional().nullable(),
            description_ar: z.string().max(5000).trim().optional().nullable(),
          })
          .strict(),
      )
      .min(1, 'At least one fabric item is required.')
      .max(500),
  })
  .strict();
