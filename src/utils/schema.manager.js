import sequelize from "../config/database.js";

import logger from "./logger.js";
import User from "../domains/auth/user.model.js";
import Branch from "../domains/store/branch.model.js";
import InventoryItem from "../domains/inventory/item.model.js";
import InventoryItemBranch from "../domains/inventory/item-branch.model.js";
import StockTransfer from "../domains/inventory/stock-transfer.model.js";
import StockTransferItem from "../domains/inventory/stock-transfer-item.model.js";
import CustomInventoryOption from "../domains/inventory/custom-option.model.js";
import Customer from "../domains/customers/customer.model.js";
import CustomerTag from "../domains/customers/customer-tag.model.js";
import CustomerTagAssignment from "../domains/customers/customer-tag-assignment.model.js";
import Invoice from "../domains/sales/invoice.model.js";
import InvoiceItem from "../domains/sales/invoice-item.model.js";
import InvoicePayment from "../domains/sales/payment.model.js";
import Refund from "../domains/sales/refund.model.js";
import RefundItem from "../domains/sales/refund-item.model.js";
import RefundPayment from "../domains/sales/refund-payment.model.js";
import {
  createIndexesForSchema,
  createSearchIndexesForSchema,
} from "./index-helper.js";

export const createTenantSchema = async (tenantData, adminUserData) => {
  const schemaName = tenantData.db_schema;
  const t = await sequelize.transaction();

  try {

    await sequelize.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`, {
      transaction: t,
    });

    await sequelize.query(`SET LOCAL search_path TO "${schemaName}", public`, {
      transaction: t,
    });

    await Branch.schema(schemaName).sync({ force: true, transaction: t });
    await User.schema(schemaName).sync({ force: true, transaction: t });

    await InventoryItem.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await InventoryItemBranch.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await StockTransfer.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await StockTransferItem.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await CustomInventoryOption.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await Customer.schema(schemaName).sync({ force: true, transaction: t });
    await CustomerTag.schema(schemaName).sync({ force: true, transaction: t });
    await CustomerTagAssignment.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await Invoice.schema(schemaName).sync({ force: true, transaction: t });
    await InvoiceItem.schema(schemaName).sync({ force: true, transaction: t });
    await InvoicePayment.schema(schemaName).sync({
      force: true,
      transaction: t,
    });
    await Refund.schema(schemaName).sync({ force: true, transaction: t });
    await RefundItem.schema(schemaName).sync({ force: true, transaction: t });
    await RefundPayment.schema(schemaName).sync({
      force: true,
      transaction: t,
    });

    const mainBranch = await Branch.schema(schemaName).create(
      {
        name: (tenantData.name || "Main Branch").toLowerCase(),
        location: "Main Location",
        phone: tenantData.phone,
        is_main: true,
      },
      { transaction: t }
    );

    await User.schema(schemaName).create(
      {
        full_name: adminUserData.full_name,
        username: adminUserData.username.toLowerCase(),
        password: adminUserData.password,
        role: "store_owner",
        branch_id: mainBranch.id,
        is_active: true,
      },
      { transaction: t }
    );

    await t.commit();

    await sequelize.query("SET search_path TO public");

    try {
      logger.info("Creating indexes for new tenant", {
        component: "schema.manager",
        schema: schemaName,
        slug: tenantData.slug,
      });

      const indexResult = await createIndexesForSchema(schemaName);

      logger.info("Indexes created successfully", {
        component: "schema.manager",
        schema: schemaName,
        slug: tenantData.slug,
        created: indexResult.created,
        skipped: indexResult.skipped,
        failed: indexResult.failed,
      });

      if (indexResult.failed > 0) {
        logger.warn("Some indexes failed to create", {
          component: "schema.manager",
          schema: schemaName,
          failedIndexes: indexResult.failedIndexes,
        });
      }

      try {
        logger.info("Creating search indexes for new tenant", {
          component: "schema.manager",
          schema: schemaName,
          slug: tenantData.slug,
        });

        const searchIndexResult = await createSearchIndexesForSchema(
          schemaName
        );

        logger.info("Search indexes created successfully", {
          component: "schema.manager",
          schema: schemaName,
          slug: tenantData.slug,
          created: searchIndexResult.created,
          skipped: searchIndexResult.skipped,
          failed: searchIndexResult.failed,
        });

        if (searchIndexResult.failed > 0) {
          logger.warn("Some search indexes failed to create", {
            component: "schema.manager",
            schema: schemaName,
            failedIndexes: searchIndexResult.failedIndexes,
          });
        }
      } catch (searchIndexError) {

        logger.error("Failed to create search indexes (non-critical)", {
          component: "schema.manager",
          schema: schemaName,
          slug: tenantData.slug,
          error: searchIndexError?.message,
        });
      }
    } catch (indexError) {

      logger.error("Failed to create indexes (non-critical)", {
        component: "schema.manager",
        schema: schemaName,
        slug: tenantData.slug,
        error: indexError?.message,
      });
    }

    logger.info("Schema and owner created", {
      component: "schema.manager",
      slug: tenantData.slug,
    });
    return true;
  } catch (error) {
    await t.rollback();
    logger.error("Schema creation error", {
      component: "schema.manager",
      error: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
};

/**
 * Adds columns that were introduced after a tenant schema was first created.
 * `sync({ alter: false })` never adds them, so each migration is idempotent and
 * runs for every tenant on startup.
 */
export const ensureTenantMigrations = async (schema) => {
  try {
    // Ensure all legacy v1 tenant schemas (e.g. tenant_issacstore / tenant_yousef)
    // receive every column introduced across models before queries or indexes touch them.
    const additiveColumns = [
      // branches
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS manager_id INTEGER`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS whatsapp_invoice_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS whatsapp_invoice_to_store_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS whatsapp_invoice_to_store_phone VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS email_invoice_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS email_invoice_to_store_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS email_invoice_to_store_address VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS logo_url VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".branches ADD COLUMN IF NOT EXISTS next_invoice_sequence INTEGER NOT NULL DEFAULT 1`,

      // users
      `ALTER TABLE IF EXISTS "${schema}".users ADD COLUMN IF NOT EXISTS branch_id INTEGER`,
      `ALTER TABLE IF EXISTS "${schema}".users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`,
      `ALTER TABLE IF EXISTS "${schema}".users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0`,

      // customers
      `ALTER TABLE IF EXISTS "${schema}".customers ADD COLUMN IF NOT EXISTS email VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".customers ADD COLUMN IF NOT EXISTS gender VARCHAR(10) DEFAULT 'M'`,
      `ALTER TABLE IF EXISTS "${schema}".customers ADD COLUMN IF NOT EXISTS address VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".customers ADD COLUMN IF NOT EXISTS notes TEXT`,
      `ALTER TABLE IF EXISTS "${schema}".customers ADD COLUMN IF NOT EXISTS branch_id INTEGER`,

      // inventory_items
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS rfid_tag VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(100)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS sku VARCHAR(64)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS item_name VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS item_name_ar VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS composition VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS pattern VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS color VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS width_cm NUMERIC(8, 2)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS unit VARCHAR(50) NOT NULL DEFAULT 'meter'`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS roll_length_m NUMERIC(12, 3)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS quantity INTEGER DEFAULT 1`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS min_stock_level NUMERIC(12, 3) NOT NULL DEFAULT 5`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS is_shared_all_branches BOOLEAN NOT NULL DEFAULT FALSE`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS alert_dismissed_at TIMESTAMP WITH TIME ZONE`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS description TEXT`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS description_ar TEXT`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS country_of_origin VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".inventory_items ADD COLUMN IF NOT EXISTS created_by INTEGER`,

      // invoices & invoice_items
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS total_meters NUMERIC(12, 3) NOT NULL DEFAULT 0`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS total_discount NUMERIC(15, 3) DEFAULT 0`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS notes TEXT`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS pdf_path VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMP WITH TIME ZONE`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS converted_at TIMESTAMP WITH TIME ZONE`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP WITH TIME ZONE`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS edited_by INTEGER`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS edit_reason TEXT`,
      `ALTER TABLE IF EXISTS "${schema}".invoices ADD COLUMN IF NOT EXISTS edit_history JSONB NOT NULL DEFAULT '[]'::jsonb`,

      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS item_name_ar VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS fabric_type VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS color VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS unit VARCHAR(50) NOT NULL DEFAULT 'meter'`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS cost_per_meter_snapshot NUMERIC(15, 3) NOT NULL DEFAULT 0`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_items ADD COLUMN IF NOT EXISTS discount NUMERIC(15, 3) DEFAULT 0`,

      // refunds & refund_items & payments & custom_inventory_options
      `ALTER TABLE IF EXISTS "${schema}".custom_inventory_options ADD COLUMN IF NOT EXISTS name_ar VARCHAR(100)`,
      `ALTER TABLE IF EXISTS "${schema}".invoice_payments ADD COLUMN IF NOT EXISTS reference_number VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".refund_payments ADD COLUMN IF NOT EXISTS reference_number VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".refunds ADD COLUMN IF NOT EXISTS credit_note_number VARCHAR(255)`,
      `ALTER TABLE IF EXISTS "${schema}".refunds ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'Completed'`,
      `ALTER TABLE IF EXISTS "${schema}".refunds ADD COLUMN IF NOT EXISTS notes TEXT`,
      `ALTER TABLE IF EXISTS "${schema}".refund_items ADD COLUMN IF NOT EXISTS quantity_refunded INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE IF EXISTS "${schema}".refund_items ADD COLUMN IF NOT EXISTS cost_per_meter_snapshot NUMERIC(15, 3) NOT NULL DEFAULT 0`,
    ];

    for (const sql of additiveColumns) {
      await sequelize.query(sql);
    }

    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS "${schema}".customer_tags (
         id SERIAL PRIMARY KEY,
         name VARCHAR(40) NOT NULL,
         normalized_name VARCHAR(60) NOT NULL,
         color VARCHAR(7) NOT NULL DEFAULT '#0ea5e9',
         created_by INTEGER,
         created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
         updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
       )`
    );
    await sequelize.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_tags_normalized_name
       ON "${schema}".customer_tags (normalized_name)`
    );
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS "${schema}".customer_tag_assignments (
         customer_id INTEGER NOT NULL REFERENCES "${schema}".customers(id) ON DELETE CASCADE,
         tag_id INTEGER NOT NULL REFERENCES "${schema}".customer_tags(id) ON DELETE CASCADE,
         created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
         PRIMARY KEY (customer_id, tag_id)
       )`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_customer_tag_assignments_tag_customer
       ON "${schema}".customer_tag_assignments (tag_id, customer_id)`
    );
    await sequelize.query(
      `UPDATE "${schema}".inventory_items
       SET sku = LEFT(barcode, 64)
       WHERE sku IS NULL AND barcode IS NOT NULL AND barcode <> ''`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_inventory_sku
       ON "${schema}".inventory_items (sku)`
    );
    await sequelize.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_branch_sku_unique
       ON "${schema}".inventory_items (branch_id, sku)
       WHERE sku IS NOT NULL`
    );
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS "${schema}".inventory_item_branches (
         inventory_item_id INTEGER NOT NULL REFERENCES "${schema}".inventory_items(id) ON DELETE CASCADE,
         branch_id INTEGER NOT NULL REFERENCES "${schema}".branches(id) ON DELETE CASCADE,
         created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
         PRIMARY KEY (inventory_item_id, branch_id)
       )`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_inventory_item_branches_branch_item
       ON "${schema}".inventory_item_branches (branch_id, inventory_item_id)`
    );
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS "${schema}".stock_transfers (
         id SERIAL PRIMARY KEY,
         transfer_number VARCHAR(40) NOT NULL UNIQUE,
         from_branch_id INTEGER NOT NULL REFERENCES "${schema}".branches(id),
         to_branch_id INTEGER NOT NULL REFERENCES "${schema}".branches(id),
         status VARCHAR(20) NOT NULL DEFAULT 'pending',
         notes TEXT,
         created_by INTEGER NOT NULL REFERENCES "${schema}".users(id),
         received_by INTEGER REFERENCES "${schema}".users(id),
         cancelled_by INTEGER REFERENCES "${schema}".users(id),
         received_at TIMESTAMP WITH TIME ZONE,
         cancelled_at TIMESTAMP WITH TIME ZONE,
         created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
         updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
       )`
    );
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS "${schema}".stock_transfer_items (
         id SERIAL PRIMARY KEY,
         transfer_id INTEGER NOT NULL REFERENCES "${schema}".stock_transfers(id) ON DELETE CASCADE,
         source_item_id INTEGER NOT NULL REFERENCES "${schema}".inventory_items(id),
         destination_item_id INTEGER REFERENCES "${schema}".inventory_items(id),
         meters NUMERIC(12, 3) NOT NULL,
         item_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
         created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
         updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
       )`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_stock_transfers_status_created
       ON "${schema}".stock_transfers (status, created_at)`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_stock_transfers_from_branch
       ON "${schema}".stock_transfers (from_branch_id, status)`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_stock_transfers_to_branch
       ON "${schema}".stock_transfers (to_branch_id, status)`
    );
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer
       ON "${schema}".stock_transfer_items (transfer_id)`
    );
    await sequelize.query(
      `UPDATE "${schema}".refund_items ri
       SET cost_per_meter_snapshot = COALESCE(it.cost_per_meter_snapshot, 0)
       FROM "${schema}".invoice_items it
       WHERE ri.invoice_item_id = it.id
         AND ri.cost_per_meter_snapshot = 0
         AND COALESCE(it.cost_per_meter_snapshot, 0) > 0`
    );
    await sequelize.query(
      `ALTER TABLE "${schema}".stock_transfer_items
       ADD COLUMN IF NOT EXISTS cost_per_meter NUMERIC(15, 3) NOT NULL DEFAULT 0`
    );
    await sequelize.query(
      `UPDATE "${schema}".stock_transfer_items
       SET cost_per_meter = COALESCE(NULLIF(item_snapshot->>'cost_per_meter', '')::numeric, 0)
       WHERE cost_per_meter = 0
         AND COALESCE(NULLIF(item_snapshot->>'cost_per_meter', '')::numeric, 0) > 0`
    );
  } catch (error) {
    logger.error("Tenant migration failed", {
      component: "schema.manager",
      schema,
      error: error?.message,
    });
    throw error;
  }
};
