import { DataTypes } from 'sequelize';
import sequelize from '../../config/database.js';

const InvoicePayment = sequelize.define('InvoicePayment', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  invoice_id: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  method: {
    type: DataTypes.ENUM('Cash', 'K-Net', 'Visa/Master', 'Link', 'Cheque'),
    allowNull: false
  },
  amount: {
    type: DataTypes.DECIMAL(15, 3),
    allowNull: false
  },
  reference_number: {
    type: DataTypes.STRING,
    allowNull: true
  }
}, {
  tableName: 'invoice_payments',
  underscored: true,
  timestamps: true,
  indexes: [
    { name: 'idx_invoice_payments_invoice', fields: ['invoice_id'] },
    { name: 'idx_invoice_payments_created_at', fields: ['created_at'] },
    { name: 'idx_invoice_payments_method_created', fields: ['method', 'created_at'] }
  ]
});

export default InvoicePayment;
