import { DataTypes } from "sequelize";
import sequelize from "../../config/database.js";

const RefundItem = sequelize.define(
  "RefundItem",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    refund_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    invoice_item_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    inventory_item_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    meters: {
      type: DataTypes.DECIMAL(12, 3),
      allowNull: false,
      defaultValue: 0,
    },
    quantity_refunded: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },
    amount_refunded: {
      type: DataTypes.DECIMAL(15, 3),
      allowNull: false,
    },
    cost_per_meter_snapshot: {
      type: DataTypes.DECIMAL(15, 3),
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    tableName: "refund_items",
    underscored: true,
    timestamps: false,
    indexes: [
      { name: "idx_refund_items_refund", fields: ["refund_id"] },
      { name: "idx_refund_items_invoice_item", fields: ["invoice_item_id"] },
      { name: "idx_refund_items_inventory_item", fields: ["inventory_item_id"] },
    ],
  }
);

export default RefundItem;
