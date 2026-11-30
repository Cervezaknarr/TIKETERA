/**
 * CSV de compradores (PLAN.md > P-5): una fila por entrada o estacionamiento, sirve de lista de respaldo en
 * papel para la puerta. BOM, `;` y CRLF para que Excel lo abra bien. Funciones puras
 */
const BOM = "﻿";
const EOL = "\r\n";
const TIME_ZONE = "America/Argentina/Buenos_Aires";

const HEADER = [
  "Codigo", "Lote", "Estado entrada", "Ingreso", "Comprador", "Email", "Estado compra", "Fecha compra",
  // Al final para no mover las columnas anteriores. Titular y patente: solo estacionamiento
  "Tipo", "Titular", "Patente",
];
const PURCHASE_STATUS = {
  completed: "Pagada",
  pending: "Pendiente",
  failed: "Rechazada",
  refunded: "Reembolsada",
};
const TICKET_STATUS = { used: "Ingresó", void: "Anulada", valid: "Válida", pending: "Sin pagar" };
const NOT_ISSUED = "Sin emitir";

// Una celda que empieza con = + - @ (o tab / retorno) la tomaría Excel como fórmula: se
// antepone ' para que sea texto
const cell = (value) => {
  const text = String(value ?? "");
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};

const csvLine = (values) => values.map(cell).join(";");

// Hora de Argentina, sin importar la zona horaria del servidor. En 24 horas explícito: el
// es-AR de Node escribe las 22:05 como "10:05", sin a. m. / p. m.
const formatDate = (date) =>
  date ? new Date(date).toLocaleString("es-AR", { timeZone: TIME_ZONE, hourCycle: "h23" }) : "";

const rowOf = (purchase, { code, lotName, state, usedAt, type, holder = "", plate = "" }) =>
  csvLine([
    code,
    lotName,
    state,
    formatDate(usedAt),
    purchase.buyerName,
    purchase.buyerEmail,
    PURCHASE_STATUS[purchase.status],
    formatDate(purchase.createdAt),
    type,
    holder,
    plate,
  ]);

const ticketRow = (purchase, ticket) =>
  rowOf(purchase, {
    code: ticket.code,
    lotName: ticket.lotName || purchase.lotName || "",
    state: TICKET_STATUS[ticket.status],
    usedAt: ticket.usedAt,
    type: "Entrada",
  });

// Un pase sin pagar sale sin código: todavía no es un comprobante
const passRow = (purchase, pass) =>
  rowOf(purchase, {
    code: pass.status === "pending" ? "" : pass.code,
    lotName: pass.lotName,
    state: TICKET_STATUS[pass.status],
    usedAt: pass.usedAt,
    type: "Estacionamiento",
    holder: pass.holderName,
    plate: pass.plate,
  });

/** Filas de una compra, una por entrada y por estacionamiento (sin ninguno no aparece) */
const purchaseLines = (purchase, tickets, passes = []) => [
  ...tickets.map((ticket) => ticketRow(purchase, ticket)),
  ...passes.map((pass) => passRow(purchase, pass)),
];

/**
 * Filas de la exportación con filtros: lo mismo que se ve en la lista. Respeta el tipo
 * ("tickets" | "parking"; sin él, los dos), incluye los vehículos sin pagar y deja una fila
 * "Sin emitir" por la compra con entradas que todavía no tiene ninguna
 */
const filteredLines = (purchase, tickets, passes, type) => {
  const lines = [];
  if (type !== "parking") {
    lines.push(...tickets.map((ticket) => ticketRow(purchase, ticket)));
    if (!tickets.length && Number(purchase.quantity) > 0) {
      // Con estacionamiento en la misma compra, el resumen del lote lo mezcla: no se usa
      lines.push(
        rowOf(purchase, {
          code: "",
          lotName: passes.length ? "" : purchase.lotName || "",
          state: NOT_ISSUED,
          usedAt: null,
          type: "Entrada",
        })
      );
    }
  }
  if (type !== "tickets") lines.push(...passes.map((pass) => passRow(purchase, pass)));
  return lines;
};

const FILE_STATUS = { completed: "pagadas", pending: "pendientes", failed: "rechazadas", refunded: "devueltas" };
const FILE_TYPE = { tickets: "entradas", parking: "estacionamiento" };

/** Nombre del archivo filtrado: el del evento más los filtros (el frontend usa la misma regla) */
const filteredFileName = (title, { status, type, q }) => {
  const suffix = [FILE_STATUS[status], FILE_TYPE[type], q ? "busqueda" : ""].filter(Boolean);
  return csvFileName(title).replace(/\.csv$/, `${suffix.map((s) => `-${s}`).join("")}.csv`);
};

// Solo letras, números, guiones: nada que pueda romper la cabecera HTTP
const csvFileName = (title) =>
  `compradores-${String(title || "").replace(/[^\w-]+/g, "_").slice(0, 80) || "evento"}.csv`;

module.exports = {
  BOM,
  EOL,
  HEADER,
  cell,
  csvLine,
  formatDate,
  purchaseLines,
  filteredLines,
  csvFileName,
  filteredFileName,
};
