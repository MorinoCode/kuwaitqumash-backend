import { DataTypes } from "sequelize";
import sequelize from "../../config/database.js";

const InventoryItemBranch = sequelize.define(
  "InventoryItemBranch",
  {
    inventory_item_id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      allowNull: false,
    },
    branch_id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      allowNull: false,
    },
  },
  {
    tableName: "inventory_item_branches",
    underscored: true,
    timestamps: true,
    createdAt: "created_at",
    updatedAt: false,
    indexes: [
      {
        name: "idx_inventory_item_branches_branch_item",
        fields: ["branch_id", "inventory_item_id"],
      },
    ],
  },
);

export default InventoryItemBranch;
