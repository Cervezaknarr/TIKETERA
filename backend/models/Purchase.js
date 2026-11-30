const crypto = require("crypto");
const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const Event = require("./Event");

const Purchase = sequelize.define("Purchase", {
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
  // Lote comprado. Nombre y precio unitario se guardan tal como estaban al
  // comprar: si el organizador los edita después, las compras no cambian
  lotId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  lotName: {
    type: DataTypes.STRING(60),
    allowNull: true,
  },
  unitPrice: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
  },
  buyerEmail: {
    type: DataTypes.STRING,
    allowNull: false,
    validate: {
      isEmail: true,
    },
  },
  buyerName: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  // Cantidad de entradas (personas). 0 si la compra es solo de estacionamiento: esos se
  // cuentan por sus líneas y sus ParkingPass
  quantity: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: {
      min: 0,
    },
  },
  totalPrice: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  status: {
    type: DataTypes.ENUM("pending", "completed", "failed", "refunded"),
    defaultValue: "pending",
  },
  paymentGatewayId: {
    type: DataTypes.STRING,
    allowNull: true, // Será null hasta que se inicie el proceso de pago
  },
  // Cuenta de pago con la que se creó la compra: el aviso de pago se confirma con
  // su token aunque después cambie la cuenta activa. null = token de las variables
  // de entorno (compras anteriores a las cuentas)
  paymentAccountId: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  purchaseDate: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW,
  },
  // Token privado para el link "ver mis entradas" (no requiere cuenta)
  // Cortesía: entradas que emite el admin sin pago. Total 0, sin lote ni pasarela
  courtesy: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
  accessToken: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true,
    defaultValue: () => crypto.randomBytes(24).toString("hex"),
  },
}, {
  // Compradores: lista paginada por evento (createdAt, id) y recorrido por tandas
  indexes: [{ name: "purchases_event_created_id", fields: ["eventId", "createdAt", "id"] }],
});

// Establecer relación: Un evento puede tener muchas compras
Event.hasMany(Purchase, { foreignKey: "eventId" });
Purchase.belongsTo(Event, { foreignKey: "eventId" });

module.exports = Purchase;
