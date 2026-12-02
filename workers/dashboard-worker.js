import "../src/config/env.js";
import sequelize from "../src/config/database.js";
import { cacheSet, isRedisAvailable, ensureRedisConnected } from "../src/config/redis.js";
import logger from "../src/utils/logger.js";
import cron from "node-cron";
import "../src/domains/associations.js";
import Tenant from "../src/domains/platform/tenant.model.js";
import Invoice from "../src/domains/sales/invoice.model.js";
import InventoryItem from "../src/domains/inventory/item.model.js";
import User from "../src/domains/auth/user.model.js";
import Branch from "../src/domains/store/branch.model.js";
import Customer from "../src/domains/customers/customer.model.js";
import WhatsappConfig from "../src/domains/platform/whatsapp.config.model.js";
import { Op, Sequelize } from "sequelize";
import {
  startOfKuwaitDay,
  daysAgoKuwaitStart,
} from "../src/utils/kuwaitTime.js";
import { formatFils, toFils } from "../src/utils/filsMath.js";

const CACHE_TTL = {
  TODAY: 3600,
  WEEKLY: 86400,
  MONTHLY: 86400 * 7,
  LOW_STOCK: 3600,
};

const FINALIZED_INVOICE_STATUSES = [
  "Paid",
  "Partially Paid",
  "Unpaid",
  "Partially Refunded",
  "Refunded",
];
const FINALIZED_INVOICE_STATUSES_SQL =
  "'Paid', 'Partially Paid', 'Unpaid', 'Partially Refunded', 'Refunded'";
const KUWAIT_TREND_DATE_EXPR = Sequelize.literal(
  "DATE(created_at AT TIME ZONE 'Asia/Kuwait')",
);

