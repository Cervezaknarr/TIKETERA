/**
 * Base común de los scripts de prueba local (seed de demo y ensayos de Postgres).
 *
 * Protecciones:
 * - La base se indica SIEMPRE en el comando (--db): no se toma DATABASE_URL ni se lee backend/.env.
 * - Solo un archivo SQLite o un Postgres en localhost, con "demo", "prueba" o "test" en el nombre.
 * - Se niega con NODE_ENV=production, en Render, o si la base tiene datos de una pasarela real.
 * - El esquema se sincroniza sin `alter` (en SQLite con datos, `alter` vacía las compras).
 *
 * La app se levanta dentro del mismo proceso, en un puerto libre de 127.0.0.1, con pasarela mock,
 * sin emails y sin límites por IP. Esos valores valen solo para este proceso: no cambian los
 * valores por defecto de la aplicación ni los de un servidor que ya esté corriendo.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const util = require("util");

const TEST_NAME = /(demo|prueba|test)/i;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Error de uso o de protección: se muestra solo el mensaje, sin pila */
class ScriptError extends Error {}

/** Opciones "--nombre valor" y banderas "--nombre". `spec`: { nombre: "value" | "flag" } */
const parseArgs = (args, spec) => {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith("--") ? args[i].slice(2) : null;
    if (!name || !spec[name]) throw new ScriptError(`Opción desconocida: ${name ? args[i] : "(valor suelto)"}`);
    if (spec[name] === "flag") options[name] = true;
    else {
      if (args[i + 1] === undefined || args[i + 1].startsWith("--")) {
        throw new ScriptError(`Falta el valor de ${args[i]}`);
      }
      options[name] = args[++i];
    }
  }
  return options;
};

const positiveInt = (value, fallback, name, max) => {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new ScriptError(`--${name} tiene que ser un número entero entre 1 y ${max}`);
  }
  return n;
};

const assertNotProduction = () => {
  if (process.env.NODE_ENV === "production" || process.env.RENDER) {
    throw new ScriptError("Este script no corre en producción (NODE_ENV=production o entorno de Render)");
  }
};

/**
 * Validar el destino de --db. No muestra nunca la URL (puede llevar la contraseña)
 * @returns {{ dialect: "sqlite"|"postgres", url: string, file?: string, label: string }}
 */
const parseDbTarget = (value, baseDir) => {
  if (!value) {
    throw new ScriptError("Falta --db: un archivo .sqlite de prueba o una URL postgres://...@localhost/<base de prueba>");
  }
  if (/^postgres(ql)?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new ScriptError("La URL de Postgres no es válida (los caracteres especiales de la clave van codificados)");
    }
    // Un ?host=... cambiaría el servidor al que se conecta
    if (url.search || url.hash) throw new ScriptError("La URL de Postgres no puede llevar parámetros (?...) ni #");
    if (!LOCAL_HOSTS.includes(url.hostname.toLowerCase())) {
      throw new ScriptError("Solo se admite un Postgres local (localhost o 127.0.0.1)");
    }
    const name = decodeURIComponent(url.pathname.slice(1));
    if (!TEST_NAME.test(name)) {
      throw new ScriptError('El nombre de la base tiene que contener "demo", "prueba" o "test"');
    }
    return { dialect: "postgres", url: value, label: `Postgres local, base "${name}"` };
  }
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(value)) throw new ScriptError("Tipo de base no admitido");

  const raw = value.replace(/^sqlite:/i, "");
  if (raw.includes(":memory:") || /[?#%]/.test(raw)) {
    throw new ScriptError("--db tiene que ser la ruta de un archivo .sqlite (sin ?, # ni %)");
  }
  let file = path.resolve(baseDir, raw);
  // Un enlace se valida por el archivo al que apunta
  if (fs.existsSync(file)) file = fs.realpathSync(file);
  if (!/\.sqlite$/i.test(file) || !TEST_NAME.test(path.basename(file))) {
    throw new ScriptError('El archivo tiene que terminar en .sqlite y llevar "demo", "prueba" o "test" en el nombre');
  }
  return { dialect: "sqlite", url: `sqlite:${file}`, file, label: `SQLite ${file}` };
};

