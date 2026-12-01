/**
 * Escritor continuo para ensayar la ventana de deploy (docs/postgres-totalizadores.md): vende,
 * anula y escanea por HTTP contra un servidor LOCAL (normalmente el del código anterior) con
 * pasarela mock.
 *
 *   ADMIN_PASSWORD=... node scripts/deployWriter.js --url http://localhost:5061 \
 *     --db <la misma base de prueba del servidor> [--segundos 120]
 *
 * Antes de pedirle nada que escriba, comprueba que el servidor usa esa base: --db pasa las
 * protecciones de lib/localTestEnv.js, el script inserta ahí un evento marcador al azar y el
 * servidor tiene que devolverlo (GET público, sin sesión). Si algo falla, se corta.
 *
 * Sin --segundos corre hasta Ctrl+C. El servidor tiene que arrancar con RATE_LIMIT_CHECKOUT_MAX=0.
 */
const crypto = require("crypto");
const fs = require("fs");
const { Sequelize } = require("sequelize");
const {
  ScriptError, parseArgs, positiveInt, assertNotProduction, parseDbTarget, assertTestData, apiClient, say,
} = require("./lib/localTestEnv");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Abrir una base de prueba que ya existe, sin cargar la aplicación ni tocar el esquema */
const openTestDb = async (dbArg) => {
  const target = parseDbTarget(dbArg, process.env.INIT_CWD || process.cwd());
  // SQLite crearía un archivo vacío
  if (target.file && !fs.existsSync(target.file)) throw new ScriptError("El archivo de --db no existe");
  // SQLite con `storage`: con la ruta dentro de la URL, en Windows se abría otro archivo (ver config/database.js)
  const sequelize = target.file
    ? new Sequelize({ dialect: "sqlite", storage: target.file, logging: false })
    : new Sequelize(target.url, { dialect: target.dialect, logging: false });
  try {
    await assertTestData(sequelize);
    return sequelize;
  } catch (error) {
    await sequelize.close();
    throw error;
  }
};

/**
 * Comprobar que el servidor de `origin` lee de esta base. Al servidor solo se le hace un GET;
 * el marcador se escribe y se borra directo en la base de prueba
 */
const assertServerUsesDb = async (sequelize, origin) => {
  const [admin] = await sequelize.query('SELECT "id" FROM "Users" WHERE "role" = \'admin\' LIMIT 1', {
    type: "SELECT",
  });
  if (!admin) throw new ScriptError("La base de --db no tiene un admin: arrancá antes el servidor sobre ella");

  const id = crypto.randomUUID();
  const title = `Marcador de ensayo ${crypto.randomBytes(16).toString("hex")}`;
  const now = new Date();
  await sequelize.query(
    'INSERT INTO "Events" ("id", "title", "description", "date", "location", "userId", "status", ' +
      '"salesPaused", "adultsOnly", "unlisted", "createdAt", "updatedAt") VALUES (:id, :title, :title, :now, ' +
      ":title, :userId, 'published', :no, :no, :yes, :now, :now)",
    { replacements: { id, title, now, userId: admin.id, no: false, yes: true } }
  );
  let result;
  try {
    result = await apiClient(origin).call("GET", `/api/events/${id}`);
  } catch {
    throw new ScriptError(`No se pudo consultar ${origin}: no se escribe nada`);
  } finally {
    await sequelize.query('DELETE FROM "Events" WHERE "id" = :id', { replacements: { id } });
  }
  if (result.status !== 200 || result.data?.event?.id !== id || result.data.event.title !== title) {
    throw new ScriptError(
      `El servidor de ${origin} no ve el marcador puesto en --db (respondió ${result.status}): ` +
        "no usa esa base. No se le pidió ninguna escritura"
    );
  }
};

