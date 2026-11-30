/**
 * Estadísticas de ventas de un evento por tanda y por paquete (PLAN.md > E-3 y E-4).
 * Función pura, sin base de datos. Los importes se acumulan en centavos enteros y salen
 * en pesos (número con 2 decimales).
 */

const toCents = (value) => Math.round(Number(value || 0) * 100);
const toPesos = (cents) => cents / 100;

// Un paquete se identifica por tamaño y descuento: la compra no guarda el packId
const packKey = (packSize, discountPercent) => `${packSize}:${Number(discountPercent || 0).toFixed(2)}`;

/**
 * Líneas de una compra. Las anteriores a los carritos no tienen líneas: la compra misma es
 * una línea de entradas sueltas (con `lotId` nulo si es muy vieja)
 */
const linesOf = (purchase) =>
  purchase.items && purchase.items.length
    ? purchase.items
    : [
        {
          lotId: purchase.lotId || null,
          lotName: purchase.lotName,
          unitPrice: purchase.unitPrice,
          quantity: purchase.quantity,
        },
      ];

// Acumulador de una tanda (lote actual o borrado)
const newGroup = (lotId) => ({
  lotId,
  names: new Set(), // nombres con los que se vendió
  lastName: null, // nombre guardado más reciente (para los lotes borrados)
  lastNameAt: -Infinity,
  sold: 0,
  revenue: 0,
  pending: 0,
  refunded: 0,
  admitted: 0,
  single: { tickets: 0, revenue: 0 },
  packs: new Map(),
});

const packRow = (group, packSize, discountPercent) => {
  const key = packKey(packSize, discountPercent);
  if (!group.packs.has(key)) {
    group.packs.set(key, {
      packSize: Number(packSize),
      discountPercent: Number(Number(discountPercent || 0).toFixed(2)),
      tickets: 0,
      revenue: 0,
      offered: false,
    });
  }
  return group.packs.get(key);
};

const breakdownOf = (group) => [
  { kind: "single", tickets: group.single.tickets, revenue: toPesos(group.single.revenue) },
  ...[...group.packs.values()]
    .sort((a, b) => a.packSize - b.packSize || a.discountPercent - b.discountPercent)
    .map((row) => ({
      kind: "pack",
      packSize: row.packSize,
      discountPercent: row.discountPercent,
      packs: row.tickets / row.packSize,
      tickets: row.tickets,
      revenue: toPesos(row.revenue),
      offered: row.offered,
    })),
];

// `lot` es el lote actual, o null si ya no existe
const present = (group, lot, lockedIds) => {
  const name = lot ? lot.name : group.lastName || "Sin nombre";
  let status = null;
  if (lot) {
    if (lot.ticketsAvailable <= 0) status = "sold_out";
    else status = lockedIds.has(lot.id) ? "locked" : "on_sale";
  }
  return {
    lotId: group.lotId,
    name,
    position: lot ? lot.position : null,
    soldAs: [...group.names].filter((n) => n !== name).sort((a, b) => a.localeCompare(b, "es")),
    deleted: !lot,
    status,
    quantity: lot ? lot.quantity : null,
    available: lot ? lot.ticketsAvailable : null,
    sold: group.sold,
    revenue: toPesos(group.revenue),
    pending: group.pending,
    refunded: group.refunded,
    admitted: group.admitted,
    breakdown: breakdownOf(group),
  };
};

/**
 * @param {object} data
 * @param {Array<{id, name, position, quantity, ticketsAvailable}>} data.lots lotes actuales
 *   del evento, ya en el orden en que se muestran
 * @param {Set|Array} data.lockedIds ids de las tandas todavía no a la venta (`lockedLotIds`)
 * @param {Array<{lotId, quantity, discountPercent}>} data.packs paquetes actuales del evento
 * @param {Array} data.purchases compras del evento con sus `items` y `Tickets`
 * @returns {{ totals: object, lots: object[], noLot: object|null, roundingAdjustment: number }}
 */
