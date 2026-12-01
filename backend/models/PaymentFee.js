const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const Purchase = require("./Purchase");

// Lo que la pasarela descontó de un pago aprobado: comisión, financiación de cuotas,
// impuestos retenidos y lo que le quedó al vendedor. Solo informa (no cambia la compra
// ni los totalizadores). Una fila por compra; se completa al llegar el webhook o al
// pedirlo desde el panel (utils/paymentFees.js). Tabla aparte: no toca columnas existentes
const PaymentFee = sequelize.define(
  "PaymentFee",
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    purchaseId: {
      type: DataTypes.UUID,
      allowNull: false,
      unique: true,
    },
    eventId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    provider: {
      type: DataTypes.STRING(20),
      allowNull: false,
    },
    // Id del pago en la pasarela (en Mercado Pago, el número de operación)
    paymentId: {
      type: DataTypes.STRING(40),
      allowNull: true,
    },
    // Lo que pagó el comprador
    grossAmount: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
    },
    // Comisión de la pasarela (como la informa: en Mercado Pago incluye el IVA de la comisión)
    gatewayFee: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Costo de cuotas sin interés que absorbe el vendedor
    financingFee: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Impuestos retenidos al vendedor (Ingresos Brutos, etc.) más lo descontado sin detalle
    taxes: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Lo que recibe el vendedor. null = la pasarela no lo informó
    netAmount: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: true,
    },
    // [{ label, name, amount }]: cada descuento por separado, con el nombre de la pasarela
    details: {
      type: DataTypes.JSON,
      allowNull: false,
      defaultValue: [],
    },
    paymentMethod: {
      type: DataTypes.STRING(40),
      allowNull: true,
    },
    installments: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Cuándo la pasarela libera la plata al vendedor
    moneyReleaseDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    indexes: [{ fields: ["eventId"] }],
  }
);

Purchase.hasOne(PaymentFee, { foreignKey: "purchaseId", as: "fee" });
PaymentFee.belongsTo(Purchase, { foreignKey: "purchaseId" });

module.exports = PaymentFee;
