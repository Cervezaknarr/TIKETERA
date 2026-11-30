const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const Event = require("./Event");
const Purchase = require("./Purchase");

// Un estacionamiento = un vehículo. Es una tabla aparte de Ticket a propósito: no habilita el
// ingreso de ninguna persona. La fila se crea en el checkout (ahí se cargan nombre y patente)
// con status "pending" y pasa a "valid" solo cuando se aprueba el pago
const ParkingPass = sequelize.define(
  "ParkingPass",
  {
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    eventId: { type: DataTypes.UUID, allowNull: false, references: { model: Event, key: "id" } },
    purchaseId: { type: DataTypes.UUID, allowNull: false, references: { model: Purchase, key: "id" } },
    // Lote y nombre tal como estaban al comprar
    lotId: { type: DataTypes.UUID, allowNull: false },
    lotName: { type: DataTypes.STRING(60), allowNull: false },
    // Código del QR, con el mismo formato que el de las entradas
    code: { type: DataTypes.STRING(11), allowNull: false, unique: true },
    holderName: { type: DataTypes.STRING(100), allowNull: false },
    // Normalizada (utils/parking.js). Es de referencia: no decide el ingreso
    plate: { type: DataTypes.STRING(10), allowNull: false },
    // STRING y no ENUM: alterar un ENUM en Postgres es frágil
    status: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: "pending",
      validate: { isIn: [["pending", "valid", "used", "void"]] },
    },
    usedAt: { type: DataTypes.DATE, allowNull: true },
    usedByDevice: { type: DataTypes.STRING, allowNull: true },
  },
  {
    tableName: "ParkingPasses",
    indexes: [
      { name: "parking_passes_event_plate", fields: ["eventId", "plate"] },
      { name: "parking_passes_purchase_id", fields: ["purchaseId"] },
    ],
  }
);

Purchase.hasMany(ParkingPass, { foreignKey: "purchaseId", as: "parkingPasses" });
ParkingPass.belongsTo(Purchase, { foreignKey: "purchaseId" });

module.exports = ParkingPass;
