// Pantalla «Compradores» paginada (PC.10; PLAN.md versión 2, docs/ux/compradores-paginado.md,
// docs/api.md): lo que piden y dibujan los paneles de admin y organizador, con DOM simulado
// (testHelpers/buyersDom.js). El último test usa el servidor real (SQLite en memoria, pago mock).
// NO prueba layout/CSS, tema oscuro ni el aspecto o el teclado de un navegador real.
// El harness va primero: fija las variables de entorno antes de que se cargue la aplicación
const h = require("../testHelpers/buyersHarness");
const { openPanel, flush, deferred, read, EVENT } = require("../testHelpers/buyersDom");
const { salesStatsFromTotals } = require("../testHelpers/frontendStats");

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const PANELS = ["adminGt", "organizadorGt"];
const STATS = "GET /purchases/event/e1/stats";
const LIST = "POST /purchases/event/e1/list";
const EXPORT = "POST /purchases/event/e1/export";
const FILTERS = { completed: "Pagadas", all: "Todas", pending: "Pendientes", failed: "Rechazadas", refunded: "Devueltas" };

// ---------- Datos de ejemplo ----------
const purchase = (n = 1, o = {}) => ({
  id: `c${n}`, buyerName: `Persona ${n}`, buyerEmail: `persona${n}@test.com`, quantity: 2, totalPrice: "2000.00",
  status: "completed", courtesy: false, lotName: "General", createdAt: "2029-12-01T12:00:00Z", accessToken: `tk${n}`,
  Tickets: [{ code: `COD${n}A`, status: "valid" }], items: [], ...o,
});
// Respuesta de /list: la página pedida de un total de compras
const pageOf = (total, page = 1, pageSize = 20, extra = {}) => {
  const from = (page - 1) * pageSize;
  const rows = Math.max(0, Math.min(pageSize, total - from));
  return {
    body: {
      success: true, purchases: Array.from({ length: rows }, (_, i) => purchase(from + i + 1)),
      page, pageSize, total, totalPages: Math.ceil(total / pageSize), ...extra,
    },
  };
};
const paged = (total) => (call) => pageOf(total, call.body.page);
const only = (...purchases) => ({
  body: { success: true, purchases, page: 1, pageSize: 20, total: purchases.length, totalPages: 1 },
});
const statsOf = (sold = 2, extra = {}) => ({
  body: {
    success: true,
    rows: [
      { kind: "event", lotId: null, revenueCents: sold * 100000, courtesyTickets: 7, admittableTickets: sold + 7 },
      { kind: "line", lotId: "l1", lotName: "General", packSize: null, discountPercent: null, soldTickets: sold,
        soldCents: sold * 100000, pendingTickets: 0, refundedTickets: 0 },
    ],
    lots: [{ id: "l1", name: "General", position: 0, quantity: 100, ticketsAvailable: 90, locked: false }],
    packs: [],
    ...extra,
  },
});
const failure = (message = "Falla del servidor", status = 500) => ({ status, body: { success: false, message } });

// Respuestas en orden; la última se repite
const sequence = (...answers) => {
  let i = 0;
  return (call) => {
    const answer = answers[Math.min(i++, answers.length - 1)];
    return typeof answer === "function" ? answer(call) : answer;
  };
};

// Panel abierto en «Compradores». Por defecto: 45 compras (3 páginas)
async function screen({ panel = "adminGt", stats = statsOf(), list = paged(45), routes = {} } = {}) {
  const env = openPanel(panel, { routes: { [STATS]: stats, [LIST]: list, ...routes } });
  await env.open();
  await flush();
  return env;
}
const lists = (env) => env.calls.filter((c) => c.key === LIST).map((c) => c.body);
const lastList = (env) => lists(env).at(-1);
const query = (page = 1, status = "completed", q = "") => ({ page, status, q });
const soldShown = (env) => env.html("bStats").match(/Entradas vendidas<\/div><div class="statv">(\d+)</)[1];
const assertPager = (env, page, total) => {
  assert.equal(env.el("bPager").hidden, false, "paginador visible");
  assert.equal(env.text("bPage"), `Página ${page} de ${total}`);
  assert.equal(env.el("bPrev").disabled, page === 1, "«Anterior»");
  assert.equal(env.el("bNext").disabled, page === total, "«Siguiente»");
};

// =====================================================================================
// Apertura
// =====================================================================================
for (const panel of PANELS) {
  test(`${panel}: al abrir pide estadísticas y la página 1 de «Pagadas» en paralelo, con la sesión`, async () => {
    const stats = deferred();
    const list = deferred();
    const env = openPanel(panel, { routes: { [STATS]: () => stats.promise, [LIST]: () => list.promise } });
    const opening = env.open();
    await flush();

    // Además sale el detalle de cobros de Mercado Pago, que carga y falla por su cuenta
    const FEES = "GET /purchases/event/e1/payment-fees";
    const expected = panel === "adminGt" ? ["GET /events/e1", STATS, LIST, FEES] : [STATS, LIST, FEES];
    assert.deepEqual(env.keys(), expected, "los pedidos salen sin esperarse");
    for (const call of env.calls) assert.equal(call.headers.Authorization, "Bearer tok-secreto", call.key);
    assert.deepEqual(lastList(env), query());
    assert.match(env.html("view"), /Fiesta de Primavera/);
    assert.match(env.text("bStats"), /Cargando estadísticas…/);
    assert.equal(env.text("bStatus"), "Cargando compras…");
    assert.equal(env.html("bList"), "");
    assert.equal(env.el("bPager").hidden, true, "sin paginador en la primera carga");
    assert.equal(env.text("bUpdated"), "");
    assert.equal(env.el("bFilter").value, "completed");

    list.resolve(pageOf(45));
    await flush();
    assert.match(env.html("bList"), /persona1@test\.com/, "la lista no espera a las estadísticas");
    assert.match(env.text("bStats"), /Cargando estadísticas…/);
    assert.equal(env.text("bUpdated"), "", "falta una de las dos");

    stats.resolve(statsOf(5));
    await opening;
    await flush();
    assert.equal(soldShown(env), "5");
    assert.equal(env.text("bUpdated"), "Actualizado a las 23:14");
  });

  test(`${panel}: las estadísticas salen de los totalizadores; el organizador no ve cortesías`, async () => {
    const data = statsOf(89);
    const env = await screen({ panel, stats: data, list: only(purchase(1, { courtesy: true })) });
    env.ctx.__totals = data.body;
    const options = panel === "adminGt" ? "{ showCourtesies: true }" : "undefined";
    assert.equal(env.html("bStats"), env.run(`renderSalesStats(salesStatsFromTotals(__totals), ${options})`));
    assert.equal(soldShown(env), "89", "no sale de la página (1 compra)");
    const visible = ["view", "bStats", "bStatus", "bList"].map((id) => env.html(id)).join("");
    if (panel === "adminGt") {
      assert.match(env.html("bStats"), /Cortesías<\/div><div class="statv">7</);
      assert.match(env.html("bList"), /<span class="tag">Cortesía<\/span>/);
    } else {
      assert.doesNotMatch(visible, /cortes[ií]a/i);
      assert.doesNotMatch(read("organizadorGt/index.html"), /cortes[ií]a|courtes/i);
    }
  });
}

