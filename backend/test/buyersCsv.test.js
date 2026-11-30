// CSV de compradores (PC.08; PLAN.md > P-5): utils/buyersCsv.js y GET .../export. SQLite en
// memoria. La zona horaria del proceso se cambia a propósito: las fechas salen en hora argentina
process.env.TZ = "Asia/Tokyo";
const h = require("../testHelpers/buyersHarness");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

const Purchase = require("../models/Purchase");
const Ticket = require("../models/Ticket");
const AuditLog = require("../models/AuditLog");
const csv = require("../utils/buyersCsv");
const { generateTicketCode } = require("../utils/ticketCode");

const { newEvent, item, pay } = h;

before(h.start);
after(h.stop);

const HEADER_LINE =
  '"Codigo";"Lote";"Estado entrada";"Ingreso";"Comprador";"Email";"Estado compra";"Fecha compra";"Tipo";"Titular";"Patente"';
const BOM = "﻿";

const exportUrl = (event, query = "") => `/api/purchases/event/${event.id}/export${query}`;
const download = async (event, who = "admin", query = "") => {
  const res = await h.request("GET", exportUrl(event, query), { token: h.tokens[who] });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: bytes.toString("utf8") };
};
const audits = (event) =>
  AuditLog.findAll({ where: { action: "PURCHASES_EXPORT", eventId: event.id } });

// Hora de Argentina (UTC-3, sin horario de verano) escrita a mano, para no repetir el código
const argentina = (date) => {
  const d = new Date(new Date(date).getTime() - 3 * 3600 * 1000);
  const two = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}, ` +
    `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`
  );
};
const quoted = (values) => values.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";");

/**
 * Compras directas en la base. `tickets(i)` = cuántas entradas tiene cada una
 * @returns {{ purchases, lines: () => string[] }} `lines` = filas esperadas del CSV
 */
const seed = async (event, count, { tickets = () => 1, data = () => ({}) } = {}) => {
  const base = Date.parse("2026-01-02T01:05:09.000Z");
  const statuses = ["completed", "pending", "failed", "refunded"];
  const purchases = Array.from({ length: count }, (_, i) => ({
    id: crypto.randomUUID(), eventId: event.id, buyerName: `Persona ${i}`, buyerEmail: `p${i}@test.com`,
    status: statuses[i % 4], lotName: "De la compra", quantity: 1, totalPrice: 10,
    createdAt: new Date(base + Math.floor(i / 7) * 3600 * 1000), ...data(i),
  }));
  await Purchase.bulkCreate(purchases, { validate: false });
  const own = new Map();
  const rows = purchases.flatMap((p, i) => {
    const list = Array.from({ length: tickets(i) }, (_, k) => {
      const status = ["valid", "used", "void"][(i + k) % 3];
      return {
        eventId: event.id, purchaseId: p.id, code: generateTicketCode(), status,
        usedAt: status === "used" ? new Date(base + i * 60000) : null,
        lotName: k % 2 ? null : "De la entrada",
      };
    });
    own.set(p.id, list);
    return list;
  });
  await Ticket.bulkCreate(rows);

  const stateOf = { valid: "Válida", used: "Ingresó", void: "Anulada" };
  const purchaseState = { completed: "Pagada", pending: "Pendiente", failed: "Rechazada", refunded: "Reembolsada" };
  const lines = () =>
    [...purchases]
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .flatMap((p) =>
        [...own.get(p.id)]
          .sort((a, b) => (a.code < b.code ? -1 : 1))
          .map((t) =>
            quoted([
              t.code, t.lotName || p.lotName || "", stateOf[t.status], t.usedAt ? argentina(t.usedAt) : "",
              p.buyerName, p.buyerEmail, purchaseState[p.status], argentina(p.createdAt),
              "Entrada", "", "",
            ])
          )
      );
  return { purchases, lines };
};

const fileOf = (lines) => BOM + [HEADER_LINE, ...lines].join("\r\n");

// ---------------------------------------------------------------------------------------
// Funciones puras
// ---------------------------------------------------------------------------------------

test("celdas: las que Excel tomaría como fórmula llevan ' y las comillas se duplican", () => {
  for (const text of ['=HYPERLINK("http://x";"y")', "+1", "-2", "@x", "\tTab", "\rRetorno", "=", "-"]) {
    assert.equal(csv.cell(text), `"'${text.replace(/"/g, '""')}"`, JSON.stringify(text));
  }
  for (const text of ["Ana", "a=b", " =1", "1+1", "ana@x.com", "'ya", ""]) {
    assert.equal(csv.cell(text), `"${text}"`, text);
  }
  assert.equal(csv.cell('dijo "hola"'), '"dijo ""hola"""');
  assert.equal(csv.cell(null), '""');
  assert.equal(csv.cell(undefined), '""');
  assert.equal(csv.cell(0), '"0"');
  assert.equal(csv.cell(-5), `"'-5"`);
  assert.equal(csv.csvLine(["a;b", "c\r\nd"]), '"a;b";"c\r\nd"');
});