// Todo lo que lee la aplicación queda fijado acá, sin heredar la consola ni el .env
const isolateEnv = (databaseUrl) => {
  const dotenv = require("dotenv");
  dotenv.config = () => ({ parsed: {} });
  for (const name of [
    "TRUST_PROXY", "CORS_ORIGIN", "BACKEND_URL", "PAYMENT_ACCOUNTS_KEY", "MERCADOPAGO_ACCESS_TOKEN",
    "NAVE_CLIENT_ID", "NAVE_CLIENT_SECRET", "RESEND_FROM", "JWT_EXPIRES_IN",
  ]) {
    delete process.env[name];
  }
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    DB_SSL: "false",
    DB_SYNC_ALTER: "false",
    NODE_ENV: "development",
    PAYMENT_PROVIDER: "mock",
    RESEND_API_KEY: "",
    FRONTEND_URL: "http://localhost:3000",
    JWT_SECRET: crypto.randomBytes(32).toString("hex"),
    MAX_TICKETS_PER_PURCHASE: "10",
    MAX_PENDING_PER_EMAIL: "5",
    MAX_PENDING_LOT_PERCENT: "40",
    PAYMENT_WINDOW_MINUTES: "",
    PURCHASE_HOLD_MINUTES: "",
    RATE_LIMIT_CHECKOUT_MAX: "0",
    RATE_LIMIT_AUTH_MAX: "0",
    RATE_LIMIT_WEBHOOK_MAX: "0",
    RATE_LIMIT_TICKETS_MAX: "0",
  });
};

// Indicios de una base que no es de prueba. Solo lee, antes de tocar el esquema
const assertTestData = async (sequelize) => {
  const tables = (await sequelize.getQueryInterface().showAllTables()).map((t) =>
    typeof t === "string" ? t : t.tableName
  );
  const count = async (sql) => Number((await sequelize.query(sql, { type: "SELECT" }))[0].n);

  if (tables.includes("Purchases")) {
    const real = await count(
      'SELECT COUNT(*) AS n FROM "Purchases" WHERE "paymentGatewayId" IS NOT NULL ' +
        "AND \"paymentGatewayId\" NOT LIKE 'mock!_%' ESCAPE '!'"
    );
    if (real) {
      throw new ScriptError(`La base tiene ${real} compra(s) de una pasarela que no es la simulada: no se toca`);
    }
  }
  if (tables.includes("PaymentAccounts") && (await count('SELECT COUNT(*) AS n FROM "PaymentAccounts"'))) {
    throw new ScriptError("La base tiene cuentas de cobro cargadas: no se toca. Usá un archivo o una base nueva");
  }
};

/** Guarda lo que loguea la aplicación en vez de mostrarlo */
const captureLogs = () => {
  const original = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  const keep = (...args) => lines.push(util.format(...args));
  console.log = console.warn = console.error = keep;
  return { lines, restore: () => Object.assign(console, original) };
};

const say = (text = "") => process.stdout.write(`${text}\n`);

/** Atrasar la fecha de una compra de prueba para que el barrido de vencidas la tome */
const backdatePurchase = async (sequelize, id, hours = 24) => {
  const Purchase = require("../../models/Purchase");
  await sequelize.getQueryInterface().bulkUpdate(
    "Purchases",
    { createdAt: new Date(Date.now() - hours * 60 * 60 * 1000) },
    { id },
    {},
    { createdAt: Purchase.rawAttributes.createdAt }
  );
};