test("estructura de referencia: formulario, etiquetas, atributos del buscador y sin on* en los controles nuevos", async () => {
  const env = await screen();
  const html = env.html("view");
  const search = env.el("bSearch").attrs;
  assert.equal(search.type, "search");
  assert.equal(search.maxlength, "100");
  assert.equal(search.autocomplete, "off");
  assert.equal(search.spellcheck, "false");
  assert.equal(search.enterkeyhint, "search");
  assert.equal(search["aria-describedby"], "bHint");
  assert.ok(!("name" in search), "el campo no lleva name");
  assert.ok(!("placeholder" in search));
  assert.equal(env.el("bForm").attrs.method, "post");
  assert.equal(env.el("bForm").attrs.role, "search");
  assert.match(html, /<label for="bSearch">Buscar por nombre, email, lote, código o patente<\/label>/);
  assert.match(html, /<label for="bFilter">Estado<\/label>/);
  assert.deepEqual([...env.html("bFilter").matchAll(/<option value="(\w+)">([^<]+)</g)].map((m) => [m[1], m[2]]),
    Object.entries(FILTERS));
  assert.equal(env.el("bStatus").attrs.role, "status");
  assert.equal(env.el("bStatus").attrs.tabindex, "-1");
  assert.equal(env.el("bExportStatus").attrs.role, "status");
  assert.equal(env.el("bExportError").attrs.role, "alert");
  assert.equal(env.el("bStatsWarn").attrs.role, "alert");
  assert.equal(env.el("bPager").attrs["aria-label"], "Páginas de compras");
  assert.match(html, /El CSV incluye todas las compras de la lista \(todas las páginas\) con los filtros y la búsqueda aplicados\./);
  const order = ["bRefresh", "bStats", "bSearch", "bForm", "bFilter", "bExport", "bList", "bPrev", "bNext"]
    .filter((id) => id !== "bForm").map((id) => html.indexOf(`id="${id}"`));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "orden de tabulación");
  const shell = html.slice(html.indexOf('class="bl-update"'), html.indexOf("</section>"));
  assert.doesNotMatch(shell, /\son[a-z]+=/i);
});

test("panel.css contiene todas las reglas del diseño PC.01", () => {
  const design = require("fs").readFileSync(require("path").join(__dirname, "..", "..", "docs", "ux", "compradores-paginado.md"), "utf8");
  const css = design.match(/```css\r?\n([\s\S]*?)```/)[1];
  const normalize = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim();
  const panel = normalize(read("panel.css"));
  assert.ok(panel.includes(normalize(css)), "el bloque .bl-* de panel.css es el del diseño");
  assert.match(read("styles.css"), /\.hidden\s*\{\s*display:none !important;\s*\}/);
});

// =====================================================================================
// Paginador
// =====================================================================================
test("paginador: primera, intermedia y última página; textos, botones y sin volver a pedir estadísticas", async () => {
  const env = await screen();
  assert.equal(env.text("bStatus"), "45 compras · mostrando 1–20");
  assertPager(env, 1, 3);
  assert.deepEqual(env.dom.scrolls, [], "al abrir no se mueve la pantalla");

  await env.click("bPrev"); // deshabilitado: no hace nada
  assert.equal(lists(env).length, 1);

  await env.click("bNext");
  assert.deepEqual(lastList(env), query(2));
  assert.equal(env.text("bStatus"), "45 compras · mostrando 21–40");
  assertPager(env, 2, 3);
  assert.deepEqual(env.dom.focusLog.at(-1), { id: "bStatus", preventScroll: true });
  assert.deepEqual(env.dom.scrolls, ["bTitle"]);

  await env.click("bNext");
  assert.equal(env.text("bStatus"), "45 compras · mostrando 41–45");
  assertPager(env, 3, 3);
  await env.click("bNext");
  assert.equal(lists(env).length, 3);

  await env.click("bPrev");
  assert.deepEqual(lastList(env), query(2));
  assertPager(env, 2, 3);
  assert.equal(env.count(STATS), 1, "paginar no pide estadísticas");
  assert.equal(env.count("GET /events/e1"), 1);
});

test("paginador: mientras carga, filas atenuadas e inertes y botones ocupados que ignoran el clic", async () => {
  const next = deferred();
  const env = await screen({ list: sequence(pageOf(45), () => next.promise) });
  await env.click("bNext");
  assert.equal(env.text("bStatus"), "Cargando página 2…");
  assert.equal(env.el("bList").attrs["aria-busy"], "true");
  assert.equal(env.el("bList").inert, true);
  assert.match(env.html("bList"), /persona1@test\.com/, "siguen las filas anteriores");
  for (const id of ["bPrev", "bNext"]) assert.equal(env.el(id).attrs["aria-disabled"], "true", id);
  assert.equal(env.focused(), "bNext", "no se pierde el foco");
  await env.click("bNext");
  await env.click("bNext");
  assert.equal(lists(env).length, 2, "un solo pedido");

  next.resolve(pageOf(45, 2));
  await flush();
  assert.equal(env.el("bList").attrs["aria-busy"], "false");
  assert.equal(env.el("bList").inert, false);
  for (const id of ["bPrev", "bNext"]) assert.ok(!("aria-disabled" in env.el(id).attrs), id);
  assert.match(env.html("bList"), /persona21@test\.com/);
});

for (const [total, status, pages] of [[1, "1 compra", 1], [20, "20 compras", 1], [21, "21 compras · mostrando 1–20", 2]]) {
  test(`paginador: con ${total} compra(s) hay ${pages} página(s)`, async () => {
    const env = await screen({ list: paged(total) });
    assert.equal(env.text("bStatus"), status);
    assert.equal(env.el("bPager").hidden, pages === 1);
    assert.equal((env.html("bList").match(/<tr role="row">\s*<td/g) || []).length, Math.min(total, 20));
    if (pages === 2) {
      await env.click("bNext");
      assert.equal(env.text("bStatus"), "21 compras · mostrando 21–21");
      assertPager(env, 2, 2);
    }
  });
}

// =====================================================================================
// Sin resultados y página vacía
// =====================================================================================
const NONE = {
  all: "Todavía no hay compras en este evento.", completed: "Todavía no hay compras pagadas.",
  pending: "No hay compras pendientes.", failed: "No hay compras rechazadas.", refunded: "No hay compras devueltas.",
};

test("vacío sin búsqueda: mensaje propio de cada filtro, sin botones ni paginador", async () => {
  const env = await screen({ list: paged(0) });
  assert.equal(env.text("bStatus"), NONE.completed);
  for (const status of ["all", "pending", "failed", "refunded", "completed"]) {
    await env.filter(status);
    assert.deepEqual(lastList(env), query(1, status));
    assert.equal(env.text("bStatus"), NONE[status], status);
    assert.equal(env.html("bList"), "");
    assert.equal(env.el("bPager").hidden, true);
  }
});

