/**
 * CSV de compradores (PLAN.md > P-5): una fila por entrada, sirve de lista de respaldo en
 * papel para la puerta. BOM, `;` y CRLF para que Excel lo abra bien. Funciones puras
 */
const BOM = "﻿";
const EOL = "\r\n";
const TIME_ZONE = "America/Argentina/Buenos_Aires";

const HEADER = [
  "Codigo", "Lote", "Estado entrada", "Ingreso", "Comprador", "Email", "Estado compra", "Fecha compra",
];
const PURCHASE_STATUS = {
  completed: "Pagada",
  pending: "Pendiente",
  failed: "Rechazada",
  refunded: "Reembolsada",
};
const TICKET_STATUS = { used: "Ingresó", void: "Anulada", valid: "Válida" };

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

/** Filas de una compra, una por entrada (las compras sin entradas no aparecen) */
const purchaseLines = (purchase, tickets) =>
  tickets.map((ticket) =>
    csvLine([
      ticket.code,
      ticket.lotName || purchase.lotName || "",
      TICKET_STATUS[ticket.status],
      formatDate(ticket.usedAt),
      purchase.buyerName,
      purchase.buyerEmail,
      PURCHASE_STATUS[purchase.status],
      formatDate(purchase.createdAt),
    ])
  );

// Solo letras, números, guiones: nada que pueda romper la cabecera HTTP
const csvFileName = (title) =>
  `compradores-${String(title || "").replace(/[^\w-]+/g, "_").slice(0, 80) || "evento"}.csv`;

module.exports = { BOM, EOL, HEADER, cell, csvLine, formatDate, purchaseLines, csvFileName };
