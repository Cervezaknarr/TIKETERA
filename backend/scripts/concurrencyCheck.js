/**
 * Ensayo de concurrencia de los totalizadores en una base Postgres LOCAL DE PRUEBA: compras,
 * webhooks (repetidos y tardíos), vencimientos, anulaciones, cortesías y escaneos simultáneos
 * sobre un mismo evento nuevo (docs/postgres-totalizadores.md).
 *
 *   node scripts/concurrencyCheck.js --db <URL> [--operaciones 400] [--paralelo 20]
 *
 * Con un archivo SQLite corre de a una operación: sirve para probar el script, NO la concurrencia.
 * Código de salida: 0 todo bien; 1 hubo deadlocks, respuestas inesperadas o diferencias; 2 error.
 */
const crypto = require("crypto");
const { parseArgs, positiveInt, openLocalApp, backdatePurchase, runScript, say } = require("./lib/localTestEnv");

const pick = (list) => list[crypto.randomInt(list.length)];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ejecuta las tareas con `parallel` en simultáneo. Un fallo no frena a las demás */
const pool = async (tasks, parallel, onError) => {
  let next = 0;
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      while (next < tasks.length) await tasks[next++]().catch(onError);
    })
  );
};

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))];

/** Mira cada 100 ms cuántas conexiones de la base esperan un bloqueo, con una conexión aparte */
const watchLocks = async (url) => {
  const { Client } = require("pg");
  const client = new Client({ connectionString: url, ssl: false });
  await client.connect();
  const seen = { samples: 0, withWait: 0, maxWaiters: 0, maxMs: 0, maxTotalsMs: 0 };
  const deadlocks = async () =>
    Number(
      (await client.query("SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"))
        .rows[0].deadlocks
    );
  const before = await deadlocks();
  let running = true;
  const loop = (async () => {
    while (running) {
      // La espera se mide desde que empezó la consulta bloqueada
      const { rows } = await client.query(
        `SELECT COUNT(*) AS n,
                COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0) AS ms,
                COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000)
                  FILTER (WHERE query LIKE '%INSERT INTO "SalesTotals"%'), 0) AS totals_ms
           FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`
      );
      seen.samples++;
      if (Number(rows[0].n)) seen.withWait++;
      seen.maxWaiters = Math.max(seen.maxWaiters, Number(rows[0].n));
      seen.maxMs = Math.max(seen.maxMs, Number(rows[0].ms));
      seen.maxTotalsMs = Math.max(seen.maxTotalsMs, Number(rows[0].totals_ms));
      await sleep(100);
    }
  })();
  // Si el muestreo falla, el error sale al detenerlo
  loop.catch(() => {});
  return async () => {
    running = false;
    try {
      await loop;
      await sleep(2000); // Postgres publica sus estadísticas con demora
      return { ...seen, deadlocks: (await deadlocks()) - before };
    } finally {
      await client.end();
    }
  };
};