test("vacío con búsqueda: «Buscar en todas» conserva el texto y «Limpiar búsqueda» lo quita", async () => {
  const env = await screen({ list: (call) => (call.body.q ? pageOf(0) : pageOf(3)) });
  await env.type("zzz");
  await env.submit();
  assert.equal(env.text("bStatus"), "No hay compras que coincidan con «zzz» en «Pagadas».");
  assert.equal(env.el("bPager").hidden, true);

  await env.click("bSearchAll");
  assert.deepEqual(lastList(env), query(1, "all", "zzz"));
  assert.equal(env.el("bFilter").value, "all");
  assert.equal(env.focused(), "bFilter");
  assert.equal(env.text("bStatus"), "No hay compras que coincidan con «zzz».");
  assert.ok(!env.has("bSearchAll"), "en «Todas» no se ofrece buscar en todas");

  await env.click("bClear");
  assert.deepEqual(lastList(env), query(1, "all", ""));
  assert.equal(env.el("bSearch").value, "");
  assert.equal(env.focused(), "bSearch");
  assert.equal(env.text("bStatus"), "3 compras");
});

test("página vacía: pide sola la anterior (o la última que exista), sin mostrar el vacío", async () => {
  for (const [total, expected] of [[60, 3], [21, 2], [5, 1]]) {
    const env = await screen({ list: sequence(pageOf(100), pageOf(100, 2), pageOf(100, 3), pageOf(100, 4),
      (call) => pageOf(total, call.body.page)) });
    await env.click("bNext");
    await env.click("bNext");
    await env.click("bNext"); // página 4: sigue habiendo datos
    await env.click("bNext"); // página 5: ya no
    assert.deepEqual(lists(env).slice(-2).map((b) => b.page), [5, expected], `total ${total}`);
    assert.match(env.text("bStatus"), new RegExp(`^${total} compras`));
    assert.doesNotMatch(env.text("bStatus"), /ya no tiene/);
  }
});

test("página vacía dos veces: un solo reintento y «Ir a la primera página»", async () => {
  const empty = (page) => ({ body: { success: true, purchases: [], page, pageSize: 20, total: 45, totalPages: 3 } });
  const env = await screen({ list: sequence(pageOf(45), pageOf(45, 2), empty(3), empty(2), pageOf(45)) });
  await env.click("bNext");
  await env.click("bNext");
  assert.deepEqual(lists(env).map((b) => b.page), [1, 2, 3, 2], "un reintento y nada más");
  assert.equal(env.text("bStatus"), "Esta página ya no tiene compras.");
  assert.equal(env.el("bPager").hidden, true);
  assert.equal(env.el("bList").inert, false);

  await env.click("bFirst");
  assert.deepEqual(lastList(env), query(1));
  assert.equal(env.focused(), "bStatus");
  assert.equal(env.text("bStatus"), "45 compras · mostrando 1–20");
});

// =====================================================================================
// Búsqueda y filtro
// =====================================================================================
test("búsqueda: 1 o 2 caracteres no buscan solos; 3 buscan una vez, 300 ms después de la última tecla", async () => {
  const env = await screen();
  for (const text of ["a", "an", "  an  "]) {
    await env.type(text);
    assert.equal(env.text("bHint"), "Seguí escribiendo o tocá «Buscar».", JSON.stringify(text));
  }
  await env.advance(2000);
  assert.equal(lists(env).length, 1);

  await env.type("ana");
  assert.equal(env.text("bHint"), "");
  await env.advance(200);
  await env.type("anal");
  await env.advance(200);
  await env.type("  anali  ");
  await env.advance(299);
  assert.equal(lists(env).length, 1, "todavía no");
  await env.advance(1);
  assert.deepEqual(lists(env).slice(1), [query(1, "completed", "anali")]);
  await env.advance(2000);
  assert.equal(lists(env).length, 2);
  assert.equal(env.focused(), "bSearch", "el foco queda en el campo");
  assert.equal(env.el("bSearch").value, "  anali  ", "no se reescribe lo tipeado");
  assert.equal(env.count(STATS), 1);
});

test("búsqueda: solo espacios sin búsqueda aplicada no pide nada", async () => {
  const env = await screen();
  await env.type("     ");
  await env.advance(1000);
  assert.equal(env.text("bHint"), "");
  assert.equal(lists(env).length, 1);
});

test("búsqueda: Enter o «Buscar» piden ya, con cualquier largo, y anulan la espera", async () => {
  const env = await screen();
  await env.type("a");
  await env.submit();
  assert.deepEqual(lastList(env), query(1, "completed", "a"));
  assert.equal(env.text("bHint"), "");
  await env.type("abcd");
  await env.submit();
  await env.advance(1000);
  assert.deepEqual(lists(env).map((b) => b.q), ["", "a", "abcd"]);
});

test("búsqueda: no repite el mismo pedido si salió bien; si falló, sí", async () => {
  const env = await screen({ list: sequence(pageOf(3), pageOf(1), failure(), pageOf(1)) });
  await env.submit();
  assert.equal(lists(env).length, 1, "igual al de la apertura");
  await env.type("ana");
  await env.advance(300);
  await env.submit();
  await env.filter("completed");
  assert.equal(lists(env).length, 2);
  await env.type("anab");
  await env.submit(); // falla
  await env.submit();
  assert.deepEqual(lists(env).map((b) => b.q), ["", "ana", "anab", "anab"]);
  assert.equal(env.text("bStatus"), "1 compra · resultados para «anab»");
});

test("búsqueda: vaciar el campo vuelve a pedir sin texto; 1 o 2 letras dejan la búsqueda aplicada", async () => {
  const env = await screen();
  await env.type("ana");
  await env.advance(300);
  await env.type("an");
  await env.advance(1000);
  assert.equal(lists(env).length, 2);
  assert.equal(env.text("bStatus"), "45 compras · mostrando 1–20 · resultados para «ana»");

  // «Siguiente» usa la búsqueda aplicada, anula la espera y deja el campo como está
  await env.type("otra cosa");
  await env.click("bNext");
  await env.advance(1000);
  assert.deepEqual(lists(env).slice(2), [query(2, "completed", "ana")]);
  assert.equal(env.el("bSearch").value, "otra cosa");

  await env.type("");
  await env.advance(299);
  assert.equal(lists(env).length, 3);
  await env.advance(1);
  assert.deepEqual(lastList(env), query(1, "completed", ""));
  assert.doesNotMatch(env.text("bStatus"), /resultados para/);
});

test("filtro: pide ya la página 1 con lo escrito en el campo y anula la espera", async () => {
  const env = await screen();
  await env.click("bNext");
  await env.type("mar");
  await env.filter("pending");
  await env.advance(1000);
  assert.deepEqual(lists(env).slice(2), [query(1, "pending", "mar")]);
  assert.equal(env.count(STATS), 1);
  assert.deepEqual(env.dom.scrolls, ["bTitle"], "filtrar no mueve la pantalla (solo el cambio de página)");
  assert.equal(env.focused(), "bFilter");
});

test("textos de carga: «Buscando…» al buscar o filtrar", async () => {
  const slow = deferred();
  const env = await screen({ list: sequence(pageOf(3), () => slow.promise) });
  await env.filter("all");
  assert.equal(env.text("bStatus"), "Buscando…");
  assert.equal(env.el("bList").inert, true);
});

