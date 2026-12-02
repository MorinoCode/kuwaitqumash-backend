import { DataTypes } from "sequelize";
import sequelize from "../../config/database.js";

const StockTransferItem = sequelize.define(
  "StockTransferItem",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    transfer_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "stock_transfers",
        key: "id",
      },
      onDelete: "CASCADE",
    },
    source_item_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "inventory_items",
        key: "id",
      },
    },
    destination_item_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "inventory_items",
        key: "id",
      },
    },
    meters: {
      type: DataTypes.DECIMAL(12, 3),
      allowNull: false,
    },
    cost_per_meter: {
      type: DataTypes.DECIMAL(15, 3),
      allowNull: false,
      defaultValue: 0,
    },
    item_snapshot: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
  },
  {
    tableName: "stock_transfer_items",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    indexes: [
      { fields: ["transfer_id"] },
      { fields: ["source_item_id"] },
      { fields: ["destination_item_id"] },
    ],
  },
);

export default StockTransferItem;