runScript(async (logs) => {
  const options = parseArgs(process.argv.slice(2), { db: "value", operaciones: "value", paralelo: "value" });
  const operations = positiveInt(options.operaciones, 400, "operaciones", 20000);
  const requested = positiveInt(options.paralelo, 20, "paralelo", 100);
  const app = await openLocalApp(options.db);
  let stopWatching = null;
  try {
    const { releaseExpiredPurchases } = require("../utils/purchases");
    const { rebuildEvent } = require("../utils/salesTotals");
    const postgres = app.target.dialect === "postgres";
    const parallel = postgres ? requested : 1;
    if (!postgres) say("AVISO: en SQLite corre de a una operación: no prueba la concurrencia.");

    const { event } = await app.api.ok("POST", "/api/events", {
      title: `Prueba de concurrencia ${new Date().toISOString()}`,
      description: "Datos ficticios para el ensayo de concurrencia.",
      date: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      location: "Salón de pruebas",
      status: "published",
      lots: ["A", "B", "C"].map((name) => ({ name: `Lote ${name}`, price: 1000, quantity: 1000000 })),
    });
    const [a] = event.lots;
    const { pack } = await app.api.ok("POST", `/api/events/${event.id}/packs`, {
      lotId: a.id, quantity: 4, discountPercent: 10,
    });

    const times = new Map();
    const unexpected = [];
    const request = async (name, method, url, body, expected = [200]) => {
      const result = await app.api.call(method, url, body);
      if (!times.has(name)) times.set(name, []);
      times.get(name).push(result.ms);
      if (!expected.includes(result.status)) {
        unexpected.push(`${name}: ${result.status} ${result.data?.message || ""}`);
      }
      return result;
    };
    const onError = async (error) => unexpected.push(`excepción: ${error.name}: ${error.message}`);
    // A la vez en Postgres; en SQLite una detrás de otra (no admite transacciones simultáneas)
    const together = async (...actions) => {
      if (postgres) await Promise.all(actions.map((action) => action()));
      else for (const action of actions) await action();
    };

    let buyers = 0;
    const checkout = async () => {
      const n = buyers++;
      // Carritos con lotes en distinto orden: es donde un bloqueo mal ordenado daría deadlock
      const lots = [...event.lots].sort(() => crypto.randomInt(3) - 1).slice(0, 1 + (n % 3));
      const { data } = await request(
        "checkout", "POST", "/api/purchases/checkout",
        {
          eventId: event.id,
          buyerName: `Carga ${n}`,
          buyerEmail: `carga.${n}@example.com`,
          items: lots.map((l) => ({ lotId: l.id, quantity: 1 + (n % 2) })),
          ...(n % 4 === 0 ? { packs: [{ packId: pack.id, count: 1 }] } : {}),
        },
        [201]
      );
      if (!data?.purchase) throw new Error("checkout sin compra");
      return data.purchase;
    };
    const notify = (purchase, status) =>
      request(`webhook ${status}`, "POST", "/api/purchases/webhook", {
        paymentGatewayId: purchase.paymentGatewayId, status,
      });

    // Compras pagas de partida: son las que después se anulan, se devuelven y se escanean
    const paid = [];
    const codes = [];
    await pool(
      Array.from({ length: Math.ceil(operations / 4) }, () => async () => {
        const purchase = await checkout();
        await notify(purchase, "approved");
        paid.push(purchase);
      }),
      parallel,
      onError
    );
    const Ticket = require("../models/Ticket");
    codes.push(...(await Ticket.findAll({ where: { eventId: event.id }, attributes: ["code"] })).map((t) => t.code));
    if (!paid.length || !codes.length) throw new Error(`No se pudo preparar el ensayo: ${unexpected[0]}`);

    const scan = (device, list) =>
      request("escaneo", "POST", `/api/checkin/events/${event.id}/sync`, {
        deviceId: device,
        since: new Date().toISOString(),
        scans: list.map((code) => ({ id: crypto.randomUUID(), code, scannedAt: new Date().toISOString() })),
      });
    const panelVoid = (purchase) =>
      request(
        "anulación panel", "POST", `/api/purchases/event/${event.id}/${purchase.id}/void`,
        { reason: "Ensayo de concurrencia" }, [200, 400]
      );

    const kinds = [
      // Venta con el aviso de pago repetido al mismo tiempo
      async () => {
        const purchase = await checkout();
        await together(() => notify(purchase, "approved"), () => notify(purchase, "approved"));
        paid.push(purchase);
      },
      async () => notify(await checkout(), "rejected"),
      // Doble anulación, a la vez que se escanean entradas
      async () => {
        const target = pick(paid);
        await together(() => panelVoid(target), () => panelVoid(target), () => scan("puerta-3", [pick(codes)]));
      },
      async () => notify(pick(paid), "refunded"),
      // El mismo grupo de entradas en dos dispositivos
      async () => {
        const list = [pick(codes), pick(codes), pick(codes)];
        await together(() => scan("puerta-1", list), () => scan("puerta-2", list));
      },
      // Vencimiento contra pago que llega en ese momento
      async () => {
        const purchase = await checkout();
        await backdatePurchase(app.sequelize, purchase.id);
        await together(releaseExpiredPurchases, () => notify(purchase, "approved"));
      },
      // Cortesía: alta y, la mitad de las veces, doble anulación
      async () => {
        const { data } = await request(
          "cortesía", "POST", `/api/courtesies/event/${event.id}`,
          { name: "Cortesía de carga", email: "cortesia@example.com", quantity: 2 }, [201]
        );
        if (!data?.courtesy || crypto.randomInt(2)) return;
        const url = `/api/courtesies/event/${event.id}/${data.courtesy.id}/void`;
        const cancel = () => request("anulación cortesía", "POST", url, {}, [200, 409]);
        await together(cancel, cancel);
      },
      // Queda pendiente
      async () => checkout(),
    ];

    say(`Ensayo: ${operations} operaciones, ${parallel} en paralelo ...`);
    if (postgres) stopWatching = await watchLocks(app.target.url);

    // Mientras tanto, la verificación corre varias veces: con la cabecera bloqueada tiene que dar 0
    let running = true;
    let checks = 0;
    let midDifferences = 0;
    const verifyLoop = (async () => {
      while (running) {
        await sleep(postgres ? 1000 : 100);
        if (!postgres) break;
        const { differences } = await rebuildEvent(event.id);
        checks++;
        midDifferences += differences.length;
      }
    })().catch(onError);

    const started = Date.now();
    await pool(Array.from({ length: operations }, (_, i) => kinds[i % kinds.length]), parallel, onError);
    const seconds = (Date.now() - started) / 1000;
    running = false;
    await verifyLoop;
    const locks = stopWatching ? await stopWatching() : null;
    stopWatching = null;

    const { differences } = await rebuildEvent(event.id);
    const matching = (regex) => logs.lines.filter((line) => regex.test(line)).length;
    const deadlockLogs = matching(/deadlock|40P01/i);
    const poolTimeouts = matching(/ConnectionAcquireTimeout/i);

    logs.restore();
    say(`Evento ${event.id}. Duración: ${seconds.toFixed(1)} s`);
    say("Tiempos por pedido en ms (cantidad, p50, p95, máximo):");
    for (const [name, list] of times) {
      list.sort((x, y) => x - y);
      say(`  ${name.padEnd(20)} ${String(list.length).padStart(5)} ${percentile(list, 50).toFixed(0).padStart(7)} ` +
        `${percentile(list, 95).toFixed(0).padStart(7)} ${list[list.length - 1].toFixed(0).padStart(7)}`);
    }
    if (locks) {
      say(`Bloqueos: ${locks.withWait} de ${locks.samples} muestras con esperas; máximo ${locks.maxWaiters} a la vez; ` +
        `espera más larga vista ${locks.maxMs.toFixed(0)} ms (en SalesTotals ${locks.maxTotalsMs.toFixed(0)} ms)`);
      say(`Deadlocks según Postgres: ${locks.deadlocks}`);
    }
    say(`Deadlocks en el log: ${deadlockLogs}. Esperas agotadas de conexión: ${poolTimeouts}`);
    say(`Respuestas inesperadas: ${unexpected.length}`);
    for (const line of unexpected.slice(0, 10)) say(`  ${line}`);
    say(`Verificaciones durante la carga: ${checks}, diferencias: ${midDifferences}`);
    say(`Verificación final: ${differences.length ? `${differences.length} cubeta(s) CON DIFERENCIAS` : "sin diferencias"}`);
    for (const { bucket, diff } of differences) say(`  ${bucket}: ${JSON.stringify(diff)}`);

    const failed = Boolean(
      (locks && locks.deadlocks) || deadlockLogs || poolTimeouts || unexpected.length ||
      midDifferences || differences.length
    );
    say(failed ? "RESULTADO: CON PROBLEMAS" : "RESULTADO: OK");
    return failed ? 1 : 0;
  } finally {
    if (stopWatching) await stopWatching().catch(() => {});
    await app.close();
  }
});
