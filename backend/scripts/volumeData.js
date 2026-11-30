/**
 * Cargar muchas compras ficticias en una base LOCAL DE PRUEBA para medir consultas y la carga
 * inicial de los totalizadores (docs/postgres-totalizadores.md). Inserta directo en la base (por
 * la API tardaría demasiado) y después reconstruye los totalizadores del evento.
 *
 *   node scripts/volumeData.js --db <URL de Postgres local de prueba | archivo-demo.sqlite> [--compras 20000]
 */
const crypto = require("crypto");
const { parseArgs, positiveInt, openLocalApp, runScript, say } = require("./lib/localTestEnv");

const TITLE = "Prueba de volumen";
const BATCH = 1000;

runScript(async (logs) => {
  const options = parseArgs(process.argv.slice(2), { db: "value", compras: "value" });
  const amount = positiveInt(options.compras, 20000, "compras", 500000);
  const app = await openLocalApp(options.db);
  try {
    const Purchase = require("../models/Purchase");
    const PurchaseItem = require("../models/PurchaseItem");
    const Ticket = require("../models/Ticket");
    const Lot = require("../models/Lot");
    const { rebuildEvent } = require("../utils/salesTotals");
    const { generateTicketCode } = require("../utils/ticketCode");

    const { event } = await app.api.ok("POST", "/api/events", {
      title: TITLE,
      description: "Datos ficticios para medir consultas.",
      date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      location: "Salón de pruebas",
      status: "published",
      lots: [
        { name: "General", price: 5000, quantity: 1500000 },
        { name: "VIP", price: 12000, quantity: 1500000 },
      ],
    });

    say(`Cargando ${amount} compras en ${app.target.label} ...`);
    const base = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const sold = new Map(event.lots.map((l) => [l.id, 0]));
    for (let start = 0; start < amount; start += BATCH) {
      const purchases = [];
      const items = [];
      const tickets = [];
      for (let n = start; n < Math.min(start + BATCH, amount); n++) {
        const lot = event.lots[n % 5 === 0 ? 1 : 0];
        const quantity = (n % 3) + 1;
        // Sin pendientes: el servidor las vencería todas juntas al arrancar
        const status = n % 20 === 0 ? "refunded" : n % 10 === 3 ? "failed" : "completed";
        const id = crypto.randomUUID();
        const createdAt = new Date(base + n * 1000);
        purchases.push({
          id, eventId: event.id, lotId: lot.id, lotName: lot.name, unitPrice: lot.price, quantity,
          totalPrice: Number(lot.price) * quantity, status, paymentGatewayId: `mock_vol_${id}`,
          buyerName: n % 7 === 0 ? `José Muñoz ${n}` : `Comprador ${n}`,
          buyerEmail: `volumen.${n}@example.com`, createdAt, updatedAt: createdAt,
        });
        items.push({ purchaseId: id, lotId: lot.id, lotName: lot.name, unitPrice: lot.price, quantity });
        if (status === "failed") continue;
        sold.set(lot.id, sold.get(lot.id) + quantity);
        for (let i = 0; i < quantity; i++) {
          tickets.push({
            eventId: event.id, purchaseId: id, lotId: lot.id, lotName: lot.name, code: generateTicketCode(),
            status: status === "refunded" ? "void" : n % 4 === 0 ? "used" : "valid",
          });
        }
      }
      await app.sequelize.transaction(async (transaction) => {
        await Purchase.bulkCreate(purchases, { transaction });
        await PurchaseItem.bulkCreate(items, { transaction });
        await Ticket.bulkCreate(tickets, { transaction });
      });
      if ((start / BATCH) % 10 === 9) say(`  ${start + BATCH} compras`);
    }
    for (const [lotId, quantity] of sold) {
      await Lot.decrement("ticketsAvailable", { by: quantity, where: { id: lotId } });
    }

    const started = Date.now();
    await rebuildEvent(event.id, { repair: true, report: false });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (app.target.dialect === "postgres") await app.sequelize.query("ANALYZE");
    const { differences } = await rebuildEvent(event.id);

    logs.restore();
    say(`Listo. Evento «${TITLE}» ${event.id}`);
    say(`Reconstrucción de los totalizadores de ${amount} compras: ${seconds} s`);
    say(`Verificación: ${differences.length ? `${differences.length} cubeta(s) CON DIFERENCIAS` : "sin diferencias"}`);
    return differences.length ? 1 : 0;
  } finally {
    await app.close();
  }
});
