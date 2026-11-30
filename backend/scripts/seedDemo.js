/**
 * Datos de demostración para probar en local los paneles «Compradores» (PLAN.md > PC.11).
 * Todo es ficticio y se carga por la API, así los totalizadores se actualizan solos.
 *
 *   npm run seed:demo -- --db <archivo-demo.sqlite | postgres://...@localhost/<base de prueba>>
 *
 * Solo AGREGA un evento de demo (con su organizador) a una base local de prueba; no borra nada.
 * Si el evento de demo ya existe, no hace nada. Protecciones: scripts/lib/localTestEnv.js.
 * Con una base sin admin crea admin@local.test (clave de ADMIN_PASSWORD o una al azar).
 * La clave del organizador es DEMO_ORGANIZER_PASSWORD o una al azar (se muestra al final).
 * Cómo ver la demo: docs/demo-local.md
 */
const crypto = require("crypto");
const {
  ScriptError, parseArgs, openLocalApp, backdatePurchase, runScript, say,
} = require("./lib/localTestEnv");

const EVENT_TITLE = "Demo: Fiesta de prueba";
const ORGANIZER_EMAIL = "organizador.demo@local.test";
// Staff de demo: uno por tipo de acceso. Comparten la clave del organizador
const DEMO_STAFF = [
  { email: "puerta.demo@local.test", name: "Puerta Demo", access: "door" },
  { email: "playa.demo@local.test", name: "Playa Demo", access: "parking" },
  { email: "ambos.demo@local.test", name: "Puerta y Playa Demo", access: "both" },
];
const USAGE = "Uso: npm run seed:demo -- --db <archivo-demo.sqlite | URL de Postgres local de prueba>";

const FIRST = ["Ana", "Bruno", "Camila", "Diego", "Elena", "Facundo", "Gisela", "Hernán", "Inés", "Joaquín",
  "Lucía", "Martín", "Noelia", "Óscar", "Paula", "Ramiro", "Sofía", "Tomás", "Valentina", "Zoe"];
const LAST = ["Álvarez", "Benítez", "Cabrera", "Domínguez", "Fernández", "Giménez", "Herrera", "Ibáñez",
  "Juárez", "López", "Muñoz", "Núñez", "Pérez", "Quiroga", "Romero", "Sosa", "Torres"];

// Comprador ficticio número n (example.com no recibe correo)
const buyer = (n) => {
  const first = FIRST[n % FIRST.length];
  const last = LAST[(n * 7) % LAST.length];
  const plain = (text) => text.normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase();
  return {
    buyerName: `${first} ${last}`,
    buyerEmail: `${plain(first)}.${plain(last)}.${n + 1}@example.com`,
  };
};

