const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");

// Registro de cada escaneo de estacionamiento. Aparte de Scan para no mezclar las estadísticas
// de la puerta. Sin claves foráneas, como StaffEvent: se limpia al borrar el evento
const ParkingScan = sequelize.define(
  "ParkingScan",
  {
    // El id lo genera el dispositivo, así reenviar el mismo escaneo no lo duplica
    id: { type: DataTypes.UUID, primaryKey: true },
    eventId: { type: DataTypes.UUID, allowNull: false },
    passId: { type: DataTypes.UUID, allowNull: true },
    code: { type: DataTypes.STRING, allowNull: false },
    deviceId: { type: DataTypes.STRING, allowNull: false },
    staffUserId: { type: DataTypes.UUID, allowNull: false },
    scannedAt: { type: DataTypes.DATE, allowNull: false },
    result: {
      type: DataTypes.STRING(10),
      allowNull: false,
      validate: { isIn: [["admitted", "duplicate", "invalid", "void"]] },
    },
  },
  { indexes: [{ fields: ["eventId"] }] }
);

module.exports = ParkingScan;
