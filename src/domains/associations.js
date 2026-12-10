import Branch from "./store/branch.model.js";
import User from "./auth/user.model.js";
import Customer from "./customers/customer.model.js";
import CustomerTag from "./customers/customer-tag.model.js";
import CustomerTagAssignment from "./customers/customer-tag-assignment.model.js";
import InventoryItem from "./inventory/item.model.js";
import InventoryItemBranch from "./inventory/item-branch.model.js";
import StockTransfer from "./inventory/stock-transfer.model.js";
import StockTransferItem from "./inventory/stock-transfer-item.model.js";
import CustomInventoryOption from "./inventory/custom-option.model.js";
import Invoice from "./sales/invoice.model.js";
import InvoiceItem from "./sales/invoice-item.model.js";
import InvoicePayment from "./sales/payment.model.js";
import Refund from "./sales/refund.model.js";
import RefundItem from "./sales/refund-item.model.js";
import RefundPayment from "./sales/refund-payment.model.js";

let associationsApplied = false;

/**
 * Registers all multi-tenant model associations idempotently.
 * This ensures that express routes, background workers (dashboard-worker),
 * and CLI migration scripts share the identical Sequelize association graph.
 */
export const applyAssociations = () => {
  if (associationsApplied) return;
  associationsApplied = true;

  // Branch <-> User
  User.belongsTo(Branch, { foreignKey: "branch_id", as: "branch" });
  Branch.hasMany(User, { foreignKey: "branch_id" });

  // Customer <-> CustomerTag (many-to-many)
  Customer.belongsToMany(CustomerTag, {
    through: CustomerTagAssignment,
    foreignKey: "customer_id",
    otherKey: "tag_id",
    as: "tags",
    onDelete: "CASCADE",
  });
  CustomerTag.belongsToMany(Customer, {
    through: CustomerTagAssignment,
    foreignKey: "tag_id",
    otherKey: "customer_id",
    as: "customers",
    onDelete: "CASCADE",
  });

  // Customer <-> Invoice
  Invoice.belongsTo(Customer, { foreignKey: "customer_id", as: "customer" });
  Customer.hasMany(Invoice, { foreignKey: "customer_id" });

  // User <-> Invoice
  Invoice.belongsTo(User, { foreignKey: "created_by", as: "creator" });
  User.hasMany(Invoice, { foreignKey: "created_by" });

  // Branch <-> Invoice
  Invoice.belongsTo(Branch, { foreignKey: "branch_id", as: "branch" });
  Branch.hasMany(Invoice, { foreignKey: "branch_id" });

  // Invoice <-> InvoiceItem
  Invoice.hasMany(InvoiceItem, { foreignKey: "invoice_id", as: "items" });
  InvoiceItem.belongsTo(Invoice, { foreignKey: "invoice_id" });

  // Invoice <-> InvoicePayment
  Invoice.hasMany(InvoicePayment, { foreignKey: "invoice_id", as: "payments" });
  InvoicePayment.belongsTo(Invoice, { foreignKey: "invoice_id" });

  // Invoice <-> Refund
  Invoice.hasMany(Refund, { foreignKey: "invoice_id", as: "refunds" });
  Refund.belongsTo(Invoice, { foreignKey: "invoice_id", as: "invoice" });

  // Branch / User <-> Refund
  Refund.belongsTo(Branch, { foreignKey: "branch_id", as: "branch" });
  Branch.hasMany(Refund, { foreignKey: "branch_id" });
  Refund.belongsTo(User, { foreignKey: "created_by", as: "creator" });
  User.hasMany(Refund, { foreignKey: "created_by" });

  // Refund <-> RefundItem
  Refund.hasMany(RefundItem, { foreignKey: "refund_id", as: "items" });
  RefundItem.belongsTo(Refund, { foreignKey: "refund_id" });
  RefundItem.belongsTo(InvoiceItem, {
    foreignKey: "invoice_item_id",
    as: "invoice_item",
  });
  RefundItem.belongsTo(InventoryItem, {
    foreignKey: "inventory_item_id",
    as: "inventory_item",
  });

  // Refund <-> RefundPayment
  Refund.hasMany(RefundPayment, { foreignKey: "refund_id", as: "payments" });
  RefundPayment.belongsTo(Refund, { foreignKey: "refund_id" });

  // Branch <-> InventoryItem
  InventoryItem.belongsTo(Branch, { foreignKey: "branch_id", as: "branch" });
  Branch.hasMany(InventoryItem, { foreignKey: "branch_id" });
  InventoryItem.belongsToMany(Branch, {
    through: InventoryItemBranch,
    foreignKey: "inventory_item_id",
    otherKey: "branch_id",
    as: "shared_branches",
    onDelete: "CASCADE",
  });
  Branch.belongsToMany(InventoryItem, {
    through: InventoryItemBranch,
    foreignKey: "branch_id",
    otherKey: "inventory_item_id",
    as: "shared_inventory_items",
    onDelete: "CASCADE",
  });

  // InventoryItem <-> InvoiceItem
  InvoiceItem.belongsTo(InventoryItem, {
    foreignKey: "inventory_item_id",
    as: "inventory_item",
  });
  InventoryItem.hasMany(InvoiceItem, {
    foreignKey: "inventory_item_id",
    as: "InvoiceItems",
  });

  // StockTransfer <-> Branch / User / StockTransferItem
  StockTransfer.belongsTo(Branch, {
    foreignKey: "from_branch_id",
    as: "from_branch",
  });
  StockTransfer.belongsTo(Branch, {
    foreignKey: "to_branch_id",
    as: "to_branch",
  });
  StockTransfer.belongsTo(User, {
    foreignKey: "created_by",
    as: "creator",
  });
  StockTransfer.belongsTo(User, {
    foreignKey: "received_by",
    as: "receiver",
  });
  StockTransfer.belongsTo(User, {
    foreignKey: "cancelled_by",
    as: "canceller",
  });
  StockTransfer.hasMany(StockTransferItem, {
    foreignKey: "transfer_id",
    as: "items",
    onDelete: "CASCADE",
  });
  StockTransferItem.belongsTo(StockTransfer, {
    foreignKey: "transfer_id",
    as: "transfer",
  });
  StockTransferItem.belongsTo(InventoryItem, {
    foreignKey: "source_item_id",
    as: "source_item",
  });
  StockTransferItem.belongsTo(InventoryItem, {
    foreignKey: "destination_item_id",
    as: "destination_item",
  });
};

// Automatically apply when module is loaded
applyAssociations();

export {
  Branch,
  User,
  Customer,
  CustomerTag,
  CustomerTagAssignment,
  InventoryItem,
  InventoryItemBranch,
  CustomInventoryOption,
  Invoice,
  InvoiceItem,
  InvoicePayment,
  Refund,
  RefundItem,
  RefundPayment,
};

