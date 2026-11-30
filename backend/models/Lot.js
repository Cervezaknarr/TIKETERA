const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const Event = require("./Event");

// Un lote es un tipo de entrada del evento (EARLY, VIP, General, Jugador...) con
// su propio precio y cupo. Una compra puede llevar varios lotes (carrito)
const Lot = sequelize.define("Lot", {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  eventId: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: Event,
      key: "id",
    },
  },
  name: {
    type: DataTypes.STRING(60),
    allowNull: false,
  },
  price: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
    validate: { min: 0 },
  },
  // Cantidad asignada por el organizador (vendidas + reservadas + disponibles)
  quantity: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: { min: 0 },
  },
  // Lo que queda para vender. Se descuenta de forma atómica al reservar y se
  // devuelve si la compra vence o falla. 0 = agotada
  ticketsAvailable: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: { min: 0 },
  },
  // "ticket" = entrada (una persona). "parking" = estacionamiento: emite un ParkingPass, nunca
  // un Ticket, y no participa de las tandas. No se cambia después de crear el lote
  kind: {
    type: DataTypes.STRING(10),
    allowNull: false,
    defaultValue: "ticket",
    validate: { isIn: [["ticket", "parking"]] },
  },
  // Orden en que se muestran los lotes
  position: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  },
  // Tandas: false = se vende a la vez que los demás (normal); true = se activa recién cuando se
  // agota el lote anterior (por position). Ver utils/tiers.js
  afterPrevious: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
});

Event.hasMany(Lot, { foreignKey: "eventId" });
Lot.belongsTo(Event, { foreignKey: "eventId" });

module.exports = Lot;