test("la búsqueda viaja solo en el cuerpo del POST: ni URL, ni almacenamiento, ni consola", async () => {
  const env = await screen();
  await env.type("secreto@correo.com");
  await env.submit();
  await env.click("bNext");
  await env.click("bRefresh");
  await env.click("bExport");
  assert.ok(lists(env).some((b) => b.q === "secreto@correo.com"));
  for (const call of env.calls) assert.doesNotMatch(call.url, /secreto|\?/, call.url);
  assert.doesNotMatch(env.stored.join() + env.logged.join(), /secreto/);
  assert.equal(env.ctx.location.hash, "");
});

test("la búsqueda y los datos se muestran escapados", async () => {
  const evil = `<img src=x onerror="a()">'`;
  const env = await screen({
    list: only(purchase(1, {
      buyerName: evil, buyerEmail: "<b>x</b>@test.com", lotName: "<i>lote</i>", accessToken: `"><s>`,
      Tickets: [{ code: "<u>c</u>", status: "valid" }],
    })),
  });
  await env.type("<img q>");
  await env.submit();
  const html = env.html("bList");
  assert.doesNotMatch(html + env.html("bStatus"), /<img|<b>x|<i>lote|<u>c|<s>/);
  assert.match(env.text("bStatus"), /resultados para «<img q>»/);
  assert.match(html, /aria-label="Anular entradas de &lt;img src=x onerror=&quot;a\(\)&quot;&gt;&#39;"/);
});

// =====================================================================================
// Respuestas fuera de orden y salida de la pantalla
// =====================================================================================
for (const [caso, old] of [["con datos", pageOf(1)], ["con error", failure("viejo")]]) {
  test(`una respuesta vieja de la lista (${caso}) no pisa a la nueva`, async () => {
    const first = deferred();
    const env = await screen({ list: sequence(pageOf(45), () => first.promise, pageOf(7)) });
    await env.type("ana");
    await env.submit();
    await env.type("beto");
    await env.submit();
    assert.equal(env.text("bStatus"), "7 compras · resultados para «beto»");
    const shown = env.html("bList");
    first.resolve(old);
    await flush();
    assert.equal(env.text("bStatus"), "7 compras · resultados para «beto»");
    assert.equal(env.html("bList"), shown);
    assert.equal(env.el("bList").inert, false);
  });
}

test("mientras la búsqueda nueva sigue en vuelo, la vieja que llega no quita la carga", async () => {
  const [first, second] = [deferred(), deferred()];
  const env = await screen({ list: sequence(pageOf(45), () => first.promise, () => second.promise) });
  await env.filter("all");
  await env.filter("pending");
  first.resolve(pageOf(3));
  await flush();
  assert.equal(env.text("bStatus"), "Buscando…");
  assert.equal(env.el("bList").inert, true);
  await env.click("bNext"); // ocupado
  assert.equal(lists(env).length, 3);
  second.resolve(pageOf(2));
  await flush();
  assert.equal(env.text("bStatus"), "2 compras");
});

test("una respuesta vieja de estadísticas no pisa a la nueva", async () => {
  const slow = deferred();
  const env = await screen({
    stats: sequence(statsOf(2), () => slow.promise, statsOf(9)),
    routes: { "POST /purchases/event/e1/c1/void": { body: { success: true, message: "Compra anulada" } } },
  });
  await env.click("bRefresh"); // queda en vuelo
  await env.voidRow("c1"); // vuelve a pedir las dos
  assert.equal(env.count(STATS), 3);
  assert.equal(soldShown(env), "9");
  slow.resolve(statsOf(4));
  await flush();
  assert.equal(soldShown(env), "9");
});

for (const panel of PANELS) {
  test(`${panel}: salir con pedidos en vuelo y una búsqueda en espera no toca la pantalla nueva`, async () => {
    const [stats, list] = [deferred(), deferred()];
    const env = openPanel(panel, { routes: { [STATS]: () => stats.promise, [LIST]: () => list.promise } });
    const opening = env.open();
    await flush();
    await env.type("pendiente");
    env.run("go('events')");
    await flush();
    const view = env.html("view");
    const before = env.calls.length;
    stats.resolve(statsOf());
    list.resolve(pageOf(3));
    await opening;
    await env.advance(2000);
    assert.equal(env.html("view"), view);
    assert.equal(env.html("msg"), "");
    assert.equal(env.calls.length, before, "la búsqueda en espera se anuló");
    assert.ok(!env.has("bList"));
  });
}

test("abrir otro evento descarta las respuestas del anterior", async () => {
  const [stats, list] = [deferred(), deferred()];
  const env = openPanel("adminGt", {
    routes: {
      [STATS]: () => stats.promise, [LIST]: () => list.promise,
      "GET /events/e2": { body: { success: true, event: { ...EVENT, id: "e2", title: "Otro evento" } } },
      "GET /purchases/event/e2/stats": statsOf(33),
      "POST /purchases/event/e2/list": only(purchase(50)),
    },
  });
  const first = env.open("e1");
  await flush();
  await env.open("e2");
  stats.resolve(statsOf(1));
  list.resolve(pageOf(45));
  await first;
  await flush();
  assert.match(env.html("view"), /Otro evento/);
  assert.equal(soldShown(env), "33");
  assert.match(env.html("bList"), /persona50@test\.com/);
  assert.doesNotMatch(env.html("bList"), /persona1@test\.com/);
});

test("salir mientras se carga el evento no dibuja Compradores encima", async () => {
  const slow = deferred();
  const env = openPanel("adminGt", { routes: { "GET /events/e1": () => slow.promise } });
  const opening = env.open();
  await flush();
  env.run("go('events')");
  await flush();
  const view = env.html("view");
  slow.resolve({ body: { success: true, event: EVENT } });
  await opening;
  assert.equal(env.html("view"), view);
  assert.equal(env.count(STATS) + env.count(LIST), 0);
});

// =====================================================================================
// Errores y reintentos
// =====================================================================================
for (const [caso, answer, message] of [
  ["del servidor", failure("Sin permiso <b>x</b>", 403), "Sin permiso &lt;b&gt;x&lt;/b&gt;"],
  ["de red", { network: true }, "No se pudo conectar con el servidor"],
  ["de respuesta inesperada", { body: { success: true } }, "El servidor devolvió una respuesta inesperada"],
]) {
  test(`error ${caso} en la lista: mensaje, «Reintentar» y el resto de la pantalla intacto`, async () => {
    const env = await screen({ list: sequence(pageOf(45), answer, pageOf(45, 2)) });
    await env.type("texto");
    env.run("clearTimeout(buyersScreen.timer)");
    await env.click("bNext");
    assert.ok(env.html("bList").includes(
      `<p class="msg err" role="alert">No se pudieron cargar las compras. ${message}</p>`), env.html("bList"));
    assert.equal(env.text("bStatus"), "");
    assert.equal(env.el("bPager").hidden, true);
    assert.doesNotMatch(env.html("bList"), /<table/);
    assert.equal(env.el("bList").inert, false);
    assert.equal(env.el("bList").attrs["aria-busy"], "false");
    assert.equal(env.el("bSearch").value, "texto");
    assert.equal(env.el("bFilter").value, "completed");
    assert.equal(soldShown(env), "2");

    await env.click("bRetry");
    assert.deepEqual(lastList(env), query(2), "pide la que falló");
    assert.equal(env.focused(), "bStatus");
    assert.match(env.html("bList"), /persona21@test\.com/);
    assertPager(env, 2, 3);
    assert.equal(env.count(STATS), 1);
  });
}