const aggregateOwnerDashboard = async (tenant) => {
  try {
    const schema = tenant.db_schema;
    const todayStart = startOfKuwaitDay(new Date());
    const weekStart = daysAgoKuwaitStart(7);
    const monthStart = daysAgoKuwaitStart(30);

    const [
      [periodTotals = {}],
      [periodRefunds = {}],
      [periodCost = {}],
      [inventoryTotals = {}],
      activeBranches,
      whatsappConfig,
      salesTrend7Days,
      salesTrend30Days,
      branchSales,
      categoryFabricSales,
      fabricSales,
      topItemsRevenue,
      topCustomers,
      lowStockItems,
    ] = await Promise.all([
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(inv.total_amount), 0) AS total_sales,
          COALESCE(SUM(inv.total_meters), 0) AS total_meters,
          COUNT(*)::int AS invoice_count
        FROM "${schema}".invoices inv
        WHERE inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        `,
        {
          replacements: { todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(r.total_amount), 0) AS refunded_amount,
          COALESCE((
            SELECT SUM(COALESCE(ri.meters, 0) * COALESCE(ri.quantity_refunded, 1))
            FROM "${schema}".refund_items ri
            INNER JOIN "${schema}".refunds r2 ON ri.refund_id = r2.id
            INNER JOIN "${schema}".invoices inv2 ON r2.invoice_id = inv2.id
            WHERE r2.created_at >= :todayStart
              AND inv2.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
              AND r2.status = 'Completed'
          ), 0) AS refunded_meters,
          COALESCE((
            SELECT SUM(COALESCE(NULLIF(ri.cost_per_meter_snapshot, 0), it.cost_per_meter_snapshot, ii.cost_per_meter, 0) * COALESCE(ri.meters, 0) * COALESCE(ri.quantity_refunded, 1))
            FROM "${schema}".refund_items ri
            INNER JOIN "${schema}".refunds r2 ON ri.refund_id = r2.id
            INNER JOIN "${schema}".invoices inv2 ON r2.invoice_id = inv2.id
            LEFT JOIN "${schema}".invoice_items it ON ri.invoice_item_id = it.id
            LEFT JOIN "${schema}".inventory_items ii ON ri.inventory_item_id = ii.id
            WHERE r2.created_at >= :todayStart
              AND inv2.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
              AND r2.status = 'Completed'
          ), 0) AS refunded_cost
        FROM "${schema}".refunds r
        INNER JOIN "${schema}".invoices inv ON r.invoice_id = inv.id
        WHERE r.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
          AND r.status = 'Completed'
        `,
        {
          replacements: { todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(
            COALESCE(it.cost_per_meter_snapshot, 0) * COALESCE(it.meters, 0) * COALESCE(it.quantity, 1)
          ), 0) AS total_cost
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        WHERE inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        `,
        {
          replacements: { todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          COALESCE((
            SELECT SUM(
              COALESCE(length_m, 0) * COALESCE(cost_per_meter, 0) * COALESCE(quantity, 1)
            )
            FROM "${schema}".inventory_items
            WHERE status IN ('In Stock', 'Reserved')
          ), 0) + COALESCE((
            SELECT SUM(
              COALESCE(
                NULLIF(sti.cost_per_meter, 0),
                NULLIF(sti.item_snapshot->>'cost_per_meter', '')::numeric,
                src.cost_per_meter,
                0
              ) * COALESCE(sti.meters, 0)
            )
            FROM "${schema}".stock_transfer_items sti
            INNER JOIN "${schema}".stock_transfers st ON sti.transfer_id = st.id
            LEFT JOIN "${schema}".inventory_items src ON sti.source_item_id = src.id
            WHERE st.status = 'pending'
          ), 0) AS total_inventory_value
        `,
        {
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      Branch.schema(schema).count(),
      WhatsappConfig.findOne({
        where: { tenant_slug: tenant.slug },
      }),
      Invoice.schema(schema).findAll({
        where: {
          createdAt: { [Op.gte]: weekStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          [KUWAIT_TREND_DATE_EXPR, "date"],
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "revenue"],
        ],
        group: [KUWAIT_TREND_DATE_EXPR],
        order: [[KUWAIT_TREND_DATE_EXPR, "ASC"]],
        raw: true,
      }),
      Invoice.schema(schema).findAll({
        where: {
          createdAt: { [Op.gte]: monthStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          [KUWAIT_TREND_DATE_EXPR, "date"],
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "revenue"],
        ],
        group: [KUWAIT_TREND_DATE_EXPR],
        order: [[KUWAIT_TREND_DATE_EXPR, "ASC"]],
        raw: true,
      }),
      Invoice.schema(schema).findAll({
        where: {
          createdAt: { [Op.gte]: todayStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          "branch_id",
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "total_sales"],
        ],
        include: [
          { model: Branch.schema(schema), as: "branch", attributes: ["name"] },
        ],
        group: ["branch_id", "branch.id", "branch.name"],
        raw: true,
        nest: true,
      }),
      sequelize.query(
        `
        SELECT
          CONCAT(it.fabric_type, ' · ', COALESCE(ii.pattern, '')) AS name,
          ii.pattern,
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          SUM(COALESCE(it.cost_per_meter_snapshot, 0) * COALESCE(it.meters, 0) * COALESCE(it.quantity, 1)) AS cost,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        INNER JOIN "${schema}".inventory_items ii ON it.inventory_item_id = ii.id
        WHERE inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY it.fabric_type, ii.pattern
        ORDER BY revenue DESC
      `,
        {
          replacements: { todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        WHERE inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY it.fabric_type
        ORDER BY it.fabric_type ASC
      `,
        {
          replacements: { todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          ii.id,
          ii.item_name AS name,
          ii.pattern,
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          SUM(COALESCE(it.cost_per_meter_snapshot, 0) * COALESCE(it.meters, 0) * COALESCE(it.quantity, 1)) AS cost,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        INNER JOIN "${schema}".inventory_items ii ON it.inventory_item_id = ii.id
        WHERE inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY ii.id, ii.item_name, ii.pattern, it.fabric_type
        ORDER BY revenue DESC
        LIMIT 5
      `,
        {
          replacements: { todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      Invoice.schema(schema).findAll({
        where: {
          createdAt: { [Op.gte]: todayStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          "customer_id",
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "total_value"],
        ],
        include: [
          {
            model: Customer.schema(schema),
            as: "customer",
            attributes: ["full_name"],
          },
        ],
        group: ["customer_id", "customer.id", "customer.full_name"],
        order: [[Sequelize.fn("sum", Sequelize.col("total_amount")), "DESC"]],
        limit: 5,
        raw: true,
        nest: true,
      }),
      InventoryItem.schema(schema).findAll({
        where: {
          status: "In Stock",
          quantity: { [Op.lte]: Sequelize.col("min_stock_level") },
        },
        attributes: [
          "id",
          "item_name",
          "pattern",
          "quantity",
          "min_stock_level",
        ],
        limit: 20,
      }),
    ]);

    const totalSalesFils = Math.max(
      0,
      toFils(periodTotals.total_sales) - toFils(periodRefunds.refunded_amount),
    );
    const totalMetersToday = Math.max(
      0,
      parseFloat(periodTotals.total_meters || 0) - parseFloat(periodRefunds.refunded_meters || 0),
    );
    const invoiceCountToday = parseInt(periodTotals.invoice_count || 0, 10);
    const totalCostFils = Math.max(
      0,
      toFils(periodCost.total_cost) - toFils(periodRefunds.refunded_cost),
    );
    const netProfitFils = totalSalesFils - totalCostFils;
    const avgSaleValueFils =
      invoiceCountToday > 0 ? Math.round(totalSalesFils / invoiceCountToday) : 0;
    const totalInventoryValueFils = toFils(inventoryTotals.total_inventory_value);

    const categoryFabricWithProfit = categoryFabricSales.map((item) => ({
      name: item.name,
      pattern: item.pattern,
      fabric_type: item.fabric_type,
      revenue: parseFloat(item.revenue || 0),
      profit: parseFloat(item.revenue || 0) - parseFloat(item.cost || 0),
      quantity: parseInt(item.quantity || 0, 10),
    }));

    const topItemsWithProfit = topItemsRevenue.map((item) => ({
      id: item.id,
      name: item.name,
      pattern: item.pattern,
      fabric_type: item.fabric_type,
      revenue: parseFloat(item.revenue || 0),
      profit: parseFloat(item.revenue || 0) - parseFloat(item.cost || 0),
      quantity: parseInt(item.quantity || 0, 10),
    }));

    const dashboardData = {
      kpi: {
        total_sales: formatFils(totalSalesFils),
        net_profit: formatFils(netProfitFils),
        total_meters: totalMetersToday.toFixed(3),
        avg_sale_value: formatFils(avgSaleValueFils),
        total_inventory_value: formatFils(totalInventoryValueFils),
        active_branches: activeBranches,
        whatsapp_status: whatsappConfig?.session_status || "DISCONNECTED",
      },
      charts: {
        sales_trend_7d: salesTrend7Days.map((d) => ({
          date: d.date,
          revenue: parseFloat(d.revenue || 0),
        })),
        sales_trend_30d: salesTrend30Days.map((d) => ({
          date: d.date,
          revenue: parseFloat(d.revenue || 0),
        })),
        sales_by_branch: branchSales.map((b) => ({
          name: b.branch?.name || "Unknown",
          revenue: parseFloat(b.total_sales || 0),
        })),
        sales_by_category_fabric: categoryFabricWithProfit,
        sales_by_fabric: fabricSales.map((k) => ({
          fabric_type: k.fabric_type,
          revenue: parseFloat(k.revenue || 0),
          quantity: parseInt(k.quantity || 0),
        })),
        top_5_items_revenue: topItemsWithProfit,
        top_5_customers: topCustomers.map((c) => ({
          name: c.customer?.full_name || "Unknown",
          value: parseFloat(c.total_value || 0),
        })),
      },
      alerts: {
        low_stock_items: lowStockItems.map((i) => ({
          id: i.id,
          name: i.item_name,
          pattern: i.pattern,
          quantity: i.quantity,
          min_stock_level: i.min_stock_level,
        })),
      },
      last_updated: new Date().toISOString(),
    };

    // Store under worker-owned key so we never overwrite the 8-day rolling `:today:today` controller cache.
    const cacheKey = `dashboard:owner:${tenant.slug}`;
    await cacheSet(cacheKey, dashboardData, CACHE_TTL.TODAY);

    logger.info("Owner dashboard aggregated", {
      component: "worker",
      tenant: tenant.slug,
      cacheKey,
    });

    return dashboardData;
  } catch (error) {
    logger.error("Owner dashboard aggregation error", {
      component: "worker",
      tenant: tenant.slug,
      error: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
};

const aggregateManagerDashboard = async (tenant, branchId) => {
  try {
    const schema = tenant.db_schema;
    const todayStart = startOfKuwaitDay(new Date());
    const weekStart = daysAgoKuwaitStart(7);
    const monthStart = daysAgoKuwaitStart(30);

    const [
      [branchTotals = {}],
      [branchRefunds = {}],
      [branchCost = {}],
      salesTrend7Days,
      salesTrend30Days,
      categoryFabricSales,
      fabricSales,
      staffPerformanceToday,
      staffPerformanceWeek,
      staffPerformanceMonth,
      topItemsRevenue,
      topCustomers,
      lowStockItems,
    ] = await Promise.all([
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(inv.total_amount), 0) AS total_sales,
          COALESCE(SUM(inv.total_meters), 0) AS total_meters,
          COUNT(*)::int AS invoice_count
        FROM "${schema}".invoices inv
        WHERE inv.branch_id = :branchId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        `,
        {
          replacements: { branchId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(r.total_amount), 0) AS refunded_amount,
          COALESCE((
            SELECT SUM(COALESCE(ri.meters, 0) * COALESCE(ri.quantity_refunded, 1))
            FROM "${schema}".refund_items ri
            INNER JOIN "${schema}".refunds r2 ON ri.refund_id = r2.id
            INNER JOIN "${schema}".invoices inv2 ON r2.invoice_id = inv2.id
            WHERE inv2.branch_id = :branchId
              AND r2.created_at >= :todayStart
              AND inv2.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
              AND r2.status = 'Completed'
          ), 0) AS refunded_meters,
          COALESCE((
            SELECT SUM(COALESCE(NULLIF(ri.cost_per_meter_snapshot, 0), it.cost_per_meter_snapshot, ii.cost_per_meter, 0) * COALESCE(ri.meters, 0) * COALESCE(ri.quantity_refunded, 1))
            FROM "${schema}".refund_items ri
            INNER JOIN "${schema}".refunds r2 ON ri.refund_id = r2.id
            INNER JOIN "${schema}".invoices inv2 ON r2.invoice_id = inv2.id
            LEFT JOIN "${schema}".invoice_items it ON ri.invoice_item_id = it.id
            LEFT JOIN "${schema}".inventory_items ii ON ri.inventory_item_id = ii.id
            WHERE inv2.branch_id = :branchId
              AND r2.created_at >= :todayStart
              AND inv2.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
              AND r2.status = 'Completed'
          ), 0) AS refunded_cost
        FROM "${schema}".refunds r
        INNER JOIN "${schema}".invoices inv ON r.invoice_id = inv.id
        WHERE inv.branch_id = :branchId
          AND r.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
          AND r.status = 'Completed'
        `,
        {
          replacements: { branchId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(
            COALESCE(it.cost_per_meter_snapshot, 0) * COALESCE(it.meters, 0) * COALESCE(it.quantity, 1)
          ), 0) AS total_cost
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        WHERE inv.branch_id = :branchId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        `,
        {
          replacements: { branchId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      Invoice.schema(schema).findAll({
        where: {
          branch_id: branchId,
          createdAt: { [Op.gte]: weekStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          [KUWAIT_TREND_DATE_EXPR, "date"],
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "revenue"],
        ],
        group: [KUWAIT_TREND_DATE_EXPR],
        order: [[KUWAIT_TREND_DATE_EXPR, "ASC"]],
        raw: true,
      }),
      Invoice.schema(schema).findAll({
        where: {
          branch_id: branchId,
          createdAt: { [Op.gte]: monthStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          [KUWAIT_TREND_DATE_EXPR, "date"],
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "revenue"],
        ],
        group: [KUWAIT_TREND_DATE_EXPR],
        order: [[KUWAIT_TREND_DATE_EXPR, "ASC"]],
        raw: true,
      }),
      sequelize.query(
        `
        SELECT
          CONCAT(it.fabric_type, ' · ', COALESCE(ii.pattern, '')) AS name,
          ii.pattern,
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        INNER JOIN "${schema}".inventory_items ii ON it.inventory_item_id = ii.id
        WHERE inv.branch_id = :branchId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY it.fabric_type, ii.pattern
        ORDER BY revenue DESC
      `,
        {
          replacements: { branchId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        WHERE inv.branch_id = :branchId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY it.fabric_type
        ORDER BY it.fabric_type ASC
      `,
        {
          replacements: { branchId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      Invoice.schema(schema).findAll({
        where: {
          branch_id: branchId,
          createdAt: { [Op.gte]: todayStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          "created_by",
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "total_sales"],
          [Sequelize.fn("count", Sequelize.col("id")), "invoice_count"],
        ],
        include: [
          {
            model: User.schema(schema),
            as: "creator",
            attributes: ["full_name"],
          },
        ],
        group: ["created_by", "creator.id", "creator.full_name"],
        order: [[Sequelize.fn("sum", Sequelize.col("total_amount")), "DESC"]],
        raw: true,
        nest: true,
      }),
      Invoice.schema(schema).findAll({
        where: {
          branch_id: branchId,
          createdAt: { [Op.gte]: weekStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          "created_by",
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "total_sales"],
          [Sequelize.fn("count", Sequelize.col("id")), "invoice_count"],
        ],
        include: [
          {
            model: User.schema(schema),
            as: "creator",
            attributes: ["full_name"],
          },
        ],
        group: ["created_by", "creator.id", "creator.full_name"],
        order: [[Sequelize.fn("sum", Sequelize.col("total_amount")), "DESC"]],
        raw: true,
        nest: true,
      }),
      Invoice.schema(schema).findAll({
        where: {
          branch_id: branchId,
          createdAt: { [Op.gte]: monthStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          "created_by",
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "total_sales"],
          [Sequelize.fn("count", Sequelize.col("id")), "invoice_count"],
        ],
        include: [
          {
            model: User.schema(schema),
            as: "creator",
            attributes: ["full_name"],
          },
        ],
        group: ["created_by", "creator.id", "creator.full_name"],
        order: [[Sequelize.fn("sum", Sequelize.col("total_amount")), "DESC"]],
        raw: true,
        nest: true,
      }),
      sequelize.query(
        `
        SELECT
          ii.id,
          ii.item_name AS name,
          ii.pattern,
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        INNER JOIN "${schema}".inventory_items ii ON it.inventory_item_id = ii.id
        WHERE inv.branch_id = :branchId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY ii.id, ii.item_name, ii.pattern, it.fabric_type
        ORDER BY revenue DESC
        LIMIT 5
      `,
        {
          replacements: { branchId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      Invoice.schema(schema).findAll({
        where: {
          branch_id: branchId,
          createdAt: { [Op.gte]: todayStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          "customer_id",
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "total_value"],
        ],
        include: [
          {
            model: Customer.schema(schema),
            as: "customer",
            attributes: ["full_name"],
          },
        ],
        group: ["customer_id", "customer.id", "customer.full_name"],
        order: [[Sequelize.fn("sum", Sequelize.col("total_amount")), "DESC"]],
        limit: 5,
        raw: true,
        nest: true,
      }),
      InventoryItem.schema(schema).findAll({
        where: {
          branch_id: branchId,
          status: "In Stock",
          quantity: { [Op.lte]: Sequelize.col("min_stock_level") },
        },
        attributes: [
          "id",
          "item_name",
          "pattern",
          "quantity",
          "min_stock_level",
        ],
        limit: 20,
      }),
    ]);

    const branchSalesFils = Math.max(
      0,
      toFils(branchTotals.total_sales) - toFils(branchRefunds.refunded_amount),
    );
    const totalMetersToday = Math.max(
      0,
      parseFloat(branchTotals.total_meters || 0) - parseFloat(branchRefunds.refunded_meters || 0),
    );
    const invoiceCountToday = parseInt(branchTotals.invoice_count || 0, 10);
    const totalCostFils = Math.max(
      0,
      toFils(branchCost.total_cost) - toFils(branchRefunds.refunded_cost),
    );
    const netProfitFils = branchSalesFils - totalCostFils;
    const avgSaleValueFils =
      invoiceCountToday > 0 ? Math.round(branchSalesFils / invoiceCountToday) : 0;

    const dashboardData = {
      kpi: {
        branch_sales: formatFils(branchSalesFils),
        net_profit: formatFils(netProfitFils),
        total_meters: totalMetersToday.toFixed(3),
        invoice_count: invoiceCountToday,
        avg_sale_value: formatFils(avgSaleValueFils),
        low_stock_count: lowStockItems.length,
      },
      charts: {
        sales_trend_7d: salesTrend7Days.map((d) => ({
          date: d.date,
          revenue: parseFloat(d.revenue || 0),
        })),
        sales_trend_30d: salesTrend30Days.map((d) => ({
          date: d.date,
          revenue: parseFloat(d.revenue || 0),
        })),
        sales_by_category_fabric: categoryFabricSales.map((c) => ({
          name: c.name,
          revenue: parseFloat(c.revenue || 0),
          quantity: parseInt(c.quantity || 0),
        })),
        sales_by_fabric: fabricSales.map((k) => ({
          fabric_type: k.fabric_type,
          revenue: parseFloat(k.revenue || 0),
          quantity: parseInt(k.quantity || 0),
        })),
        staff_performance_today: staffPerformanceToday.map((s) => ({
          name: s.creator?.full_name || "Unknown",
          sales: parseFloat(s.total_sales || 0),
          invoices: parseInt(s.invoice_count || 0),
        })),
        staff_performance_week: staffPerformanceWeek.map((s) => ({
          name: s.creator?.full_name || "Unknown",
          sales: parseFloat(s.total_sales || 0),
          invoices: parseInt(s.invoice_count || 0),
        })),
        staff_performance_month: staffPerformanceMonth.map((s) => ({
          name: s.creator?.full_name || "Unknown",
          sales: parseFloat(s.total_sales || 0),
          invoices: parseInt(s.invoice_count || 0),
        })),
        top_5_items_revenue: topItemsRevenue.map((i) => ({
          id: i.id,
          name: i.name,
          pattern: i.pattern,
          fabric_type: i.fabric_type,
          revenue: parseFloat(i.revenue || 0),
          quantity: parseInt(i.quantity || 0),
        })),
        top_5_customers: topCustomers.map((c) => ({
          name: c.customer?.full_name || "Unknown",
          value: parseFloat(c.total_value || 0),
        })),
      },
      alerts: {
        low_stock_items: lowStockItems.map((i) => ({
          id: i.id,
          name: i.item_name,
          pattern: i.pattern,
          quantity: i.quantity,
          min_stock_level: i.min_stock_level,
        })),
      },
      last_updated: new Date().toISOString(),
    };

    // Store under worker-owned key so we never overwrite the 8-day rolling `:today:today` controller cache.
    const cacheKey = `dashboard:manager:${tenant.slug}:${branchId}`;
    await cacheSet(cacheKey, dashboardData, CACHE_TTL.TODAY);

    logger.info("Manager dashboard aggregated", {
      component: "worker",
      tenant: tenant.slug,
      branchId,
      cacheKey,
    });

    return dashboardData;
  } catch (error) {
    logger.error("Manager dashboard aggregation error", {
      component: "worker",
      tenant: tenant.slug,
      branchId,
      error: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
};

const aggregateSalesmanDashboard = async (tenant, userId) => {
  try {
    const schema = tenant.db_schema;
    const todayStart = startOfKuwaitDay(new Date());
    const weekStart = daysAgoKuwaitStart(7);

    const [
      [myTotals = {}],
      [myRefunds = {}],
      [itemsTotals = {}],
      salesTrend7Days,
      categoryFabricSales,
      fabricSales,
      topItems,
    ] = await Promise.all([
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(inv.total_amount), 0) AS my_sales_today,
          COALESCE(SUM(inv.total_meters), 0) AS my_meters_today,
          COUNT(*)::int AS invoice_count
        FROM "${schema}".invoices inv
        WHERE inv.created_by = :userId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        `,
        {
          replacements: { userId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          COALESCE(SUM(r.total_amount), 0) AS refunded_amount,
          COALESCE((
            SELECT SUM(COALESCE(ri.meters, 0) * COALESCE(ri.quantity_refunded, 1))
            FROM "${schema}".refund_items ri
            INNER JOIN "${schema}".refunds r2 ON ri.refund_id = r2.id
            INNER JOIN "${schema}".invoices inv2 ON r2.invoice_id = inv2.id
            WHERE inv2.created_by = :userId
              AND r2.created_at >= :todayStart
              AND inv2.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
              AND r2.status = 'Completed'
          ), 0) AS refunded_meters
        FROM "${schema}".refunds r
        INNER JOIN "${schema}".invoices inv ON r.invoice_id = inv.id
        WHERE inv.created_by = :userId
          AND r.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
          AND r.status = 'Completed'
        `,
        {
          replacements: { userId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT COUNT(*)::int AS items_sold
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        WHERE inv.created_by = :userId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        `,
        {
          replacements: { userId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      Invoice.schema(schema).findAll({
        where: {
          created_by: userId,
          createdAt: { [Op.gte]: weekStart },
          status: { [Op.in]: FINALIZED_INVOICE_STATUSES },
        },
        attributes: [
          [KUWAIT_TREND_DATE_EXPR, "date"],
          [Sequelize.fn("sum", Sequelize.col("total_amount")), "revenue"],
        ],
        group: [KUWAIT_TREND_DATE_EXPR],
        order: [[KUWAIT_TREND_DATE_EXPR, "ASC"]],
        raw: true,
      }),
      sequelize.query(
        `
        SELECT
          CONCAT(it.fabric_type, ' · ', COALESCE(ii.pattern, '')) AS name,
          ii.pattern,
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        INNER JOIN "${schema}".inventory_items ii ON it.inventory_item_id = ii.id
        WHERE inv.created_by = :userId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY it.fabric_type, ii.pattern
        ORDER BY revenue DESC
      `,
        {
          replacements: { userId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        WHERE inv.created_by = :userId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY it.fabric_type
        ORDER BY it.fabric_type ASC
      `,
        {
          replacements: { userId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
      sequelize.query(
        `
        SELECT
          ii.id,
          ii.item_name AS name,
          ii.pattern,
          it.fabric_type,
          SUM(it.total_price) AS revenue,
          COUNT(it.id) AS quantity
        FROM "${schema}".invoice_items it
        INNER JOIN "${schema}".invoices inv ON it.invoice_id = inv.id
        INNER JOIN "${schema}".inventory_items ii ON it.inventory_item_id = ii.id
        WHERE inv.created_by = :userId
          AND inv.created_at >= :todayStart
          AND inv.status IN (${FINALIZED_INVOICE_STATUSES_SQL})
        GROUP BY ii.id, ii.item_name, ii.pattern, it.fabric_type
        ORDER BY revenue DESC
        LIMIT 5
      `,
        {
          replacements: { userId, todayStart },
          type: sequelize.QueryTypes.SELECT,
        },
      ),
    ]);

    const mySalesFils = Math.max(
      0,
      toFils(myTotals.my_sales_today) - toFils(myRefunds.refunded_amount),
    );
    const myMetersToday = Math.max(
      0,
      parseFloat(myTotals.my_meters_today || 0) - parseFloat(myRefunds.refunded_meters || 0),
    );
    const myInvoiceCount = parseInt(myTotals.invoice_count || 0, 10);
    const itemsSoldCount = parseInt(itemsTotals.items_sold || 0, 10);
    const avgSaleValueFils =
      myInvoiceCount > 0 ? Math.round(mySalesFils / myInvoiceCount) : 0;

    const dashboardData = {
      kpi: {
        my_sales_today: formatFils(mySalesFils),
        my_meters_today: myMetersToday.toFixed(2),
        invoice_count: myInvoiceCount,
        items_sold_count: itemsSoldCount,
        avg_sale_value: formatFils(avgSaleValueFils),
      },
      charts: {
        sales_trend_7d: salesTrend7Days.map((d) => ({
          date: d.date,
          revenue: parseFloat(d.revenue || 0),
        })),
        sales_by_category_fabric: categoryFabricSales.map((c) => ({
          name: c.name,
          revenue: parseFloat(c.revenue || 0),
          quantity: parseInt(c.quantity || 0),
        })),
        sales_by_fabric: fabricSales.map((k) => ({
          fabric_type: k.fabric_type,
          revenue: parseFloat(k.revenue || 0),
          quantity: parseInt(k.quantity || 0),
        })),
        top_5_items: topItems.map((i) => ({
          id: i.id,
          name: i.name,
          pattern: i.pattern,
          fabric_type: i.fabric_type,
          revenue: parseFloat(i.revenue || 0),
          quantity: parseInt(i.quantity || 0),
        })),
      },
      last_updated: new Date().toISOString(),
    };

    const cacheKey = `dashboard:salesman:${tenant.slug}:${userId}`;
    await cacheSet(cacheKey, dashboardData, CACHE_TTL.TODAY);

    logger.info("Salesman dashboard aggregated", {
      component: "worker",
      tenant: tenant.slug,
      userId,
      cacheKey,
    });

    return dashboardData;
  } catch (error) {
    logger.error("Salesman dashboard aggregation error", {
      component: "worker",
      tenant: tenant.slug,
      userId,
      error: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
};

const processAllTenants = async () => {
  try {
    const tenants = await Tenant.findAll({
      where: { subscription_status: "active" },
    });

    logger.info("Processing all tenants", {
      component: "worker",
      tenantCount: tenants.length,
    });

    for (const tenant of tenants) {
      try {

        await aggregateOwnerDashboard(tenant);

        const branches = await Branch.schema(tenant.db_schema).findAll();

        for (const branch of branches) {
          await aggregateManagerDashboard(tenant, branch.id);
        }

        const salesmen = await User.schema(tenant.db_schema).findAll({
          where: { role: "sales_man" },
        });

        for (const salesman of salesmen) {
          await aggregateSalesmanDashboard(tenant, salesman.id);
        }
      } catch (error) {
        logger.error("Tenant processing error", {
          component: "worker",
          tenant: tenant.slug,
          error: error?.message,
        });

      }
    }

    logger.info("All tenants processed", { component: "worker" });
  } catch (error) {
    logger.error("Process all tenants error", {
      component: "worker",
      error: error?.message,
      stack: error?.stack,
    });
  }
};

const main = async () => {
  try {
    logger.info("Dashboard Worker starting", { component: "worker" });

    await sequelize.authenticate();
    logger.info("Database connected", { component: "worker" });

    await ensureRedisConnected(2000);
    if (isRedisAvailable()) {
      logger.info("Redis available, caching enabled", { component: "worker" });
    } else {
      logger.debug("Redis not available, will use database fallback", {
        component: "worker",
      });
    }

    await processAllTenants();

    cron.schedule("0 2 * * *", async () => {
      logger.info("Running nightly aggregation", { component: "worker" });
      await processAllTenants();
    });

    cron.schedule("0 * * * *", async () => {
      logger.info("Running hourly aggregation", { component: "worker" });
      await processAllTenants();
    });

    logger.info("Dashboard Worker scheduled", { component: "worker" });
    logger.info("Worker running...", { component: "worker" });
  } catch (error) {
    logger.error("Worker startup error", {
      component: "worker",
      error: error?.message,
      stack: error?.stack,
    });
    process.exit(1);
  }
};

process.on("SIGTERM", async () => {
  logger.info("SIGTERM received, shutting down gracefully", {
    component: "worker",
  });
  await sequelize.close();
  process.exit(0);
});

process.on("SIGINT", async () => {
  logger.info("SIGINT received, shutting down gracefully", {
    component: "worker",
  });
  await sequelize.close();
  process.exit(0);
});

main();
