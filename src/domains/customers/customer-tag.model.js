import { DataTypes } from "sequelize";
import sequelize from "../../config/database.js";

const CustomerTag = sequelize.define(
  "CustomerTag",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    name: {
      type: DataTypes.STRING(40),
      allowNull: false,
    },
    normalized_name: {
      type: DataTypes.STRING(60),
      allowNull: false,
    },
    color: {
      type: DataTypes.STRING(7),
      allowNull: false,
      defaultValue: "#0ea5e9",
    },
    created_by: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
  },
  {
    tableName: "customer_tags",
    underscored: true,
    timestamps: true,
    indexes: [
      {
        name: "idx_customer_tags_normalized_name",
        unique: true,
        fields: ["normalized_name"],
      },
    ],
  },
);

export default CustomerTag;
