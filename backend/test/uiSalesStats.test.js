// Interfaz de «Ventas por tanda» (ES.05; docs/ux/estadisticas-por-tanda.md): renderSalesStats y las
// pantallas «Compradores» de admin y organizador, con DOM simulado (node:vm). El último test usa el
// servidor real (SQLite en memoria, pasarela mock).
// NO prueba layout/CSS, tema oscuro, teclado ni el aspecto en un navegador.
process.env.DATABASE_URL = "sqlite::memory:";
process.env.JWT_SECRET = "test-secret";
process.env.NODE_ENV = "test";
process.env.RESEND_API_KEY = ""; // Email inactivo
process.env.PAYMENT_PROVIDER = "mock";
// Valores fijos para que no influya el .env local (dotenv no pisa lo ya definido)
process.env.MAX_TICKETS_PER_PURCHASE = "10";
process.env.MAX_PENDING_PER_EMAIL = "5";
process.env.MAX_PENDING_LOT_PERCENT = "40";
process.env.PAYMENT_WINDOW_MINUTES = "";
process.env.PURCHASE_HOLD_MINUTES = "";
process.env.RATE_LIMIT_CHECKOUT_MAX = "0";
process.env.RATE_LIMIT_WEBHOOK_MAX = "0";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const FRONT = path.join(__dirname, "..", "..", "frontend");
const read = (f) => fs.readFileSync(path.join(FRONT, f), "utf8");

const PANELS = ["adminGt", "organizadorGt"];
const ERROR_MSG =
  '<p class="msg err" role="alert">No se pudieron mostrar las estadísticas. Recargá la página.</p>';

