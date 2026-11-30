/**
 * SOLO PARA TESTS y temporal: arma el objeto `stats` (PLAN.md > E-4) a partir de la respuesta
 * de GET /api/purchases/event/:eventId/stats, como lo describe P-7. Cuando PC.09 agregue
 * `salesStatsFromTotals` en frontend/common.js, los tests deben usar esa y borrar este archivo.
 */
const sum = (list, field) => list.reduce((total, row) => total + row[field], 0);
const used = (row) => row.soldTickets + row.pendingTickets + row.refundedTickets;

const salesStatsFromRows = ({ rows, lots, packs }) => {
  const header = rows.find((r) => r.kind === "event");
  const head = (field) => (header ? header[field] : 0);
  const lines = rows.filter((r) => r.kind === "line");
  const current = new Set(lots.map((l) => l.id));
  const deletedIds = [...new Set(lines.filter((r) => !current.has(r.lotId) && used(r)).map((r) => r.lotId))];

  const group = (lotId, lot) => {
    const own = lines.filter((r) => r.lotId === lotId);
    const newest = own
      .filter((r) => used(r) && r.lotName)
      .sort((a, b) => new Date(b.lastSaleAt) - new Date(a.lastSaleAt))[0];
    const name = lot ? lot.name : newest ? newest.lotName : "Sin nombre";
    const packRows = new Map();
    const packRow = (packSize, discountPercent) => {
      const key = `${packSize}:${discountPercent}`;
      if (!packRows.has(key)) packRows.set(key, { packSize, discountPercent, tickets: 0, cents: 0, offered: false });
      return packRows.get(key);
    };
    if (lot) {
      for (const p of packs.filter((p) => p.lotId === lotId)) packRow(p.quantity, p.discountPercent).offered = true;
    }
    for (const r of own.filter((r) => r.packSize !== null && r.soldTickets)) {
      const row = packRow(r.packSize, r.discountPercent);
      row.tickets += r.soldTickets;
      row.cents += r.soldCents;
    }
    const singles = own.filter((r) => r.packSize === null);
    const status = !lot ? null : lot.ticketsAvailable <= 0 ? "sold_out" : lot.locked ? "locked" : "on_sale";
    return {
      lotId,
      name,
      position: lot ? lot.position : null,
      soldAs: [...new Set(own.filter((r) => r.soldTickets && r.lotName && r.lotName !== name).map((r) => r.lotName))]
        .sort((a, b) => a.localeCompare(b, "es")),
      deleted: !lot,
      status,
      quantity: lot ? lot.quantity : null,
      available: lot ? lot.ticketsAvailable : null,
      sold: sum(own, "soldTickets"),
      revenue: sum(own, "soldCents") / 100,
      pending: sum(own, "pendingTickets"),
      refunded: sum(own, "refundedTickets"),
      admitted: sum(rows.filter((r) => r.kind === "admit" && r.lotId === lotId), "admittedTickets"),
      breakdown: [
        { kind: "single", tickets: sum(singles, "soldTickets"), revenue: sum(singles, "soldCents") / 100 },
        ...[...packRows.values()]
          .sort((a, b) => a.packSize - b.packSize || a.discountPercent - b.discountPercent)
          .map((p) => ({
            kind: "pack",
            packSize: p.packSize,
            discountPercent: p.discountPercent,
            packs: p.tickets / p.packSize,
            tickets: p.tickets,
            revenue: p.cents / 100,
            offered: p.offered,
          })),
      ],
    };
  };

  return {
    totals: {
      sold: sum(lines, "soldTickets") + head("noLotTickets"),
      revenue: head("revenueCents") / 100,
      courtesies: head("courtesyTickets"),
      admitted: head("admittedTickets"),
      admittable: head("admittableTickets"),
      available: sum(lots, "ticketsAvailable"),
      pending: sum(lines, "pendingTickets") + head("pendingNoLotTickets"),
    },
    lots: [
      ...lots.map((lot) => group(lot.id, lot)),
      ...deletedIds
        .map((id) => group(id, null))
        .sort((a, b) => a.name.localeCompare(b.name, "es") || a.lotId.localeCompare(b.lotId)),
    ],
    noLot: head("noLotTickets") || head("noLotCents")
      ? { sold: head("noLotTickets"), revenue: head("noLotCents") / 100 }
      : null,
    roundingAdjustment: head("roundingCents") / 100,
  };
};

module.exports = { salesStatsFromRows };