const seed = async ({ api, sequelize }) => {
  const Event = require("../models/Event");
  const User = require("../models/User");
  const { releaseExpiredPurchases } = require("../utils/purchases");

  // Organizador
  const password = process.env.DEMO_ORGANIZER_PASSWORD || crypto.randomBytes(9).toString("base64url");
  const existing = await User.findOne({ where: { email: ORGANIZER_EMAIL } });
  let organizerId;
  if (!existing) {
    const { user } = await api.ok("POST", "/api/users", {
      name: "Organizador Demo", email: ORGANIZER_EMAIL, password, role: "organizer",
    });
    organizerId = user.id;
  } else if (existing.role === "organizer") {
    await api.ok("PUT", `/api/users/${existing.id}`, { password });
    organizerId = existing.id;
  } else {
    throw new ScriptError(`${ORGANIZER_EMAIL} ya existe y no es organizador`);
  }

  // Evento: VIP y General 1 se venden a la vez; General 2 y 3 son tandas encadenadas
  const { event } = await api.ok("POST", "/api/events", {
    title: EVENT_TITLE,
    description: "Evento ficticio para probar la lista de compradores y las estadísticas.",
    date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    location: "Salón de pruebas",
    status: "published",
    organizerId,
    parkingDoorPrice: 20000,
    lots: [
      { name: "VIP", price: 12000, quantity: 40 },
      { name: "General 1", price: 5000, quantity: 40 },
      { name: "General 2", price: 6500, quantity: 60, afterPrevious: true },
      { name: "General 3", price: 8000, quantity: 50, afterPrevious: true },
      { name: "Estacionamiento", price: 15000, quantity: 30, kind: "parking" },
    ],
  });
  for (const { email, name, access } of DEMO_STAFF) {
    const found = await User.findOne({ where: { email } });
    if (found && found.role !== "staff") throw new ScriptError(`${email} ya existe y no es staff`);
    const body = { password, eventAccess: { [event.id]: access } };
    if (found) await api.ok("PUT", `/api/users/${found.id}`, { ...body, eventIds: [event.id] });
    else await api.ok("POST", "/api/users", { ...body, name, email, role: "staff", eventIds: [event.id] });
  }
  const lot = Object.fromEntries(event.lots.map((l) => [l.name, l.id]));
  const addPack = async (lotId, quantity, discountPercent) =>
    (await api.ok("POST", `/api/events/${event.id}/packs`, { lotId, quantity, discountPercent })).pack.id;
  const packGeneral = await addPack(lot["General 1"], 4, 10);
  const packVip = await addPack(lot.VIP, 2, 15);

  let buyers = 0;
  let plates = 0;
  // `cars` = vehículos de la compra, a nombre del comprador (patentes ficticias)
  const checkout = async (items, packs, cars = 0) => {
    const who = buyer(buyers++);
    const parking = Array.from({ length: cars }, () => ({
      lotId: lot.Estacionamiento, holderName: who.buyerName, plate: `DM${100 + plates++}OK`,
    }));
    return (await api.ok("POST", "/api/purchases/checkout", {
      eventId: event.id, ...who, items, ...(packs ? { packs } : {}), ...(cars ? { parking } : {}),
    })).purchase;
  };
  const notify = (purchase, status) =>
    api.ok("POST", "/api/purchases/webhook", { paymentGatewayId: purchase.paymentGatewayId, status });
  const paid = [];
  const pay = async (items, packs, cars) => {
    const purchase = await checkout(items, packs, cars);
    await notify(purchase, "approved");
    paid.push(purchase);
  };
  const item = (name, quantity) => ({ lotId: lot[name], quantity });

  // Primera tanda: sueltas, packs, VIP y un carrito
  for (let i = 0; i < 14; i++) await pay([item("General 1", (i % 2) + 1)], undefined, i % 3 === 0 ? 1 : 0);
  for (let i = 0; i < 3; i++) await pay([], [{ packId: packGeneral, count: 1 }]);
  for (let i = 0; i < 6; i++) await pay([item("VIP", (i % 2) + 1)]);
  await pay([item("General 1", 1), item("VIP", 2)]);
  // Agotar General 1 abre General 2
  await api.ok("PUT", `/api/events/${event.id}/lots/${lot["General 1"]}`, { soldOut: true });

  for (let i = 0; i < 16; i++) await pay([item("General 2", (i % 3) + 1)]);
  for (let i = 0; i < 4; i++) await pay([], [{ packId: packVip, count: 1 }]);
  for (let i = 0; i < 3; i++) await pay([item("General 2", 2), item("VIP", 1)]);
  for (let i = 0; i < 3; i++) await pay([item("General 2", 1)], [{ packId: packVip, count: 1 }]);

  // Solo estacionamiento, sin entradas
  for (let i = 0; i < 4; i++) await pay([], undefined, 1);

  // Devueltas: dos anuladas desde el panel y dos devueltas por la pasarela
  for (const index of [4, 30]) {
    await api.ok("POST", `/api/purchases/event/${event.id}/${paid[index].id}/void`, {
      reason: "Devolución de prueba (demo)",
    });
  }
  for (const index of [15, 38]) await notify(paid[index], "refunded");

  // Rechazadas
  await notify(await checkout([item("VIP", 1)]), "rejected");
  await notify(await checkout([item("General 2", 2)]), "rejected");
  // Vencida: se le atrasa la fecha y corre el mismo barrido que usa el servidor
  const expired = await checkout([item("General 2", 3)]);
  await backdatePurchase(sequelize, expired.id);
  await releaseExpiredPurchases();

  // Pendientes (el servidor las vence salvo que se suba PURCHASE_HOLD_MINUTES)
  for (const items of [
    [item("General 2", 1)], [item("General 2", 2)], [item("VIP", 1)],
    [item("General 2", 1), item("VIP", 1)], [item("General 2", 2)],
  ]) {
    await checkout(items);
  }

  // Cortesías
  const courtesy = (name, email, quantity) =>
    api.ok("POST", `/api/courtesies/event/${event.id}`, { name, email, quantity });
  const { courtesy: press } = await courtesy("Prensa Demo", "prensa@example.com", 3);
  await courtesy("Invitados Demo", "invitados@example.com", 2);

  // Ingresos en puerta, con un repetido, un código inexistente y una entrada anulada
  const sync = (codes) =>
    api.ok("POST", `/api/checkin/events/${event.id}/sync`, {
      deviceId: "demo-puerta-1",
      scans: codes.map((code) => ({ id: crypto.randomUUID(), code, scannedAt: new Date().toISOString() })),
    });
  const { tickets } = await sync([]);
  const pressCodes = new Set(press.Tickets.map((t) => t.code));
  const valid = tickets.filter((t) => t.status === "valid" && !pressCodes.has(t.code));
  const entering = [
    ...valid.filter((_, i) => i % 3 === 0).slice(0, 25).map((t) => t.code),
    ...[...pressCodes].slice(0, 2),
  ];
  const rejected = [entering[0], "00000-00000", tickets.find((t) => t.status === "void").code];
  const { results } = await sync([...entering, ...rejected]);
  const admitted = results.filter((r) => r.result === "admitted").length;
  if (admitted !== entering.length) {
    throw new Error(`Ingresos inesperados: ${admitted} de ${entering.length}`);
  }

  // Dos vehículos ingresan al estacionamiento
  const ParkingPass = require("../models/ParkingPass");
  const cars = await ParkingPass.findAll({
    where: { eventId: event.id, status: "valid" }, order: [["plate", "ASC"]], limit: 2,
  });
  await api.ok("POST", `/api/checkin/events/${event.id}/parking/sync`, {
    deviceId: "demo-playa-1",
    scans: cars.map((c) => ({ id: crypto.randomUUID(), code: c.code, scannedAt: new Date().toISOString() })),
  });

  return { event, password, admitted };
};