// ---------- Entorno ----------
// Carga common.js y, si se pide, los scripts de un panel. Sin sesión guardada, el `go('events')`
// del final de cada panel solo dibuja el login: no hace pedidos que pisen la vista
function load(panel, { fetch: fetchImpl, origin = "http://localhost" } = {}) {
  const els = new Map();
  const get = (id) => {
    if (!els.has(id)) {
      els.set(id, {
        id, innerHTML: "", textContent: "", value: "",
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {}, scrollIntoView() {},
      });
    }
    return els.get(id);
  };
  const ctx = {
    document: { getElementById: get, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin },
    scrollTo() {},
    confirm: () => true,
    prompt: () => "Devolución de prueba",
    setTimeout,
    fetch: fetchImpl || (async () => assert.fail("no se esperaba ningún pedido")),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const run = (code, name) => vm.runInContext(code, ctx, { filename: name });
  run(read("common.js"), "common.js");
  if (panel) {
    for (const m of read(`${panel}/index.html`).matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      run(m[1], `${panel}/index.html`);
    }
  }
  return {
    ctx,
    get,
    run,
    render(data, options) {
      ctx.__data = data;
      ctx.__options = options;
      return run("renderSalesStats(__data, __options)");
    },
  };
}

// ---------- Datos de ejemplo ----------
const single = (tickets = 0, revenue = 0) => ({ kind: "single", tickets, revenue });
const pack = (packSize, discountPercent, o = {}) => ({
  kind: "pack", packSize, discountPercent, packs: 0, tickets: 0, revenue: 0, offered: true, ...o,
});
const lot = (o = {}) => ({
  lotId: "l1", name: "General", position: 0, soldAs: [], deleted: false, status: "on_sale",
  quantity: 100, available: 100, sold: 0, revenue: 0, pending: 0, refunded: 0, admitted: 0,
  breakdown: [single()], ...o,
});
const gone = (o = {}) =>
  lot({ lotId: "x1", name: "Preventa", position: null, deleted: true, status: null, quantity: null, available: null, ...o });
const stats = ({ totals = {}, lots = [lot()], noLot = null, roundingAdjustment = 0 } = {}) => ({
  totals: { sold: 0, revenue: 0, courtesies: 0, admitted: 0, admittable: 0, available: 0, pending: 0, ...totals },
  lots,
  noLot,
  roundingAdjustment,
});

// Ejemplo completo: el de los wireframes del diseño
const SAMPLE = () =>
  stats({
    totals: { sold: 89, revenue: 1036000, courtesies: 6, admitted: 20, admittable: 95, available: 140, pending: 3 },
    lots: [
      lot({
        lotId: "vip", name: "VIP", status: "sold_out", quantity: 20, available: 0, sold: 20, revenue: 400000,
        admitted: 4, breakdown: [single(20, 400000)],
      }),
      lot({
        lotId: "g1", name: "General 1", soldAs: ["General"], quantity: 100, available: 40, sold: 55,
        revenue: 530000, pending: 3, refunded: 2, admitted: 10,
        breakdown: [
          single(35, 350000),
          pack(2, 10, { packs: 2, tickets: 4, revenue: 36000, offered: false }),
          pack(4, 10, { packs: 4, tickets: 16, revenue: 144000 }),
        ],
      }),
      lot({ lotId: "g2", name: "General 2", status: "locked", breakdown: [single(), pack(4, 10)] }),
      gone({ sold: 12, revenue: 96000, admitted: 3, breakdown: [single(12, 96000)] }),
    ],
    noLot: { sold: 2, revenue: 10000 },
    roundingAdjustment: 0.01,
  });

// ---------- Lectura del HTML generado ----------
// Una porción por cada tarjeta de tanda (incluidos los grupos extra), en orden
const cardsOf = (html) => html.split(/(?=<li class="card ss-lot)/).slice(1);
const titleOf = (card) => card.match(/<h4 class="ss-name">([\s\S]*?)<\/h4>/)[1];
const figureOf = (card, kind) => {
  const m = card.match(new RegExp(`<p class="ss-fig ss-${kind}"><b>([^<]*)</b> <span>([^<]*)</span></p>`));
  assert.ok(m, `la tarjeta tiene la cifra ${kind}`);
  return [m[1], m[2]];
};
const rowsOf = (card) =>
  [...card.matchAll(/<li class="ss-row">([\s\S]*?)<\/li>/g)].map((m) => [
    m[1].match(/<span class="ss-row-name">([\s\S]*?)<\/span>\s*<span class="ss-row-qty">/)[1],
    m[1].match(/<span class="ss-row-qty">([^<]*)<\/span>/)[1],
    m[1].match(/<b class="ss-row-money">([^<]*)<\/b>/)[1],
  ]);
// Tarjetas de totales: [título, valor]
const totalsOf = (html) =>
  [...html.matchAll(/<div class="card stat"><div class="muted">([^<]*)<\/div><div class="statv">([^<]*)<\/div>/g)].map(
    (m) => [m[1], m[2]]
  );

// =====================================================================================
// renderSalesStats
// =====================================================================================
test("cada tanda aparece en el orden recibido, con título, estado, cifras y barra", () => {
  const html = load(null).render(SAMPLE());
  const cards = cardsOf(html);
  assert.deepEqual(cards.map(titleOf), ["VIP", "General 1", "General 2", "Lote borrado: «Preventa»", "Sin lote"]);

  const [vip, g1, g2] = cards;
  assert.match(vip, /<span class="tag soldout">Agotada<\/span>/);
  assert.match(g1, /<span class="tag onsale">En venta<\/span>/);
  assert.match(g2, /<span class="tag soon">Próximamente<\/span>/);

  assert.deepEqual(figureOf(g1, "sold"), ["55", "de 100 vendidas"]);
  assert.deepEqual(figureOf(g1, "money"), ["$530.000", "recaudado"]);
  assert.deepEqual(figureOf(g2, "sold"), ["0", "de 100 vendidas"]);
  assert.deepEqual(figureOf(g2, "money"), ["$0", "recaudado"]);

  assert.match(g1, /<progress class="ss-bar" max="100" value="55" aria-hidden="true">/);
  assert.match(g1, /<span>Disponibles: <b>40<\/b><\/span> <span>Ingresaron: <b>10 de 55<\/b><\/span>/);
  assert.match(g1, /<span>En pago: 3<\/span> <span>Devueltas: 2<\/span>/);
  assert.match(g1, /Vendida como «General»<\/p>/);
  assert.match(vip, /Disponibles: <b>0<\/b>/, "disponibles se ve aunque sea 0");
  assert.doesNotMatch(vip, /Vendida como|ss-fine/);
  assert.doesNotMatch(g2, /Ingresaron|ss-fine/, "sin vendidas ni ingresos no hay «Ingresaron»");
});

test("filas del desglose: sueltas primero, packs por tamaño y descuento, con plurales y ceros", () => {
  const html = load(null).render(
    stats({
      lots: [
        lot({
          sold: 17, revenue: 15000,
          breakdown: [
            pack(4, 10),
            pack(2, 10, { packs: 2, tickets: 4, revenue: 3600 }),
            single(1, 1000),
            pack(2, 7.5, { packs: 1, tickets: 2, revenue: 1850, offered: false }),
          ],
        }),
        lot({ lotId: "l2", name: "VIP", breakdown: [single()] }),
      ],
    })
  );
  const [general, vip] = cardsOf(html);
  assert.deepEqual(rowsOf(general), [
    ["Entradas sueltas", "1 entrada", "$1.000"],
    ['Pack ×2 (−7,5 %) <span class="tag ss-off">Ya no está a la venta</span>', "1 pack · 2 entradas", "$1.850"],
    ["Pack ×2 (−10 %)", "2 packs · 4 entradas", "$3.600"],
    ["Pack ×4 (−10 %)", "0 packs · 0 entradas", "$0"],
  ]);
  assert.deepEqual(rowsOf(vip), [["Entradas sueltas", "0 entradas", "$0"]]);
});

test("«Ya no está a la venta» solo en packs retirados de tandas actuales", () => {
  const html = load(null).render(
    stats({
      lots: [
        lot({ breakdown: [{ ...single(), offered: false }, pack(2, 10)] }),
        gone({ sold: 2, breakdown: [single(), pack(2, 10, { packs: 1, tickets: 2, offered: false })] }),
      ],
    })
  );
  assert.doesNotMatch(html, /Ya no está a la venta/);
});

test("lote borrado: título propio, sin estado, barra ni disponibles; singular y plural", () => {
  const html = load(null).render(
    stats({
      lots: [
        lot(),
        // El estado y el cupo no se muestran aunque llegaran
        gone({ status: "on_sale", quantity: 10, available: 3, sold: 1, revenue: 800, admitted: 1, soldAs: ["Anticipada"], breakdown: [single(1, 800)] }),
        gone({ lotId: "x2", name: "Otra", pending: 2 }),
      ],
    })
  );
  const [, one, pendingOnly] = cardsOf(html);
  assert.match(one, /^<li class="card ss-lot ss-extra">/);
  assert.equal(titleOf(one), "Lote borrado: «Preventa»");
  assert.deepEqual(figureOf(one, "sold"), ["1", "vendida"]);
  assert.deepEqual(figureOf(one, "money"), ["$800", "recaudado"]);
  assert.doesNotMatch(one, /class="tag |ss-bar|Disponibles/);
  assert.match(one, /Ingresaron: <b>1 de 1<\/b>/);
  assert.match(one, /Vendida como «Anticipada»/);
  assert.deepEqual(rowsOf(one), [["Entradas sueltas", "1 entrada", "$800"]]);
  assert.deepEqual(figureOf(pendingOnly, "sold"), ["0", "vendidas"]);
  assert.doesNotMatch(pendingOnly, /ss-meta/);
  assert.match(pendingOnly, /<span>En pago: 2<\/span>/);
});

test("«Sin lote»: al final y solo si tiene vendidas o recaudado; sin estado ni desglose", () => {
  const env = load(null);
  for (const noLot of [null, undefined, { sold: 0, revenue: 0 }]) {
    assert.doesNotMatch(env.render(stats({ noLot })), /Sin lote/);
  }
  const cards = cardsOf(env.render(stats({ noLot: { sold: 2, revenue: 10000 } })));
  assert.equal(cards.length, 2);
  const card = cards[1];
  assert.equal(titleOf(card), "Sin lote");
  assert.match(card, /Compras muy antiguas que no guardaron a qué tanda pertenecían\./);
  assert.deepEqual(figureOf(card, "sold"), ["2", "vendidas"]);
  assert.deepEqual(figureOf(card, "money"), ["$10.000", "recaudado"]);
  assert.doesNotMatch(card, /<details|<progress|Disponibles|Ingresaron/);
  // Una sola entrada, o solo importe
  assert.deepEqual(figureOf(cardsOf(env.render(stats({ noLot: { sold: 1, revenue: 5 } })))[1], "sold"), ["1", "vendida"]);
  assert.match(env.render(stats({ noLot: { sold: 0, revenue: 5 } })), /Sin lote/);
  // Sin tandas actuales pero con compras viejas: no es la pantalla «vacía»
  const only = env.render(stats({ totals: { sold: 2 }, lots: [], noLot: { sold: 2, revenue: 10 } }));
  assert.match(only, /Sin lote/);
  assert.doesNotMatch(only, /todavía no tiene tandas/);
});

test("ajuste de redondeo: solo si es distinto de 0, con el signo delante del peso", () => {
  const env = load(null);
  assert.doesNotMatch(env.render(stats({ roundingAdjustment: 0 })), /Ajuste de redondeo|ss-rounding/);
  assert.match(env.render(stats({ roundingAdjustment: 0.01 })), /Ajuste de redondeo: <b>\+\$0,01<\/b>/);
  const negative = env.render(stats({ roundingAdjustment: -0.01 }));
  assert.match(negative, /Ajuste de redondeo: <b>−\$0,01<\/b>/);
  assert.doesNotMatch(negative, /\$-/);
});

test("tarjetas de totales: orden, valores y «En pago» solo si es mayor que 0", () => {
  const env = load(null);
  const html = env.render(SAMPLE(), { showCourtesies: true });
  assert.deepEqual(totalsOf(html), [
    ["Entradas vendidas", "89"],
    ["Recaudado", "$1.036.000"],
    ["Cortesías", "6"],
    ["Ingresaron", "20 / 95"],
    ["Disponibles", "140"],
  ]);
  assert.match(html, /<div class="ss-stat-note">En pago: 3<\/div>/);
  assert.doesNotMatch(env.render(stats()), /ss-stat-note|En pago/);
});

test("cortesías según la opción y la cantidad: tarjeta y nota juntas o ninguna", () => {
  const env = load(null);
  const withCourtesies = SAMPLE();
  const without = { ...SAMPLE(), totals: { ...SAMPLE().totals, courtesies: 0 } };
  for (const [data, options, visible] of [
    [withCourtesies, undefined, false],
    [withCourtesies, {}, false],
    [withCourtesies, { showCourtesies: false }, false],
    [withCourtesies, { showCourtesies: true }, true],
    [without, { showCourtesies: true }, false],
  ]) {
    const html = env.render(data, options);
    const label = JSON.stringify([data.totals.courtesies, options]);
    assert.equal(totalsOf(html).some(([t]) => t === "Cortesías"), visible, label);
    assert.equal(/Las cortesías no pertenecen a ninguna tanda/.test(html), visible, label);
    if (!visible) assert.doesNotMatch(html, /cortes[ií]a/i, label);
  }
});

test("nota de cupo: solo si alguna tanda tiene entradas en pago o devueltas", () => {
  const env = load(null);
  const note = /siguen ocupando cupo/;
  assert.doesNotMatch(env.render(stats()), note);
  assert.match(env.render(stats({ lots: [lot({ pending: 1 })] })), note);
  const refunded = env.render(stats({ lots: [lot(), lot({ lotId: "l2", refunded: 1 })] }));
  assert.match(refunded, note);
  assert.match(refunded, /<p class="ss-fine"><span>Devueltas: 1<\/span><\/p>/);
  assert.doesNotMatch(refunded, /En pago/);
});

test("barra: se limita a la cantidad y no se dibuja con cantidad 0; «de 1 vendida»", () => {
  const env = load(null);
  const [over, empty] = cardsOf(
    env.render(stats({ lots: [lot({ quantity: 1, available: 0, sold: 3 }), lot({ lotId: "l2", name: "VIP", quantity: 0, available: 0 })] }))
  );
  assert.match(over, /<progress class="ss-bar" max="1" value="1"/);
  assert.deepEqual(figureOf(over, "sold"), ["3", "de 1 vendida"]);
  assert.doesNotMatch(empty, /<progress/);
});

test("estado desconocido: sin etiqueta", () => {
  const html = load(null).render(stats({ lots: [lot({ status: "otro" }), lot({ lotId: "l2", name: "B", status: null })] }));
  assert.doesNotMatch(html, /class="tag /);
});

test("con 3 tandas o menos el detalle va abierto; con más, cerrado y con «Buscar comprador»", () => {
  const env = load(null);
  const lots = (n) => Array.from({ length: n }, (_, i) => lot({ lotId: `l${i}`, name: `T${i}` }));
  const three = env.render(stats({ lots: lots(3) }));
  assert.equal(three.match(/<details class="ss-detail" open>/g).length, 3);
  assert.doesNotMatch(three, /Buscar comprador/);
  // Los lotes borrados también cuentan
  for (const four of [lots(4), [...lots(3), gone()]]) {
    const html = env.render(stats({ lots: four }));
    assert.equal(html.match(/<details class="ss-detail">/g).length, 4);
    assert.doesNotMatch(html, /<details[^>]* open/);
    assert.match(html, /<a class="ghost-link ss-jump" href="#bSearch">Buscar comprador<\/a>/);
  }
  // «Sin lote» no es una tanda
  assert.doesNotMatch(env.render(stats({ lots: lots(3), noLot: { sold: 1, revenue: 1 } })), /Buscar comprador/);
});

test("nombres repetidos: «(n.º K)» según el orden en la lista, aparte para actuales y borrados", () => {
  const html = load(null).render(
    stats({
      lots: [
        lot({ lotId: "a", name: "General", position: 7 }),
        lot({ lotId: "b", name: "VIP" }),
        lot({ lotId: "c", name: "  general " }),
        gone({ lotId: "d", name: "General" }),
        gone({ lotId: "e", name: "Preventa" }),
        gone({ lotId: "f", name: "PREVENTA" }),
      ],
    })
  );
  const titles = [
    "General (n.º 1)",
    "VIP",
    "  general  (n.º 3)",
    "Lote borrado: «General»", // el único borrado con ese nombre: no se numera
    "Lote borrado: «Preventa» (n.º 5)",
    "Lote borrado: «PREVENTA» (n.º 6)",
  ];
  const cards = cardsOf(html);
  assert.deepEqual(cards.map(titleOf), titles);
  cards.forEach((card, i) => assert.ok(card.includes(`<span class="ss-sr"> de ${titles[i]}</span>`), titles[i]));
});

test("escapa HTML en nombres, «vendida como» y texto para lectores de pantalla", () => {
  const evil = `<img src=x onerror="alert('1')">&`;
  const html = load(null).render(
    stats({
      lots: [
        lot({ name: evil, soldAs: ["<b>antes</b>", "<script>x()</script>"] }),
        gone({ name: "</h4><i>borrado</i>", soldAs: ['"><u>y</u>'] }),
      ],
    })
  );
  assert.doesNotMatch(html, /<img|<script|<b>antes|<i>borrado|<u>y/);
  const escaped = "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;";
  const [first, second] = cardsOf(html);
  assert.equal(titleOf(first), escaped);
  assert.ok(first.includes(`<span class="ss-sr"> de ${escaped}</span>`));
  assert.match(first, /Vendida como «&lt;b&gt;antes&lt;\/b&gt;», «&lt;script&gt;x\(\)&lt;\/script&gt;»/);
  assert.equal(titleOf(second), "Lote borrado: «&lt;/h4&gt;&lt;i&gt;borrado&lt;/i&gt;»");
  assert.match(second, /Vendida como «&quot;&gt;&lt;u&gt;y&lt;\/u&gt;»/);
});

test("las cifras se fuerzan a número: un valor con HTML no llega a la página", () => {
  const bad = "<img src=x>";
  const html = load(null).render(
    stats({
      totals: { sold: bad, revenue: bad, courtesies: bad, admitted: bad, admittable: bad, available: bad, pending: bad },
      lots: [
        lot({
          quantity: bad, available: bad, sold: bad, revenue: bad, pending: bad, refunded: bad, admitted: bad,
          breakdown: [single(bad, bad), pack(bad, bad, { packs: bad, tickets: bad, revenue: bad })],
        }),
      ],
      noLot: { sold: bad, revenue: 1 },
      roundingAdjustment: bad,
    }),
    { showCourtesies: true }
  );
  assert.doesNotMatch(html, /<img/);
});

test("sin tandas ni ventas: tarjetas y el mensaje, sin lista ni «Todavía no hay entradas vendidas»", () => {
  const html = load(null).render(stats({ lots: [] }));
  assert.equal(totalsOf(html).length, 4);
  assert.match(html, /<p class="muted">Este evento todavía no tiene tandas ni ventas\.<\/p>/);
  assert.doesNotMatch(html, /ss-list|Todavía no hay entradas vendidas|ss-note/);
});

test("tandas sin ventas: aviso y todas en 0; con ventas no hay aviso", () => {
  const env = load(null);
  const empty = env.render(stats({ lots: [lot(), lot({ lotId: "l2", name: "VIP", status: "locked" })] }));
  assert.match(empty, /Todavía no hay entradas vendidas\./);
  assert.equal(cardsOf(empty).length, 2);
  assert.match(empty, /value="0"/);
  assert.doesNotMatch(env.render(SAMPLE()), /Todavía no hay entradas vendidas/);
});

test("sin estadísticas o incompletas: mensaje de error, sin excepción", () => {
  const env = load(null);
  for (const data of [undefined, null, {}, { totals: {} }, { lots: [] }, { totals: {}, lots: null }]) {
    assert.equal(env.render(data), ERROR_MSG, JSON.stringify(data));
    assert.equal(env.render(data, { showCourtesies: true }), ERROR_MSG, JSON.stringify(data));
  }
});

test("estructura y accesibilidad: títulos, sin style ni on*, y cada clase ss-* tiene estilo", () => {
  const html = load(null).render(SAMPLE(), { showCourtesies: true });
  assert.match(html, /<section class="ss" aria-labelledby="ssTitle">/);
  assert.match(html, /<h3 id="ssTitle">Ventas por tanda<\/h3>/);
  assert.doesNotMatch(html, /\sstyle=|\son[a-z]+=/i);
  assert.doesNotMatch(html, /undefined|null|NaN|\[object/);
  const css = read("panel.css");
  const used = new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => /^ss(-|$)/.test(c)));
  assert.ok(used.size > 20);
  for (const name of used) assert.match(css, new RegExp(`\\.${name}(?![\\w-])`), `falta .${name} en panel.css`);
});

// =====================================================================================
// Pantallas «Compradores»
// =====================================================================================
const EVENT = { id: "e1", title: "Fiesta", location: "Club", date: "2030-01-01T20:00:00Z", ticketsAvailable: 999 };
const purchase = (o = {}) => ({
  id: "c1", buyerName: "Ana <b>Gómez</b>", buyerEmail: "ana@test.com", quantity: 2, totalPrice: "2000.00",
  status: "completed", courtesy: false, lotName: "General", createdAt: "2029-12-01T12:00:00Z", accessToken: "tk1",
  Tickets: [{ code: "ABC123", status: "valid" }, { code: "DEF456", status: "used", usedAt: "2030-01-01T21:00:00Z" }],
  ...o,
});
// Respuesta de /stats con una sola tanda
const totals = ({ sold = 2, refunded = 0, available = 140, courtesies = 0 } = {}) => ({
  success: true,
  rows: [
    { kind: "event", lotId: null, revenueCents: sold * 100000, courtesyTickets: courtesies },
    { kind: "line", lotId: "l1", lotName: "General", packSize: null, discountPercent: null, soldTickets: sold,
      soldCents: sold * 100000, pendingTickets: 0, refundedTickets: refunded, lastSaleAt: "2029-12-01T12:00:00Z" },
  ],
  lots: [{ id: "l1", name: "General", position: 0, quantity: 100, ticketsAvailable: available, locked: false }],
  packs: [],
});
const page = () => ({
  body: { success: true, purchases: [purchase()], page: 1, pageSize: 20, total: 1, totalPages: 1 },
});

// Panel con la API simulada. `answers` define las respuestas de /stats, /list y del evento
async function openBuyers(panel, answers = {}) {
  const calls = [];
  const env = load(panel, {
    fetch: async (url, opts = {}) => {
      const u = String(url).replace("http://localhost/api", "");
      const method = opts.method || "GET";
      calls.push(`${method} ${u}`);
      let out = { status: 404, body: { success: false, message: "sin ruta" } };
      if (method === "GET" && u === "/purchases/event/e1/stats") out = (answers.stats || (() => ({ body: totals() })))();
      else if (method === "POST" && u === "/purchases/event/e1/list") out = (answers.list || page)();
      else if (method === "GET" && u === "/events/e1") out = (answers.event || (() => ({ body: { success: true, event: EVENT } })))();
      else if (method === "POST" && u === "/purchases/event/e1/c1/void") out = { body: { success: true, message: "Compra anulada" } };
      const status = out.status || 200;
      return { ok: status < 400, status, json: async () => out.body };
    },
  });
  if (panel === "organizadorGt") env.run(`myEvents = [${JSON.stringify(EVENT)}]`);
  calls.length = 0;
  await env.run("viewBuyers('e1')");
  return { ...env, calls };
}
const options = (panel) => (panel === "adminGt" ? { showCourtesies: true } : undefined);
const denied = () => ({ status: 403, body: { success: false, message: "Sin permiso <b>x</b>" } });

for (const panel of PANELS) {
  test(`${panel}: muestra lo que devuelve renderSalesStats, antes de la lista de compradores`, async () => {
    const data = totals({ sold: 89, courtesies: 6 });
    const env = await openBuyers(panel, { stats: () => ({ body: data }) });
    const html = env.get("view").innerHTML;
    const shown = env.get("bStats").innerHTML;
    env.ctx.__totals = data;
    const block = env.render(env.run("salesStatsFromTotals(__totals)"), options(panel));
    assert.equal(shown, block, "el bloque es el del render compartido");
    assert.ok(html.indexOf("Fiesta") < html.indexOf('id="bStats"'));
    assert.ok(html.indexOf('id="bStats"') < html.indexOf('id="bSearch"'));
    assert.equal(totalsOf(shown).length, panel === "adminGt" ? 5 : 4, "una sola tanda de tarjetas");
    // Los números salen de los totalizadores, no de la lista (1 compra) ni del evento (999 disponibles)
    assert.deepEqual(totalsOf(shown)[0], ["Entradas vendidas", "89"]);
    assert.deepEqual(totalsOf(shown).at(-1), ["Disponibles", "140"]);
    assert.match(html, /<label for="bSearch">Buscar por nombre, email, lote, código o patente<\/label>/);
    assert.match(html, /<label for="bFilter">Estado<\/label>/);
    assert.match(env.get("bList").innerHTML, /ABC123/);
    assert.deepEqual(env.calls.filter((c) => c.includes("/purchases/")).sort(),
      ["GET /purchases/event/e1/payment-fees", "GET /purchases/event/e1/stats", "POST /purchases/event/e1/list"], "un pedido de cada cosa");
  });

  for (const [caso, rows] of [["rows: null", { rows: null }], ["una respuesta sin rows", { rows: undefined }]]) {
    test(`${panel}: con ${caso} avisa y la lista de compradores se sigue viendo y usando`, async () => {
      const env = await openBuyers(panel, { stats: () => ({ body: { ...totals(), ...rows } }) });
      const shown = env.get("bStats").innerHTML;
      assert.ok(shown.includes(ERROR_MSG));
      assert.match(shown, /Reintentar estadísticas/);
      assert.equal(totalsOf(shown).length, 0);
      assert.doesNotMatch(shown, /Ventas por tanda/);
      assert.equal(env.get("msg").innerHTML, "", "no es un error del pedido");

      const list = env.get("bList").innerHTML;
      assert.match(list, /Ana &lt;b&gt;Gómez&lt;\/b&gt;/);
      assert.match(list, /ana@test\.com/);
      assert.match(list, /ABC123/);
      assert.match(list, /voidPurchaseTickets\('e1', 'c1', this\)/);
      assert.equal(env.get("bStatus").textContent, "1 compra");
    });
  }

  test(`${panel}: si falla la lista se muestra su mensaje y las estadísticas se ven igual`, async () => {
    const env = await openBuyers(panel, { list: denied });
    assert.match(env.get("bList").innerHTML, /No se pudieron cargar las compras\. Sin permiso &lt;b&gt;x&lt;\/b&gt;/);
    assert.deepEqual(totalsOf(env.get("bStats").innerHTML)[0], ["Entradas vendidas", "2"]);
  });

  test(`${panel}: después de anular una compra vuelve a pedir y actualiza los números`, async () => {
    let n = 0;
    const answers = [totals({ sold: 2 }), totals({ sold: 0, refunded: 2 })];
    const env = await openBuyers(panel, { stats: () => ({ body: answers[n++] }) });
    assert.deepEqual(totalsOf(env.get("bStats").innerHTML)[0], ["Entradas vendidas", "2"]);
    env.ctx.__btn = { dataset: { name: "Ana" }, disabled: false };
    await env.run("voidPurchaseTickets('e1', 'c1', __btn)");
    const shown = env.get("bStats").innerHTML;
    assert.deepEqual(totalsOf(shown)[0], ["Entradas vendidas", "0"]);
    assert.match(shown, /Devueltas: 2/);
    assert.match(env.get("msg").innerHTML, /Compra anulada/);
    assert.equal(env.calls.filter((c) => c === "GET /purchases/event/e1/stats").length, 2);
    assert.equal(env.calls.filter((c) => c === "POST /purchases/event/e1/list").length, 2);
  });

  test(`${panel}: viewBuyers no calcula métricas por su cuenta`, () => {
    const source = load(panel).run("viewBuyers.toString()");
    assert.match(source, /renderSalesStats\(stats/);
    assert.doesNotMatch(source, /flatMap|reduce\(|\.filter\(|totalPrice|ticketsAvailable|Entradas vendidas|Recaudado|Ingresaron|Disponibles/);
  });
}

test("adminGt: si falla el pedido del evento no queda una pantalla a medias y se muestra el mensaje", async () => {
  const env = await openBuyers("adminGt", { event: denied });
  assert.equal(env.get("view").innerHTML, "");
  assert.match(env.get("msg").innerHTML, /Sin permiso &lt;b&gt;x&lt;\/b&gt;/);
});

// =====================================================================================
// Recorrido con el servidor real: mismos números en los dos paneles
// =====================================================================================
test("servidor real: admin y organizador ven los mismos números y los totales son la suma de las tandas", async (t) => {
  const jwt = require("jsonwebtoken");
  const app = require("../server");
  const { sequelize } = require("../config/database");
  const User = require("../models/User");

  await sequelize.sync({ force: true });
  const server = app.listen(0);
  t.after(async () => {
    server.close();
    await sequelize.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  const sessionOf = async (role) => {
    const user = await User.create({ name: role, email: `${role}@test.com`, password: "secret123", role });
    return { token: jwt.sign({ id: user.id, v: user.tokenVersion }, process.env.JWT_SECRET), user: { id: user.id, role, name: role } };
  };
  const sessions = { adminGt: await sessionOf("admin"), organizadorGt: await sessionOf("organizer") };

  const call = async (method, url, body, token = sessions.adminGt.token) => {
    const res = await fetch(`${origin}/api${url}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    assert.ok(res.ok, `${method} ${url}: ${res.status} ${JSON.stringify(data)}`);
    return data;
  };

  const { event } = await call("POST", "/events", {
    title: "Fiesta real", description: "x", location: "Club", status: "published",
    date: new Date(Date.now() + 86400000).toISOString(),
    organizerId: sessions.organizadorGt.user.id,
    lots: [
      { name: "General 1", price: 3333, quantity: 20 },
      { name: "General 2", price: 5000, quantity: 20, afterPrevious: true },
      { name: "VIP", price: 9000, quantity: 5 },
    ],
  });
  const [g1, , vip] = event.lots;
  const { pack: created } = await call("POST", `/events/${event.id}/packs`, { lotId: g1.id, quantity: 4, discountPercent: 7 });

  let n = 0;
  const buy = async (body, result = "approved") => {
    const { purchase: bought } = await call("POST", "/purchases/checkout", {
      eventId: event.id, buyerName: "Ana", buyerEmail: `c${++n}@test.com`, ...body,
    });
    if (result) await call("POST", "/purchases/webhook", { paymentGatewayId: bought.paymentGatewayId, status: result });
    return bought;
  };
  await buy({ items: [{ lotId: g1.id, quantity: 2 }], packs: [{ packId: created.id, count: 2 }] });
  await buy({ items: [{ lotId: g1.id, quantity: 1 }, { lotId: vip.id, quantity: 3 }] });
  await buy({ items: [{ lotId: vip.id, quantity: 1 }] }, null); // en pago
  const toVoid = await buy({ items: [{ lotId: g1.id, quantity: 2 }] });
  await call("POST", `/purchases/event/${event.id}/${toVoid.id}/void`, { reason: "Devolución de prueba" });
  await call("POST", `/courtesies/event/${event.id}`, { name: "Invitada", email: "invitada@test.com", quantity: 3 });

  const views = {};
  for (const panel of PANELS) {
    const env = load(panel, { fetch, origin });
    env.ctx.__session = sessions[panel];
    env.run("session = __session");
    if (panel === "organizadorGt") {
      await env.run("viewEvents()"); // carga myEvents como al usar el panel
    }
    await env.run(`viewBuyers('${event.id}')`);
    assert.equal(env.get("msg").innerHTML, "", panel);
    views[panel] = env.get("bStats").innerHTML;
    assert.match(env.get("bList").innerHTML, /c1@test\.com/);
  }

  const { adminGt: admin, organizadorGt: organizer } = views;

  assert.deepEqual(totalsOf(organizer), [
    ["Entradas vendidas", "14"],
    // 3 sueltas a 3.333 + 8 de pack a 3.099,69 + 3 VIP a 9.000
    ["Recaudado", "$61.796,52"],
    ["Ingresaron", "0 / 17"], // 14 vendidas + 3 cortesías
    ["Disponibles", "28"], // 7 (la anulada no devuelve cupo) + 20 + 1 (hay 1 en pago)
  ]);
  assert.match(organizer, /<div class="ss-stat-note">En pago: 1<\/div>/);
  assert.deepEqual(totalsOf(admin).filter(([title]) => title !== "Cortesías"), totalsOf(organizer));
  assert.deepEqual(totalsOf(admin).find(([title]) => title === "Cortesías"), ["Cortesías", "3"]);
  assert.doesNotMatch(organizer, /cortes[ií]a/i);

  const lotList = (html) => html.match(/<ul class="ss-list">[\s\S]*<\/ul>/)[0];
  assert.equal(lotList(admin), lotList(organizer), "el detalle por tanda es idéntico");

  const toNumber = (text) => Number(text.replace(/[$.]/g, "").replace(",", "."));
  const cards = cardsOf(lotList(organizer));
  assert.deepEqual(cards.map(titleOf), ["General 1", "General 2", "VIP"]);
  const sum = (values) => values.reduce((s, v) => s + v, 0);
  assert.equal(sum(cards.map((c) => toNumber(figureOf(c, "sold")[0]))), 14);
  assert.equal(sum(cards.map((c) => Math.round(toNumber(figureOf(c, "money")[0]) * 100))), 6179652);
  for (const card of cards) {
    const rows = rowsOf(card);
    assert.equal(
      sum(rows.map((r) => Math.round(toNumber(r[2]) * 100))),
      Math.round(toNumber(figureOf(card, "money")[0]) * 100),
      `desglose de ${titleOf(card)}`
    );
  }
  assert.doesNotMatch(admin, /Ajuste de redondeo/);
});