test("fechas: hora de Argentina en 24 horas, sin importar la zona del servidor", () => {
  assert.equal(new Date("2026-01-01T00:00:00Z").getTimezoneOffset(), -540, "el proceso no está en Argentina");
  assert.equal(csv.formatDate("2026-01-02T01:05:09Z"), "1/1/2026, 22:05:09");
  assert.equal(csv.formatDate("2026-01-02T03:00:00Z"), "2/1/2026, 00:00:00", "medianoche es 00");
  assert.equal(csv.formatDate("2026-07-10T15:30:00Z"), "10/7/2026, 12:30:00");
  assert.equal(csv.formatDate(null), "");
  assert.equal(csv.formatDate(undefined), "");
});

test("nombre del archivo: solo caracteres seguros, hasta 80, y un nombre por defecto", () => {
  assert.equal(csv.csvFileName("Fiesta de Año"), "compradores-Fiesta_de_A_o.csv");
  assert.equal(csv.csvFileName('a"; filename="x.exe\r\nSet-Cookie: 1'), "compradores-a_filename_x_exe_Set-Cookie_1.csv");
  assert.equal(csv.csvFileName("../../etc"), "compradores-_etc.csv");
  assert.equal(csv.csvFileName("x".repeat(300)), `compradores-${"x".repeat(80)}.csv`);
  assert.equal(csv.csvFileName(""), "compradores-evento.csv");
  assert.equal(csv.csvFileName(null), "compradores-evento.csv");
  assert.match(csv.csvFileName("🎉🎉"), /^compradores-[\w-]+\.csv$/);
});

// ---------------------------------------------------------------------------------------
// Descarga
// ---------------------------------------------------------------------------------------

