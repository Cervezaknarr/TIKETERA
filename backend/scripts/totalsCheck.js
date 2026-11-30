/**
 * Verifica los totalizadores de ventas contra las compras (PLAN.md > P-6).
 *
 *   npm run totals:check                      todos los eventos, no cambia nada
 *   npm run totals:check -- --event <id>      un solo evento
 *   npm run totals:check -- --repair          reescribe las filas con diferencias
 *
 * Usa DATABASE_URL. No sincroniza el esquema: la tabla la crea el servidor al arrancar.
 * Mientras revisa un evento (con o sin --repair), las ventas y escaneos de ese evento esperan:
 * no correrlo en horario de puerta.
 * Código de salida: 0 sin diferencias (o reparadas), 1 con diferencias, 2 error.
 */
const { sequelize } = require("../config/database");
const Event = require("../models/Event");
const SalesTotal = require("../models/SalesTotal");
const { rebuildEvent, eventIdsToCheck } = require("../utils/salesTotals");

const USAGE = "Uso: npm run totals:check -- [--event <id>] [--repair]";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const parseArgs = (args) => {
  const options = { repair: false, eventId: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--repair") options.repair = true;
    else if (args[i] === "--event" && UUID_REGEX.test(args[i + 1] || "")) options.eventId = args[++i];
    else return null;
  }
  return options;
};

const run = async ({ repair, eventId }) => {
  if (eventId) {
    const known =
      (await Event.count({ where: { id: eventId } })) || (await SalesTotal.count({ where: { eventId } }));
    if (!known) throw new Error(`No existe el evento ${eventId}`);
  }
  const ids = eventId ? [eventId] : await eventIdsToCheck();

  let unbalanced = 0;
  for (const id of ids) {
    const { differences } = await rebuildEvent(id, { repair });
    if (!differences.length) {
      console.log(`Evento ${id}: sin diferencias`);
      continue;
    }
    unbalanced++;
    console.log(`Evento ${id}: ${differences.length} cubeta(s) con diferencias${repair ? " (reparadas)" : ""}`);
    for (const { bucket, diff } of differences) {
      const detail = Object.entries(diff)
        .map(([column, v]) => `${column} guardado=${v.stored} correcto=${v.expected}`)
        .join(", ");
      console.log(`  ${bucket}: ${detail}`);
    }
  }
  console.log(`Eventos revisados: ${ids.length}. Con diferencias: ${unbalanced}`);
  return unbalanced && !repair ? 1 : 0;
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  if (!options) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    process.exitCode = await run(options);
  } catch (error) {
    console.error(`No se pudieron verificar los totalizadores: ${error.message}`);
    process.exitCode = 2;
  } finally {
    await sequelize.close();
  }
};

main();
