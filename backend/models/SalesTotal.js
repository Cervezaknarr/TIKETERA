const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");

// Totalizadores de ventas guardados: una fila por (evento, cubeta). Los escribe solo
// utils/salesTotals.js, en la misma transacción que la operación que cambia los números.
// Sin claves foráneas a propósito: las filas de un lote borrado se conservan.
// Importes en centavos (enteros). BIGINT llega como texto desde pg: convertir con Number()
const counter = (type = DataTypes.INTEGER) => ({ type, allowNull: false, defaultValue: 0 });

const SalesTotal = sequelize.define(
  "SalesTotal",
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    eventId: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    // Clave canónica: "event" | "admit:<lotId>" |
    // "line:<lotId>:<packSize|0>:<descuento×100>:<lotName>"
    bucket: {
      type: DataTypes.STRING(200),
      allowNull: false,
    },
    // event | line | admit
    kind: {
      type: DataTypes.STRING(10),
      allowNull: false,
      validate: { isIn: [["event", "line", "admit"]] },
    },
    // Descripción de la cubeta (line y admit; en la cabecera quedan en null)
    lotId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    lotName: {
      type: DataTypes.STRING(60),
      allowNull: true,
    },
    // null = entradas sueltas
    packSize: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    discountPercent: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
    },
    // Contadores de "line"
    soldTickets: counter(),
    soldCents: counter(DataTypes.BIGINT),
    pendingTickets: counter(),
    refundedTickets: counter(),
    // Contador de "admit" y de la cabecera
    admittedTickets: counter(),
    // Contadores de la cabecera ("event")
    admittableTickets: counter(),
    revenueCents: counter(DataTypes.BIGINT),
    courtesyTickets: counter(),
    noLotTickets: counter(),
    noLotCents: counter(DataTypes.BIGINT),
    pendingNoLotTickets: counter(),
    roundingCents: counter(DataTypes.BIGINT), // puede ser negativo
    // Compra más reciente registrada en la cubeta ("line")
    lastSaleAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    // +1 en cada escritura del evento (cabecera)
    version: counter(DataTypes.BIGINT),
  },
  {
    // Clave de los upserts y de la lectura por evento. `bucket` evita un único con
    // columnas nulas (en Postgres dos NULL no chocan)
    indexes: [{ name: "sales_totals_event_bucket", unique: true, fields: ["eventId", "bucket"] }],
    hooks: {
      // Solo SQLite (desarrollo y tests): su `alter` rehace la tabla y convierte el índice
      // compuesto en UNIQUE por columna (una sola fila por evento). La tabla se crea igual.
      // Un cambio de columnas de este modelo en SQLite exige una base nueva
      beforeSync(options) {
        if (sequelize.getDialect() === "sqlite") options.alter = false;
      },
    },
  }
);

module.exports = SalesTotal;