test("450 compras: todas las entradas una vez, en orden, con BOM, ; y CRLF; cabeceras y auditoría", async (t) => {
  const event = await newEvent([["General"]], { title: 'Fiesta "Año" 2026', organizerId: h.users.orgA.id });
  const other = await newEvent();
  const { lines } = await seed(event, 450, { tickets: (i) => i % 4 });
  await seed(other, 3, { data: () => ({ buyerName: "De otro evento" }) });
  const logged = [];
  t.mock.method(console, "log", (...args) => logged.push(args.join(" ")));

  const res = await download(event, "orgA", "?status=pending&q=nadie");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(res.headers.get("content-disposition"), 'attachment; filename="compradores-Fiesta_A_o_2026.csv"');
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual([...res.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const expected = lines();
  assert.equal(expected.length, 673);
  assert.equal(res.text, fileOf(expected));
  assert.ok(!res.text.endsWith("\r\n"), "sin salto final");
  assert.doesNotMatch(res.text, /De otro evento/);

  const [record, ...rest] = await audits(event);
  assert.equal(rest.length, 0);
  assert.equal(record.result, "success");
  assert.deepEqual(record.details, { rows: 673 });
  assert.equal(record.actorId, h.users.orgA.id);
  assert.equal(record.actorRole, "organizer");
  assert.deepEqual([record.entityType, record.entityId], ["Event", event.id]);
  const trace = JSON.stringify(record) + logged.filter((l) => l.includes("PURCHASES_EXPORT")).join();
  assert.doesNotMatch(trace, /Persona|@test\.com|Fiesta/);
  assert.equal(logged.filter((l) => l.includes('"action":"PURCHASES_EXPORT"')).length, 1);

  assert.equal((await download(event)).text, res.text, "el admin recibe lo mismo");
  assert.equal((await audits(event)).length, 2, "un registro por descarga");
});

test("múltiplos exactos de la tanda y tandas enteras sin entradas", async () => {
  for (const count of [200, 400]) {
    const event = await newEvent();
    const { lines } = await seed(event, count);
    assert.equal((await download(event)).text, fileOf(lines()), `${count}`);
  }
  // Las 230 compras más nuevas no tienen entradas: la primera tanda no escribe filas
  const event = await newEvent();
  const { lines } = await seed(event, 260, { tickets: (i) => (i < 30 ? 1 : 0) });
  const res = await download(event);
  assert.equal(res.text, fileOf(lines()));
  assert.equal(lines().length, 30);
});

test("evento sin entradas: solo la cabecera, y se audita con 0 filas", async () => {
  const event = await newEvent([["General"]], { title: "¡¡¡" });
  assert.equal((await download(event)).text, BOM + HEADER_LINE);
  await seed(event, 3, { tickets: () => 0 });
  const res = await download(event);
  assert.equal(res.text, BOM + HEADER_LINE);
  assert.deepEqual((await audits(event)).map((a) => a.details), [{ rows: 0 }, { rows: 0 }]);
});

test("datos maliciosos del comprador salen como texto, dentro de su celda", async () => {
  const event = await newEvent();
  const evil = ['=HYPERLINK("http://mal.test";"click")', "+1", "-2", "@x", "\tinicio", 'a";"b', "línea\r\nnueva"];
  const { lines } = await seed(event, evil.length, {
    data: (i) => ({ buyerName: evil[i], buyerEmail: `=${i}@test.com`, createdAt: new Date(Date.UTC(2026, 0, 20 - i)) }),
  });
  const { text } = await download(event);
  assert.ok(text.includes(`"'=HYPERLINK(""http://mal.test"";""click"")"`));
  for (const safe of [`"'+1"`, `"'-2"`, `"'@x"`, `"'\tinicio"`, `"a"";""b"`, `"línea\r\nnueva"`, `"'=0@test.com"`]) {
    assert.ok(text.includes(safe), JSON.stringify(safe));
  }
  assert.equal(text.split('\r\n"').length - 1, lines().length);
  assert.doesNotMatch(text, /(^|;)"[=+\-@\t\r]/m);
});

test("de punta a punta: compra pagada con ingreso, cortesía y compra anulada", async () => {
  const event = await newEvent([["General"]]);
  const paid = await pay(event, { items: [item(event.lots[0], 2)], buyerName: "Paga" });
  const gift = await h.courtesy(event, 1);
  const voided = await pay(event, { items: [item(event.lots[0], 1)], buyerName: "Anulada" });
  await h.checkout(event, { items: [item(event.lots[0], 1)], buyerName: "En pago" });
  await h.voidRequest(event, voided);
  const [code] = await h.codesOf(paid);
  assert.equal(await h.scan(event, code), "admitted");

  const rows = (await download(event)).text.split("\r\n").slice(1).map((l) => l.slice(1, -1).split('";"'));
  assert.equal(rows.length, 4);
  const byCode = Object.fromEntries(rows.map((r) => [r[0], r]));
  assert.deepEqual(byCode[code].slice(1, 3), ["General", "Ingresó"]);
  assert.match(byCode[code][3], /^\d{1,2}\/\d{1,2}\/\d{4}, \d{2}:\d{2}:\d{2}$/);
  assert.deepEqual(byCode[gift.Tickets[0].code].slice(1, 3), ["", "Válida"]);
  const [dead] = await h.codesOf(voided);
  assert.deepEqual([byCode[dead][2], byCode[dead][6]], ["Anulada", "Reembolsada"]);
  assert.ok(!rows.some((r) => r[4] === "En pago"));
});

// ---------------------------------------------------------------------------------------
// Errores y cortes
// ---------------------------------------------------------------------------------------

const quiet = (t) => {
  const lines = [];
  t.mock.method(console, "error", (...args) => lines.push(args.join(" ")));
  return lines;
};

test("fallo antes de empezar: 500 en JSON, sin archivo ni auditoría", async (t) => {
  const event = await newEvent();
  const logged = quiet(t);
  t.mock.method(Purchase, "findAll", async () => {
    throw new Error("fallo con filtrado@test.com");
  });
  const res = await download(event);
  assert.equal(res.status, 500);
  assert.deepEqual(JSON.parse(res.text), { success: false, message: "Error al exportar las compras" });
  assert.equal(res.headers.get("content-disposition"), null);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal((await audits(event)).length, 0);
  assert.doesNotMatch(logged.join(), /filtrado/);
});

test("fallo a mitad: se corta la conexión (no parece completo) y se audita como fallo", async (t) => {
  const event = await newEvent();
  await seed(event, 450);
  const logged = quiet(t);
  const real = Purchase.findAll;
  let calls = 0;
  t.mock.method(Purchase, "findAll", function () {
    if (++calls === 2) return Promise.reject(new Error("fallo con filtrado@test.com"));
    return real.apply(this, arguments);
  });
  await assert.rejects(download(event));
  const [record, ...rest] = await audits(event);
  assert.equal(rest.length, 0);
  assert.equal(record.result, "failure");
  assert.deepEqual(record.details, { rows: 200 });
  assert.ok(logged.some((l) => l.includes(`Error al exportar las compras del evento ${event.id}`)));
  assert.doesNotMatch(logged.join(), /filtrado/);
});

test("el cliente corta la descarga: deja de leer y se audita como fallo", async (t) => {
  const event = await newEvent();
  await seed(event, 450);
  const real = Ticket.findAll;
  let calls = 0;
  t.mock.method(Ticket, "findAll", async function () {
    if (++calls > 1) await new Promise((resolve) => setTimeout(resolve, 400));
    return real.apply(this, arguments);
  });
  const controller = new AbortController();
  const res = await h.request("GET", exportUrl(event), { token: h.tokens.admin, signal: controller.signal });
  await res.body.getReader().read();
  controller.abort();

  let records = [];
  for (let i = 0; i < 100 && !records.length; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    records = await audits(event);
  }
  assert.equal(records.length, 1);
  assert.equal(records[0].result, "failure");
  assert.ok(records[0].details.rows < 450, JSON.stringify(records[0].details));
  assert.ok(calls < 3, "no sigue leyendo tandas");
});

test("si falla la auditoría, la descarga sale igual", async (t) => {
  const event = await newEvent();
  const { lines } = await seed(event, 3);
  const logged = quiet(t);
  t.mock.method(AuditLog, "create", async () => {
    throw new Error("sin auditoría");
  });
  const res = await download(event);
  assert.equal(res.status, 200);
  assert.equal(res.text, fileOf(lines()));
  assert.ok(logged.includes("AUDIT_WRITE_FAILED action=PURCHASES_EXPORT"));
});

test("sin permiso no se genera ni se audita una exportación", async () => {
  const event = await newEvent([["General"]], { organizerId: h.users.orgA.id });
  await seed(event, 2);
  for (const who of ["orgB", "staff"]) assert.equal((await download(event, who)).status, 403, who);
  assert.equal((await h.request("GET", exportUrl(event))).status, 401);
  assert.equal((await audits(event)).length, 0);
});
