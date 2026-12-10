import { DataTypes } from "sequelize";
import sequelize from "../../config/database.js";

const CustomerTagAssignment = sequelize.define(
  "CustomerTagAssignment",
  {
    customer_id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      allowNull: false,
    },
    tag_id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      allowNull: false,
    },
  },
  {
    tableName: "customer_tag_assignments",
    underscored: true,
    timestamps: true,
    createdAt: "created_at",
    updatedAt: false,
    indexes: [
      {
        name: "idx_customer_tag_assignments_tag_customer",
        fields: ["tag_id", "customer_id"],
      },
    ],
  },
);

export default CustomerTagAssignment;