const main = async (logs) => {
  const options = parseArgs(process.argv.slice(2), { db: "value" });
  const app = await openLocalApp(options.db);
  try {
    const Event = require("../models/Event");
    const { rebuildEvent } = require("../utils/salesTotals");

    if (await Event.findOne({ where: { title: EVENT_TITLE } })) {
      logs.restore();
      say(`La demo ya está cargada en ${app.target.label}: no se cambió nada.`);
      say("Para cargarla de cero, usá un archivo o una base de prueba nueva.");
      return 0;
    }
    say(`Cargando la demo en ${app.target.label} ...`);
    let loaded;
    try {
      loaded = await seed(app);
    } catch (error) {
      // Lo cargado a medias se aparta (borrador, otro título) para poder volver a correr el script
      await Event.update(
        { title: `${EVENT_TITLE} (incompleta ${Date.now()})`, status: "draft" },
        { where: { title: EVENT_TITLE } }
      );
      throw error;
    }
    const { event, password, admitted } = loaded;

    // Comprobación final: lo que muestran los paneles y los totalizadores contra las compras
    const counts = {};
    for (const status of ["all", "completed", "pending", "failed", "refunded"]) {
      counts[status] = (await app.api.ok("POST", `/api/purchases/event/${event.id}/list`, { status })).total;
    }
    const stats = await app.api.ok("GET", `/api/purchases/event/${event.id}/stats`);
    const { differences } = await rebuildEvent(event.id);

    logs.restore();
    say(`Evento «${event.title}» (/e/${event.slug})`);
    say(`  Compras: ${counts.all} (pagas ${counts.completed}, con 2 cortesías; pendientes ${counts.pending}; ` +
      `rechazadas o vencidas ${counts.failed}; devueltas ${counts.refunded})`);
    say(`  Páginas de pagas: ${Math.ceil(counts.completed / 20)}. Ingresos en puerta: ${admitted}`);
    say(`  Totalizadores: ${stats.rows?.length ?? 0} filas, ${differences.length ? `${differences.length} CON DIFERENCIAS` : "sin diferencias"}`);
    say(`Organizador: ${ORGANIZER_EMAIL}  clave: ${process.env.DEMO_ORGANIZER_PASSWORD ? "(la de DEMO_ORGANIZER_PASSWORD)" : password}`);
    say(`Staff (misma clave): ${DEMO_STAFF.map((s) => `${s.email} [${s.access}]`).join(", ")}`);
    if (app.createdAdmin) say(`Admin creado: ${app.createdAdmin.email}  clave: ${app.createdAdmin.password}`);
    else say("Admin: el que ya tenía la base (no se cambió su clave).");
    say("Arrancá el servidor sobre esta base con DB_SYNC_ALTER=false y PURCHASE_HOLD_MINUTES=10080");
    say("(sin eso las pendientes vencen a los 15 minutos). Ver docs/demo-local.md");
    return differences.length || stats.rows === null ? 1 : 0;
  } finally {
    await app.close();
  }
};

runScript(async (logs) => {
  try {
    return await main(logs);
  } catch (error) {
    if (error instanceof ScriptError && /Falta --db|Opción desconocida|Falta el valor/.test(error.message)) {
      throw new ScriptError(`${error.message}\n${USAGE}`);
    }
    throw error;
  }
});