test("accesibilidad: si falla el cambio de página, el foco no se pierde con el paginador oculto", async () => {
  const env = await screen({ list: sequence(pageOf(45), failure()) });
  await env.click("bNext");
  assert.ok(["bStatus", "bRetry", "bTitle"].includes(env.focused()), `foco en ${env.focused() || "el inicio del documento"}`);
});

for (const panel of PANELS) {
  for (const [caso, answer] of [["rows: null", statsOf(0, { rows: null })], ["un error", failure()]]) {
    test(`${panel}: estadísticas con ${caso}: aviso, reintento solo de ellas y la lista funciona`, async () => {
      const env = await screen({ panel, stats: sequence(answer, statsOf(6)) });
      assert.match(env.html("bStats"), /<p class="msg err" role="alert">No se pudieron mostrar las estadísticas\. Recargá la página\.<\/p>/);
      assert.equal(env.el("bStatsWarn").hidden, true);
      assert.equal(env.html("msg"), "");
      assert.equal(env.text("bUpdated"), "");
      await env.click("bNext");
      assertPager(env, 2, 3);
      assert.equal(env.count(STATS), 1, "paginar no reintenta las estadísticas");

      await env.click("bStatsRetry");
      assert.equal(env.count(STATS), 2);
      assert.equal(lists(env).length, 2, "reintentar estadísticas no pide la lista");
      assert.equal(soldShown(env), "6");
      assert.ok(!env.has("bStatsRetry"));
      assert.equal(env.focused(), "bStats");
    });
  }
}

test("estadísticas que fallan al recargar: quedan las anteriores y se avisa con su hora; al cargar bien se oculta", async () => {
  const env = await screen({ stats: sequence(statsOf(2), failure(), statsOf(0, { rows: null }), statsOf(8)) });
  const shown = env.html("bStats");
  for (const minute of [20, 25]) {
    env.ctx.__now = new Date(2030, 0, 1, 23, minute).getTime();
    await env.click("bRefresh");
    assert.equal(env.html("bStats"), shown);
    assert.equal(env.el("bStatsWarn").hidden, false);
    assert.equal(env.text("bStatsWarn"), "No se pudieron actualizar las estadísticas. Se muestran las de las 23:14.");
    assert.equal(env.text("bUpdated"), "Actualizado a las 23:14");
  }
  env.ctx.__now = new Date(2030, 0, 1, 23, 30).getTime();
  await env.click("bRefresh");
  assert.equal(env.el("bStatsWarn").hidden, true);
  assert.equal(soldShown(env), "8");
  assert.equal(env.text("bUpdated"), "Actualizado a las 23:30");
});

test("401 en la lista: vuelve al ingreso con el aviso y no dibuja nada más", async () => {
  for (const panel of PANELS) {
    const env = await screen({ panel, list: sequence(pageOf(45), failure("Token vencido", 401)) });
    await env.click("bNext");
    assert.match(env.html("view"), /id="loginForm"/, panel);
    assert.match(env.text("msg"), /La sesión venció/);
    assert.ok(!env.has("bList"));
    assert.equal(env.run("buyersScreen"), null);
  }
});

test("si falla el pedido del evento, vista vacía y mensaje; no se piden compras", async () => {
  const env = await screen({ routes: { "GET /events/e1": failure("Sin permiso <b>x</b>", 403) } });
  assert.equal(env.html("view"), "");
  assert.match(env.html("msg"), /Sin permiso &lt;b&gt;x&lt;\/b&gt;/);
  assert.deepEqual(env.keys(), ["GET /events/e1"]);
});

// =====================================================================================
// «Actualizar» y anular
// =====================================================================================
test("«Actualizar» pide las dos cosas con la página, filtro y búsqueda actuales e ignora el doble clic", async () => {
  const [stats, list] = [deferred(), deferred()];
  const env = await screen({
    stats: sequence(statsOf(2), () => stats.promise),
    list: sequence(pageOf(45), pageOf(45), pageOf(45, 2), () => list.promise),
  });
  await env.type("persona");
  await env.submit();
  await env.click("bNext");
  env.ctx.__now = new Date(2030, 0, 2, 0, 5).getTime();
  await env.click("bRefresh");
  await env.click("bRefresh");
  assert.equal(env.count(STATS), 2);
  assert.equal(lists(env).length, 4);
  assert.deepEqual(lastList(env), query(2, "completed", "persona"));
  assert.equal(env.text("bRefresh"), "Actualizando…");
  assert.equal(env.el("bRefresh").attrs["aria-disabled"], "true");
  assert.equal(env.text("bStatus"), "Actualizando compras…");
  assert.equal(env.el("bList").inert, true);
  assert.equal(soldShown(env), "2", "las estadísticas anteriores siguen a la vista");

  stats.resolve(statsOf(3));
  list.resolve(pageOf(45, 2));
  await flush();
  assert.equal(env.text("bRefresh"), "Actualizar");
  assert.ok(!("aria-disabled" in env.el("bRefresh").attrs));
  assert.equal(env.text("bUpdated"), "Actualizado a las 00:05");
  assert.equal(soldShown(env), "3");
  assert.equal(env.count("GET /events/e1"), 1);
});

const VOID = "POST /purchases/event/e1/c41/void";
const voidOk = { body: { success: true, message: "Compra anulada" } };

for (const panel of PANELS) {
  test(`${panel}: anular la única fila de la última página recarga todo y lleva a la anterior`, async () => {
    let voided = false;
    const env = await screen({
      panel,
      stats: () => statsOf(voided ? 80 : 82),
      list: (call) => pageOf(voided ? 40 : 41, call.body.page),
      routes: { [VOID]: () => { voided = true; return voidOk; } },
    });
    await env.type("persona");
    await env.submit();
    await env.click("bNext");
    await env.click("bNext");
    assert.equal(env.text("bStatus"), "41 compras · mostrando 41–41 · resultados para «persona»");
    const events = env.count("GET /events/e1");

    await env.voidRow("c41");
    const call = env.calls.find((c) => c.key === VOID);
    assert.deepEqual(call.body, { reason: "Devolución de prueba" });
    assert.equal(env.count(STATS), 2);
    assert.deepEqual(lists(env).slice(-2), [query(3, "completed", "persona"), query(2, "completed", "persona")]);
    assert.equal(env.text("bStatus"), "40 compras · mostrando 21–40 · resultados para «persona»");
    assertPager(env, 2, 2);
    assert.equal(soldShown(env), "80");
    assert.match(env.html("msg"), /Compra anulada/);
    assert.deepEqual(env.dom.focusLog.at(-1), { id: "bStatus", preventScroll: true });
    assert.equal(env.count("GET /events/e1"), events, "no vuelve a abrir la pantalla");
  });
}

test("anular la última compra deja el mensaje de vacío del filtro", async () => {
  const env = await screen({ list: sequence(only(purchase(41)), pageOf(0)), routes: { [VOID]: voidOk } });
  await env.voidRow("c41");
  assert.equal(env.text("bStatus"), "Todavía no hay compras pagadas.");
});