/** Cliente HTTP mínimo. `call` devuelve el resultado; `ok` lanza si no es 2xx */
const apiClient = (base, defaultToken) => {
  const call = async (method, url, body, { token = defaultToken } = {}) => {
    const started = process.hrtime.bigint();
    const response = await fetch(`${base}${url}`, {
      method,
      // Una redirección podría llevar la escritura a otro servidor
      redirect: "error",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { status: response.status, data, ms: Number(process.hrtime.bigint() - started) / 1e6 };
  };
  const ok = async (method, url, body, options) => {
    const result = await call(method, url, body, options);
    if (result.status >= 300) {
      throw new ScriptError(`${method} ${url} respondió ${result.status}: ${result.data?.message || "sin mensaje"}`);
    }
    return result.data;
  };
  return { call, ok };
};

/**
 * Abrir la base de prueba y levantar la aplicación en un puerto libre
 * @param {string} dbArg valor de --db
 */
const openLocalApp = async (dbArg) => {
  assertNotProduction();
  // INIT_CWD: la carpeta desde donde se llamó a `npm run`
  const target = parseDbTarget(dbArg, process.env.INIT_CWD || process.cwd());
  const wantedAdmin = { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD };
  isolateEnv(target.url);
  if (target.file) fs.mkdirSync(path.dirname(target.file), { recursive: true });

  const { sequelize } = require("../../config/database");
  await sequelize.authenticate();
  let server;
  try {
    await assertTestData(sequelize);

    const app = require("../../server"); // registra los modelos (no arranca solo)
    const AuditLog = require("../../models/AuditLog");
    const User = require("../../models/User");
    const { initSalesTotals } = require("../../utils/salesTotals");
    const { ensureAdmin } = require("../../utils/admin");
    const jwt = require("jsonwebtoken");

    await sequelize.sync({ alter: false });
    await AuditLog.ensureAppendOnlyTrigger();
    await initSalesTotals();

    // Primer admin solo si la base no tiene ninguno; nunca se cambia la clave de uno existente
    let createdAdmin = null;
    const findAdmin = () => User.findOne({ where: { role: "admin" }, order: [["createdAt", "ASC"]] });
    let admin = await findAdmin();
    if (!admin) {
      const email = wantedAdmin.email || "admin@local.test";
      const password = wantedAdmin.password || crypto.randomBytes(9).toString("base64url");
      process.env.ADMIN_EMAIL = email;
      process.env.ADMIN_PASSWORD = password;
      await ensureAdmin();
      admin = await findAdmin();
      if (!admin) {
        throw new ScriptError("No se pudo crear el admin (revisá ADMIN_EMAIL y que ADMIN_PASSWORD tenga 8 o más caracteres)");
      }
      createdAdmin = { email, password: wantedAdmin.password ? "(la de ADMIN_PASSWORD)" : password };
    }
    const token = jwt.sign({ id: admin.id, v: admin.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "2h" });

    server = await new Promise((resolve, reject) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
      listening.on("error", reject);
    });
    const api = apiClient(`http://127.0.0.1:${server.address().port}`, token);

    const close = async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await sequelize.close();
    };
    return { target, sequelize, api, createdAdmin, close };
  } catch (error) {
    if (server) server.close();
    await sequelize.close();
    throw error;
  }
};

/**
 * Ejecutar un script: muestra el error (con las últimas líneas de la app si no es de uso) y fija
 * el código de salida (el que devuelva `main`, o 2 si falla)
 */
const runScript = async (main) => {
  const logs = captureLogs();
  try {
    process.exitCode = (await main(logs)) || 0;
  } catch (error) {
    logs.restore();
    if (error instanceof ScriptError) console.error(`Error: ${error.message}`);
    else {
      console.error(logs.lines.filter((l) => !l.startsWith('{"audit"')).slice(-20).join("\n"));
      console.error(error.stack || error);
    }
    process.exitCode = 2;
  } finally {
    logs.restore();
  }
};

module.exports = {
  ScriptError,
  parseArgs,
  positiveInt,
  assertNotProduction,
  parseDbTarget,
  assertTestData,
  apiClient,
  openLocalApp,
  backdatePurchase,
  runScript,
  say,
};