const main = async () => {
  assertNotProduction();
  const options = parseArgs(process.argv.slice(2), { url: "value", db: "value", segundos: "value" });
  const seconds = positiveInt(options.segundos, 0, "segundos", 3600);
  let url;
  try {
    url = new URL(options.url);
  } catch {
    throw new ScriptError("Falta --url, por ejemplo --url http://localhost:5061");
  }
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new ScriptError("Solo se admite un servidor local (http://localhost:puerto)");
  }
  const email = process.env.ADMIN_EMAIL || "admin@local.test";
  const password = process.env.ADMIN_PASSWORD;
  if (!password) throw new ScriptError("Definí ADMIN_PASSWORD con la clave del admin de ese servidor");

  // Nada que escriba en el servidor (ni el login, que se audita) antes de esta comprobación
  const sequelize = await openTestDb(options.db);
  let api;
  let event;
  try {
    await assertServerUsesDb(sequelize, url.origin);
    const { token } = await apiClient(url.origin).ok("POST", "/api/auth/login", { email, password });
    api = apiClient(url.origin, token);
    ({ event } = await api.ok("POST", "/api/events", {
      title: `Prueba de deploy ${new Date().toISOString()}`,
      description: "Datos ficticios para el ensayo de la ventana de deploy.",
      date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      location: "Salón de pruebas",
      status: "published",
      lots: [{ name: "General", price: 1000, quantity: 100000 }],
    }));
    // Segunda comprobación, por si el servidor cambió de base entre medio
    const found = await sequelize.query('SELECT "id" FROM "Events" WHERE "id" = :id', {
      replacements: { id: event.id }, type: "SELECT",
    });
    if (!found.length) throw new ScriptError("El evento creado no está en la base de --db: se corta");
  } finally {
    await sequelize.close();
  }

  let running = true;
  process.once("SIGINT", () => {
    running = false;
  });
  const deadline = seconds ? Date.now() + seconds * 1000 : Infinity;
  const done = { ventas: 0, anulaciones: 0, ingresos: 0 };
  say(`Escribiendo en el evento ${event.id}. Cortar con Ctrl+C.`);

  for (let n = 0; running && Date.now() < deadline; n++) {
    try {
      const { purchase } = await api.ok("POST", "/api/purchases/checkout", {
        eventId: event.id,
        buyerName: `Deploy ${n}`,
        buyerEmail: `deploy.${n}@example.com`,
        items: [{ lotId: event.lots[0].id, quantity: 1 + (n % 3) }],
      });
      if (!String(purchase.paymentGatewayId).startsWith("mock_")) {
        running = false;
        throw new ScriptError("El servidor no usa la pasarela simulada: se corta");
      }
      await api.ok("POST", "/api/purchases/webhook", {
        paymentGatewayId: purchase.paymentGatewayId, status: "approved",
      });
      done.ventas++;
      if (n % 5 === 4) {
        await api.ok("POST", `/api/purchases/event/${event.id}/${purchase.id}/void`, { reason: "Ensayo de deploy" });
        done.anulaciones++;
      } else if (n % 2 === 0) {
        const { tickets } = await api.ok("POST", `/api/checkin/events/${event.id}/sync`, { deviceId: "deploy" });
        const ticket = tickets.find((t) => t.status === "valid");
        await api.ok("POST", `/api/checkin/events/${event.id}/sync`, {
          deviceId: "deploy",
          since: new Date().toISOString(),
          scans: [{ id: crypto.randomUUID(), code: ticket.code, scannedAt: new Date().toISOString() }],
        });
        done.ingresos++;
      }
      if (n % 10 === 9) say(`  ventas ${done.ventas}, anulaciones ${done.anulaciones}, ingresos ${done.ingresos}`);
    } catch (error) {
      if (!running) throw error;
      say(`  error: ${error.message}`);
    }
    await sleep(500);
  }
  say(`Fin. Ventas ${done.ventas}, anulaciones ${done.anulaciones}, ingresos ${done.ingresos}`);
};

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 2;
});