test("anular bien y que falle la recarga: queda el éxito y cada parte muestra su error", async () => {
  const env = await screen({
    stats: sequence(statsOf(2), failure()), list: sequence(pageOf(45), failure("lista caída")),
    routes: { [VOID]: voidOk },
  });
  await env.voidRow("c41");
  assert.match(env.html("msg"), /class="msg ok">Compra anulada/);
  assert.match(env.html("bList"), /No se pudieron cargar las compras\. lista caída/);
  assert.match(env.text("bStatsWarn"), /No se pudieron actualizar las estadísticas/);
});

test("anular que falla: mensaje, botón habilitado y sin recargar", async () => {
  const env = await screen({ routes: { [VOID]: failure("Ya estaba anulada", 400) } });
  const button = await env.voidRow("c41");
  assert.match(env.html("msg"), /class="msg err">Ya estaba anulada/);
  assert.equal(button.disabled, false);
  assert.equal(env.count(STATS), 1);
  assert.equal(lists(env).length, 1);
});

test("anular cancelado o con motivo fuera de 3 a 200 caracteres: no se pide nada", async () => {
  const env = await screen();
  for (const answer of [null, "  ab ", "x".repeat(201)]) {
    env.ctx.__answer = answer;
    await env.voidRow("c41");
  }
  assert.equal(env.calls.filter((c) => c.url.endsWith("/void")).length, 0);
  assert.equal(lists(env).length, 1);
});

test("salir mientras se anula: no se recarga ni se escribe en la pantalla nueva", async () => {
  const slow = deferred();
  const env = await screen({ routes: { [VOID]: () => slow.promise } });
  const voiding = env.voidRow("c41");
  await flush();
  env.run("go('events')");
  await flush();
  const before = env.calls.length;
  slow.resolve(voidOk);
  await voiding;
  await flush();
  assert.equal(env.calls.length, before);
  assert.equal(env.html("msg"), "");
});

test("reenviar mail y copiar link no vuelven a pedir ni la lista ni las estadísticas", async () => {
  const env = await screen({
    routes: { "POST /purchases/event/e1/c1/resend": { body: { success: true, message: "Enviado" } } },
  });
  env.ctx.__button = { dataset: { email: "persona1@test.com" }, disabled: false, textContent: "Copiar link" };
  await env.run("resendTicketsEmail('e1', 'c1', __button)");
  await env.run("copyPurchaseLink('tk1', __button)");
  assert.match(env.html("msg"), /Enviado/);
  assert.equal(env.count(STATS), 1);
  assert.equal(lists(env).length, 1);
});

// =====================================================================================
// Exportar CSV
// =====================================================================================
for (const panel of PANELS) {
  test(`${panel}: exportar usa /export con Authorization y los filtros aplicados (no en la URL), y baja el Blob`, async () => {
    const slow = deferred();
    const env = await screen({ panel, routes: { [EXPORT]: () => slow.promise } });
    await env.filter("pending");
    await env.type("zzz");
    await env.submit();
    await env.click("bNext");
    const before = env.calls.length;

    await env.click("bExport");
    await env.click("bExport");
    assert.equal(env.calls.length, before + 1, "doble clic: un solo pedido");
    const call = env.calls.at(-1);
    assert.equal(call.method, "POST");
    assert.equal(call.url, "/purchases/event/e1/export");
    assert.deepEqual(call.body, { status: "pending", q: "zzz" }, "filtros aplicados, sin la página");
    assert.deepEqual({ ...call.headers }, { Authorization: "Bearer tok-secreto", "Content-Type": "application/json" });
    assert.equal(env.text("bExport"), "Preparando CSV…");
    assert.equal(env.text("bExportStatus"), "Preparando CSV…");
    assert.equal(env.el("bExport").attrs["aria-disabled"], "true");

    slow.resolve({ blob: "CONTENIDO" });
    await flush();
    assert.deepEqual(env.blobs, ["CONTENIDO"]);
    assert.deepEqual(env.downloads, [{ href: "blob:1", download: "compradores-Fiesta_de_Primavera-pendientes-busqueda.csv" }]);
    assert.doesNotMatch(env.downloads[0].href, /tok-secreto/);
    assert.equal(env.text("bExport"), "Exportar CSV");
    assert.equal(env.text("bExportStatus"), "CSV descargado.");
    assert.ok(!("aria-disabled" in env.el("bExport").attrs));
    assert.deepEqual(env.revoked, [], "la URL no se libera en el acto");
    await env.advance(5000);
    assert.deepEqual(env.revoked, ["blob:1"]);
    assert.equal(env.count(STATS), 1, "exportar no recarga nada");
    assert.equal(env.calls.length, before + 1);
  });
}

for (const [caso, answer, message] of [
  ["con mensaje del servidor", failure("Demasiados pedidos <b>", 429), "No se pudo exportar el CSV. Probá de nuevo. Demasiados pedidos <b>"],
  ["500 sin JSON", { status: 500 }, "No se pudo exportar el CSV. Probá de nuevo. Error 500"],
  ["de red", { network: true }, "No se pudo exportar el CSV. Probá de nuevo."],
  ["por descarga cortada", { badBlob: true }, "No se pudo exportar el CSV. Probá de nuevo."],
]) {
  test(`exportar: error ${caso}; no se guarda nada y se puede reintentar`, async () => {
    const env = await screen({ routes: { [EXPORT]: sequence(answer, { blob: "OK" }) } });
    await env.click("bExport");
    assert.equal(env.text("bExportError"), message);
    assert.equal(env.el("bExportError").hidden, false);
    assert.doesNotMatch(env.html("bExportError"), /<b>/);
    assert.equal(env.text("bExportStatus"), "");
    assert.equal(env.text("bExport"), "Exportar CSV");
    assert.deepEqual(env.downloads, []);
    assert.match(env.html("bList"), /persona1@test\.com/, "la pantalla sigue usable");

    await env.click("bExport");
    assert.equal(env.el("bExportError").hidden, true, "se oculta el error anterior");
    assert.equal(env.downloads.length, 1);
  });
}

test("exportar con la sesión vencida (401): vuelve al ingreso sin descargar", async () => {
  const env = await screen({ routes: { [EXPORT]: failure("Token vencido", 401) } });
  await env.click("bExport");
  assert.match(env.html("view"), /id="loginForm"/);
  assert.match(env.text("msg"), /La sesión venció/);
  assert.deepEqual(env.downloads, []);
});

for (const [caso, answer, downloads] of [["bien", { blob: "OK" }, 1], ["con error", { network: true }, 0]]) {
  test(`salir mientras se exporta (termina ${caso}) no toca la pantalla`, async () => {
    const slow = deferred();
    const env = await screen({ routes: { [EXPORT]: () => slow.promise } });
    await env.click("bExport");
    env.run("go('events')");
    await flush();
    const view = env.html("view");
    slow.resolve(answer);
    await flush();
    assert.equal(env.downloads.length, downloads, "la descarga puede terminar");
    assert.equal(env.html("view"), view);
    assert.equal(env.html("msg"), "");
  });
}

