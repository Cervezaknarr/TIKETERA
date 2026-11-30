// Cortesías en «Compradores»: solo las ve el admin (PLAN.md > EQ-1). DOM simulado con node:vm.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const FRONT = path.join(__dirname, "..", "..", "frontend");
const read = (f) => fs.readFileSync(path.join(FRONT, f), "utf8");

const EVENT = { id: "e1", title: "Fiesta", location: "Club", date: "2030-01-01T20:00:00Z" };
const lot = (o = {}) => ({
  lotId: "l1", name: "General", soldAs: [], deleted: false, status: "on_sale", quantity: 10, available: 8,
  sold: 2, revenue: 2000, pending: 0, refunded: 0, admitted: 0,
  breakdown: [{ kind: "single", tickets: 2, revenue: 2000 }], ...o,
});
const stats = (lots = [lot()]) => ({
  totals: { sold: 2, revenue: 2000, courtesies: 7, admitted: 0, admittable: 9, available: 8, pending: 0 },
  lots, noLot: null, roundingAdjustment: 0,
});

// Respuestas de /stats y /list: 2 vendidas, 7 cortesías y una compra de cortesía en la lista
const totals = {
  success: true,
  rows: [
    { kind: "event", revenueCents: 200000, courtesyTickets: 7, admittableTickets: 9 },
    { kind: "line", lotId: "l1", lotName: "General", packSize: null, soldTickets: 2, soldCents: 200000 },
  ],
  lots: [{ id: "l1", name: "General", position: 0, quantity: 10, ticketsAvailable: 8, locked: false }],
  packs: [],
};
const page = {
  success: true, page: 1, pageSize: 20, total: 1, totalPages: 1,
  purchases: [{ id: "c1", buyerName: "Ana", buyerEmail: "ana@test.com", quantity: 7, totalPrice: 0, status: "completed",
    courtesy: true, createdAt: "2029-12-01T12:00:00Z", accessToken: "tk", Tickets: [] }],
};

// Carga common.js y, si se pide, un panel, con la API simulada
function load(panel) {
  const els = new Map();
  const get = (id) => {
    if (!els.has(id)) {
      els.set(id, {
        innerHTML: "", textContent: "", value: "",
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {}, scrollIntoView() {},
      });
    }
    return els.get(id);
  };
  const ctx = {
    document: { getElementById: get, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: "http://localhost" },
    scrollTo() {},
    fetch: async (url) => ({
      ok: true,
      status: 200,
      json: async () => {
        if (String(url).endsWith("/stats")) return totals;
        if (String(url).endsWith("/list")) return page;
        return { success: true, event: EVENT };
      },
    }),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read("common.js"), ctx);
  if (panel) {
    for (const m of read(`${panel}/index.html`).matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(m[1], ctx);
  }
  return { ctx, get, run: (code) => vm.runInContext(code, ctx) };
}

test("organizador: con cortesías en stats no muestra la tarjeta, la nota ni ningún texto sobre ellas", async () => {
  const env = load("organizadorGt");
  env.run(`myEvents = [${JSON.stringify(EVENT)}]`);
  await env.run("viewBuyers('e1')");
  assert.match(env.get("bStats").innerHTML, /Ventas por tanda/);
  assert.match(env.get("bList").innerHTML, /ana@test\.com/);
  for (const id of ["view", "bStats", "bStatus", "bList"]) {
    assert.doesNotMatch(env.get(id).innerHTML + env.get(id).textContent, /cortes[ií]a/i, id);
  }
});

test("admin: con cortesías en stats muestra la tarjeta con la cantidad y la nota", async () => {
  const env = load("adminGt");
  await env.run("viewBuyers('e1')");
  const html = env.get("bStats").innerHTML;
  assert.match(html, /Cortesías<\/div><div class="statv">7</);
  assert.match(html, /Las cortesías no pertenecen a ninguna tanda/);
});

test("renderSalesStats oculta las cortesías si no se pide lo contrario", () => {
  const env = load(null);
  env.ctx.data = stats();
  assert.doesNotMatch(env.run("renderSalesStats(data)"), /cortes[ií]a/i);
  assert.doesNotMatch(env.run("renderSalesStats(data, { showCourtesies: false })"), /cortes[ií]a/i);
  assert.match(env.run("renderSalesStats(data, { showCourtesies: true })"), /Cortesías/);
});

test("el total de la tanda concuerda en número: «de 1 vendida» y «de 10 vendidas»", () => {
  const env = load(null);
  env.ctx.data = stats([lot({ quantity: 1, sold: 1 }), lot({ lotId: "l2", name: "VIP", quantity: 10, sold: 1 })]);
  const html = env.run("renderSalesStats(data)");
  assert.match(html, /<b>1<\/b> <span>de 1 vendida<\/span>/);
  assert.match(html, /<b>1<\/b> <span>de 10 vendidas<\/span>/);
});