const buildSalesStats = ({ lots = [], lockedIds = [], packs = [], purchases = [] }) => {
  const locked = new Set(lockedIds);
  const totals = {
    sold: 0,
    revenue: 0,
    courtesies: 0,
    admitted: 0,
    admittable: 0,
    available: 0,
    pending: 0,
  };
  const noLot = { sold: 0, revenue: 0 };
  let hasNoLot = false;
  let rounding = 0;

  const current = new Map();
  for (const lot of lots) {
    current.set(lot.id, newGroup(lot.id));
    totals.available += lot.ticketsAvailable;
  }
  for (const pack of packs) {
    const group = current.get(pack.lotId);
    if (group) packRow(group, pack.quantity, pack.discountPercent).offered = true;
  }

  // Lotes que ya no existen pero tienen compras
  const deleted = new Map();
  const groupFor = (lotId) => {
    if (current.has(lotId)) return current.get(lotId);
    if (!deleted.has(lotId)) deleted.set(lotId, newGroup(lotId));
    return deleted.get(lotId);
  };

  for (const purchase of purchases) {
    const { status } = purchase;
    // Las compras fallidas no cuentan para nada: su cupo ya se liberó
    if (status !== "completed" && status !== "pending" && status !== "refunded") continue;

    const lines = linesOf(purchase);
    const tickets = purchase.Tickets || [];

    if (status === "completed") {
      totals.admittable += tickets.length;
      totals.admitted += tickets.filter((t) => t.status === "used").length;
      if (purchase.courtesy) {
        totals.courtesies += lines.reduce((sum, line) => sum + line.quantity, 0);
        continue;
      }
    }

    const isSold = status === "completed";
    const createdAt = new Date(purchase.createdAt || 0).getTime();
    let linesCents = 0;
    let withoutLot = false;

    for (const line of lines) {
      if (status === "pending") totals.pending += line.quantity;

      if (!line.lotId) {
        withoutLot = true;
        continue;
      }
      const group = groupFor(line.lotId);
      if (line.lotName && createdAt >= group.lastNameAt) {
        group.lastName = line.lotName;
        group.lastNameAt = createdAt;
      }

      if (status === "pending") group.pending += line.quantity;
      else if (status === "refunded") group.refunded += line.quantity;
      else {
        const cents = toCents(line.unitPrice) * line.quantity;
        linesCents += cents;
        totals.sold += line.quantity;
        group.sold += line.quantity;
        group.revenue += cents;
        if (line.lotName) group.names.add(line.lotName);
        const row =
          line.packSize != null ? packRow(group, line.packSize, line.discountPercent) : group.single;
        row.tickets += line.quantity;
        row.revenue += cents;
      }
    }

    if (!isSold) continue;

    const totalCents = toCents(purchase.totalPrice);
    totals.revenue += totalCents;
    if (withoutLot) {
      // Compra muy vieja, sin líneas ni lote: entra entera, por su total
      hasNoLot = true;
      totals.sold += purchase.quantity;
      noLot.sold += purchase.quantity;
      noLot.revenue += totalCents;
    } else {
      rounding += totalCents - linesCents;
    }
  }

  // Ingresos por tanda, cuando ya están todos los grupos. Una entrada sin lote usa el de la compra
  for (const purchase of purchases) {
    if (purchase.status !== "completed" || purchase.courtesy) continue;
    for (const ticket of purchase.Tickets || []) {
      if (ticket.status !== "used") continue;
      const lotId = ticket.lotId || purchase.lotId;
      const group = current.get(lotId) || deleted.get(lotId);
      if (group) group.admitted += 1;
    }
  }

  return {
    totals: { ...totals, revenue: toPesos(totals.revenue) },
    lots: [
      ...lots.map((lot) => present(current.get(lot.id), lot, locked)),
      ...[...deleted.values()]
        .map((group) => present(group, null, locked))
        .sort((a, b) => a.name.localeCompare(b.name, "es") || String(a.lotId).localeCompare(String(b.lotId))),
    ],
    noLot: hasNoLot ? { sold: noLot.sold, revenue: toPesos(noLot.revenue) } : null,
    roundingAdjustment: toPesos(rounding),
  };
};

module.exports = { buildSalesStats };