// =====================================================================================
// Filas y código de los paneles
// =====================================================================================
for (const panel of PANELS) {
  test(`${panel}: filas con roles, data-label, nombres accesibles y acciones solo en compras pagadas`, async () => {
    const env = await screen({
      panel,
      list: only(
        purchase(1, { Tickets: [
          { code: "AAA", status: "valid" }, { code: "BBB", status: "used", usedAt: "2030-01-01T21:00:00Z" },
        ] }),
        purchase(2, { status: "refunded", Tickets: [{ code: "CCC", status: "void" }] }),
        purchase(3, { status: "pending", Tickets: [], lotName: null }),
        purchase(4, { status: "failed", Tickets: [] }),
      ),
    });
    const html = env.html("bList");
    assert.match(html, /<table class="bl-table" role="table">/);
    assert.deepEqual([...html.matchAll(/<th role="columnheader">(.*?)<\/th>/g)].map((m) => m[1]),
      ["Comprador", "Entradas", "Total", "Estado", "Fecha", '<span class="ss-sr">Acciones</span>']);
    const rows = [...html.matchAll(/<tr role="row">\s*(<td[\s\S]*?)<\/tr>/g)].map((m) => m[1]);
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal((row.match(/<td role="cell"/g) || []).length, 6);
      assert.match(row, /data-label="Total">\$2\.000</);
      assert.match(row, /data-label="Fecha">/);
    }
    for (const label of ["Ver entradas de", "Copiar link de", "Enviar mail a", "Anular entradas de"]) {
      assert.ok(rows[0].includes(`aria-label="${label} Persona 1"`), label);
    }
    assert.match(rows[0], /BBB ✓<span class="ss-sr"> ingresó<\/span>/);
    assert.match(rows[1], /class="tag void"[^>]*>CCC<span class="ss-sr"> anulada<\/span>/);
    assert.deepEqual(rows.map((r) => r.match(/<span class="tag \w+">([^<]+)<\/span><\/td>/)[1]),
      ["Pagada", "Reembolsada", "Pendiente", "Rechazada"]);
    for (const row of rows.slice(1)) {
      assert.match(row, /<td role="cell" class="actions"><\/td>/, "celda vacía: sin acciones");
    }
    assert.doesNotMatch(html, /undefined|null|NaN|\[object/);
  });
}

test("ningún panel filtra, busca ni arma el CSV en el navegador", () => {
  for (const panel of PANELS) {
    const html = read(`${panel}/index.html`);
    assert.doesNotMatch(html, /renderBuyers|exportBuyersCsv|buyers\.purchases|text\/csv|compradores-\$\{/, panel);
  }
  const common = read("common.js");
  const section = common.slice(
    common.indexOf("// ---------- Panel (admin y organizador): pantalla Compradores"),
    common.indexOf("// Sesión guardada")
  );
  assert.ok(section.length > 1000);
  assert.doesNotMatch(section, /text\/csv|new Blob|\.filter\(|localStorage|console\./);
});

// =====================================================================================
// salesStatsFromTotals
// =====================================================================================
describe("salesStatsFromTotals", () => {
  const line = (o = {}) => ({
    kind: "line", lotId: "l1", lotName: "General", packSize: null, discountPercent: null,
    soldTickets: 0, soldCents: 0, pendingTickets: 0, refundedTickets: 0, lastSaleAt: "2029-01-01T00:00:00Z", ...o,
  });
  const packLine = (packSize, discountPercent, o = {}) => line({ packSize, discountPercent, ...o });
  const lot = (o = {}) => ({ id: "l1", name: "General", position: 0, quantity: 100, ticketsAvailable: 90, locked: false, ...o });
  const build = (rows, lots = [lot()], packs = []) => salesStatsFromTotals({ rows, lots, packs });

  test("rows null o ausente: null; rows vacío: todo en 0 con las tandas actuales", () => {
    assert.equal(salesStatsFromTotals({ rows: null, lots: [lot()], packs: [] }), null);
    assert.equal(salesStatsFromTotals({ lots: [lot()] }), null);
    const stats = build([], [lot(), lot({ id: "l2", name: "VIP", ticketsAvailable: 5 })]);
    assert.deepEqual(stats.totals, { sold: 0, revenue: 0, courtesies: 0, admitted: 0, admittable: 0, available: 95, pending: 0 });
    assert.deepEqual(stats.lots.map((l) => [l.name, l.sold, l.breakdown]),
      [["General", 0, [{ kind: "single", tickets: 0, revenue: 0 }]], ["VIP", 0, [{ kind: "single", tickets: 0, revenue: 0 }]]]);
    assert.equal(stats.noLot, null);
    assert.equal(stats.roundingAdjustment, 0);
  });

  test("filas con todo en 0: ni lote borrado, ni «vendida como», ni fila de pack", () => {
    const stats = build([
      line({ lotName: "Nombre viejo" }),
      packLine(4, 10),
      line({ lotId: "borrado", lotName: "Fantasma" }),
    ]);
    assert.equal(stats.lots.length, 1);
    assert.deepEqual(stats.lots[0].soldAs, []);
    assert.equal(stats.lots[0].breakdown.length, 1);
  });

  test("nombres distintos del mismo lote y tipo se suman; «vendida como» solo con ventas", () => {
    const [row] = build([
      line({ soldTickets: 2, soldCents: 200000 }),
      line({ lotName: "Preventa", soldTickets: 3, soldCents: 240000, refundedTickets: 1 }),
      line({ lotName: "Anticipada", soldTickets: 1, soldCents: 70000 }),
      line({ lotName: "Solo en pago", pendingTickets: 4 }),
      line({ lotName: null, soldTickets: 1, soldCents: 5 }),
    ]).lots;
    assert.deepEqual(row.soldAs, ["Anticipada", "Preventa"]);
    assert.deepEqual([row.sold, row.revenue, row.pending, row.refunded], [7, 5100.05, 4, 1]);
    assert.deepEqual(row.breakdown, [{ kind: "single", tickets: 7, revenue: 5100.05 }]);
  });

  test("packs: entradas / tamaño, % viejo sin oferta, pack actual sin ventas y orden", () => {
    const [row] = build(
      [
        packLine(4, 10, { soldTickets: 8, soldCents: 720000 }),
        packLine(4, 10, { lotName: "Antes", soldTickets: 4, soldCents: 360000 }),
        packLine(4, 7.5, { soldTickets: 4, soldCents: 370000 }),
        packLine(6, 20, { pendingTickets: 6 }),
      ],
      [lot()],
      [{ lotId: "l1", quantity: 4, discountPercent: 10 }, { lotId: "l1", quantity: 2, discountPercent: 5 },
        { lotId: "otro", quantity: 9, discountPercent: 1 }]
    ).lots;
    assert.deepEqual(row.breakdown.slice(1), [
      { kind: "pack", packSize: 2, discountPercent: 5, packs: 0, tickets: 0, revenue: 0, offered: true },
      { kind: "pack", packSize: 4, discountPercent: 7.5, packs: 1, tickets: 4, revenue: 3700, offered: false },
      { kind: "pack", packSize: 4, discountPercent: 10, packs: 3, tickets: 12, revenue: 10800, offered: true },
    ]);
    assert.equal(row.pending, 6, "lo que está en pago suma a la tanda aunque no tenga fila de pack");
  });

  test("lotes borrados: al final, por nombre, con el nombre de la venta más reciente", () => {
    const stats = build([
      line({ lotId: "z", lotName: "Zeta", soldTickets: 1, soldCents: 100 }),
      line({ lotId: "a", lotName: "Nuevo nombre", soldTickets: 1, soldCents: 100, lastSaleAt: "2029-05-01T00:00:00Z" }),
      line({ lotId: "a", lotName: "Nombre anterior", soldTickets: 2, soldCents: 200, lastSaleAt: "2029-02-01T00:00:00Z" }),
      line({ lotId: "s", lotName: null, refundedTickets: 1 }),
      { kind: "admit", lotId: "a", admittedTickets: 2 },
    ]);
    assert.deepEqual(stats.lots.map((l) => [l.name, l.deleted]),
      [["General", false], ["Nuevo nombre", true], ["Sin nombre", true], ["Zeta", true]]);
    const gone = stats.lots[1];
    assert.deepEqual([gone.status, gone.quantity, gone.available, gone.position, gone.admitted, gone.sold],
      [null, null, null, null, 2, 3]);
    assert.deepEqual(gone.soldAs, ["Nombre anterior"]);
    assert.equal(stats.totals.sold, 4);
  });

  test("estado desde cupo y bloqueo: agotada gana sobre próximamente", () => {
    const stats = build([], [
      lot(), lot({ id: "l2", ticketsAvailable: 0, locked: true }), lot({ id: "l3", locked: true }),
    ]);
    assert.deepEqual(stats.lots.map((l) => l.status), ["on_sale", "sold_out", "locked"]);
  });

  test("cabecera: totales, «Sin lote», en pago sin lote y redondeo; centavos a pesos; textos numéricos", () => {
    const stats = build([
      { kind: "event", revenueCents: "1234567", courtesyTickets: "3", admittedTickets: "4", admittableTickets: "12",
        noLotTickets: "2", noLotCents: "1000", pendingNoLotTickets: "1", roundingCents: "-1" },
      line({ soldTickets: "5", soldCents: "1233568", pendingTickets: "2" }),
      { kind: "admit", lotId: "l1", admittedTickets: "1" },
    ]);
    assert.deepEqual(stats.totals,
      { sold: 7, revenue: 12345.67, courtesies: 3, admitted: 4, admittable: 12, available: 90, pending: 3 });
    assert.deepEqual(stats.noLot, { sold: 2, revenue: 10 });
    assert.equal(stats.roundingAdjustment, -0.01);
    assert.deepEqual([stats.lots[0].sold, stats.lots[0].revenue, stats.lots[0].admitted], [5, 12335.68, 1],
      "el ingreso de la tanda no incluye los de la cabecera (cortesías)");
  });
});

// =====================================================================================
// Recorrido con el servidor real
// =====================================================================================
describe("servidor real: paginar, buscar, anular y exportar desde los paneles", () => {
  let event;
  const bought = [];

  before(async () => {
    await h.start();
    event = await h.newEvent([["General"], ["VIP", { price: 3000 }]], {
      title: "Fiesta Real", organizerId: h.users.orgA.id,
    });
    for (let i = 1; i <= 21; i++) {
      bought.push(await h.pay(event, {
        buyerName: `Comprador ${String(i).padStart(2, "0")}`, buyerEmail: `fiel${i}@test.com`,
        items: [h.item(event.lots[i % 2], 1)],
      }));
    }
    await h.checkout(event, { buyerName: "Pendiente Uno", items: [h.item(event.lots[0], 2)] });
  });
  after(async () => { await h.stop(); });

  const open = async (panel) => {
    const who = panel === "adminGt" ? "admin" : "orgA";
    const env = openPanel(panel, { fetch, origin: h.baseUrl(), event: { ...EVENT, id: event.id, title: event.title } });
    env.ctx.__session = { token: h.tokens[who], user: { name: who } };
    env.run("session = __session");
    await env.open(event.id);
    await settle(env);
    return env;
  };
  // Espera a que terminen los pedidos reales
  const settle = async (env, done = () => env.has("bList") && env.el("bList").attrs["aria-busy"] === "false" &&
    !/…$/.test(env.text("bStatus")) && !/Cargando/.test(env.text("bStats")) && env.text("bRefresh") === "Actualizar") => {
    for (let i = 0; i < 500; i++) {
      if (done()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`no terminó de cargar: ${env.text("bStatus")}`);
  };
  const codes = (env) => (env.html("bList").match(/<tr role="row">\s*<td/g) || []).length;

  for (const panel of PANELS) {
    test(`${panel}: páginas, búsqueda por email y por código, y filtro contra la API`, async () => {
      const env = await open(panel);
      assert.equal(env.html("msg"), "");
      assert.equal(soldShown(env), "21");
      assert.equal(env.text("bStatus"), "21 compras · mostrando 1–20");
      assert.equal(codes(env), 20);
      assert.match(env.html("bList"), /Comprador 21/, "las más nuevas primero");
      assert.doesNotMatch(env.html("bList"), /Comprador 01/);

      await env.click("bNext");
      await settle(env);
      assert.equal(env.text("bStatus"), "21 compras · mostrando 21–21");
      assert.match(env.html("bList"), /Comprador 01/);

      const [code] = await h.codesOf(bought[6]);
      for (const text of ["fiel7@test.com", code.toLowerCase()]) {
        await env.type(text);
        await env.submit();
        await settle(env);
        assert.equal(env.text("bStatus"), `1 compra · resultados para «${text}»`);
        assert.match(env.html("bList"), /Comprador 07/);
      }
      await env.type("");
      await env.submit();
      await env.filter("pending");
      await settle(env);
      assert.equal(env.text("bStatus"), "1 compra");
      assert.match(env.html("bList"), /Pendiente Uno/);
      const visible = env.html("bStats") + env.html("bList");
      if (panel === "organizadorGt") assert.doesNotMatch(visible, /cortes[ií]a/i);
    });
  }

  test("exportar baja el mismo CSV que entrega la API para los filtros aplicados", async () => {
    const env = await open("organizadorGt");
    await env.type("Comprador 07");
    await env.submit();
    await settle(env);
    await env.click("bExport");
    await settle(env, () => env.downloads.length === 1);
    const csv = await env.blobs[0].text();
    const direct = await (
      await h.request("POST", `/api/purchases/event/${event.id}/export`, {
        token: h.tokens.admin,
        body: { status: "completed", q: "Comprador 07" },
      })
    ).text();
    assert.equal(csv, direct);
    assert.equal(csv.split("\r\n").length, 2, "cabecera + la entrada buscada");
    assert.equal(env.downloads[0].download, "compradores-Fiesta_Real-pagadas-busqueda.csv");
  });

  test("anular desde el panel la única fila de la página 2: vuelve a la 1 y cambian los números", async () => {
    const env = await open("adminGt");
    await env.click("bNext");
    await settle(env);
    const id = env.html("bList").match(/voidPurchaseTickets\('[^']+', '([^']+)'/)[1];
    await env.voidRow(id, event.id);
    await settle(env);
    assert.match(env.html("msg"), /class="msg ok"/);
    assert.equal(env.text("bStatus"), "20 compras");
    assert.equal(env.el("bPager").hidden, true);
    assert.equal(soldShown(env), "20");
    assert.match(env.html("bStats"), /Devueltas: 1/);
  });
});
