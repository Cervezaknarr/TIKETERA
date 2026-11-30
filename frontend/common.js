// Utilidades compartidas por los tres sitios: público (/), staff y admin.
// El backend sirve estas páginas, así que la API está en el mismo origen
const API = (localStorage.getItem('ticketera_api') || location.origin) + '/api';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Edad mínima de un evento (null si no tiene). Los eventos viejos con adultsOnly sin minAge valen 18.
const ageOf = (e) => e.minAge || (e.adultsOnly ? 18 : null);
// Un lote es comprable si tiene cupo y no es una tanda bloqueada (locked ausente = no bloqueado)
const lotBuyable = (l) => !l.locked && l.ticketsAvailable > 0;
const money = (n) => '$' + Number(n).toLocaleString('es-AR');

function flash(text, type = 'ok') {
  $('msg').innerHTML = text ? `<div class="msg ${type}">${esc(text)}</div>` : '';
  if (text) window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Link privado de las entradas de una compra: el mismo que llega por email
const purchaseLink = (token) => location.origin + '/#/entradas/' + token;

// Copiar el link de las entradas. btn (opcional) muestra "¡Copiado!" un momento
async function copyPurchaseLink(token, btn) {
  const url = purchaseLink(token);
  try {
    await navigator.clipboard.writeText(url);
    if (btn) {
      const text = btn.textContent;
      btn.textContent = '¡Copiado!';
      setTimeout(() => { btn.textContent = text; }, 1800);
    }
  } catch {
    // Sin permiso para el portapapeles (por ejemplo en http): se muestra para copiarlo a mano
    window.prompt('Copiá el link de las entradas:', url);
  }
}

// Panel (admin y organizador): reenviar por email las entradas de una compra pagada.
// El email sale al comprador, así que se pide confirmar antes
async function resendTicketsEmail(eventId, purchaseId, btn) {
  if (!confirm('¿Enviar las entradas a ' + btn.dataset.email + '?')) return;
  btn.disabled = true;
  try {
    const { message } = await api('/purchases/event/' + eventId + '/' + purchaseId + '/resend', { method: 'POST', auth: true });
    flash(message);
  } catch (err) { flash(err.message, 'err'); }
  finally { btn.disabled = false; }
}

// Panel (admin y organizador): anular las entradas de una compra pagada. No devuelve la plata
async function voidPurchaseTickets(eventId, purchaseId, btn) {
  const input = window.prompt('Las entradas de ' + btn.dataset.name + ' dejarán de ser válidas en la puerta. Esto no devuelve el dinero.\n\nIndicá el motivo (sin datos personales del comprador: ni email ni DNI) de la anulación (3 a 200 caracteres):');
  if (input === null) return;
  const reason = input.trim();
  if (reason.length < 3 || reason.length > 200) {
    flash('El motivo de la anulación debe tener entre 3 y 200 caracteres.', 'err');
    return;
  }
  btn.disabled = true;
  const screen = buyersScreen;
  let message;
  try {
    ({ message } = await api('/purchases/event/' + eventId + '/' + purchaseId + '/void', { method: 'POST', auth: true, body: { reason } }));
  } catch (err) {
    btn.disabled = false;
    if (buyersScreen === screen) flash(err.message, 'err');
    return;
  }
  if (!screen || buyersScreen !== screen) return;
  flash(message);
  // La fila se va a redibujar: el foco pasa al resumen de la lista sin mover la pantalla
  $('bStatus').focus({ preventScroll: true });
  // Si la recarga falla, cada parte muestra su error: la anulación ya salió bien
  await reloadBuyers();
}

// Panel: arma el objeto `stats` (PLAN.md > E-4) con los totalizadores guardados que devuelve
// /purchases/event/:id/stats. Solo sumas de presentación: qué cuenta como vendida, en pago o
// devuelta lo decide el servidor. Devuelve null si el servidor no pudo leerlos (rows: null)
function salesStatsFromTotals({ rows, lots = [], packs = [] } = {}) {
  if (!Array.isArray(rows)) return null;
  const num = (n) => Number(n) || 0;
  const sum = (list, field) => list.reduce((total, r) => total + num(r[field]), 0);
  const pesos = (cents) => cents / 100;
  const header = rows.find(r => r.kind === 'event') || {};
  // Una fila con todo en 0 (compra rechazada o anulada) no aporta nada
  const lines = rows.filter(r => r.kind === 'line' &&
    ['soldTickets', 'soldCents', 'pendingTickets', 'refundedTickets'].some(f => num(r[f])));
  const admits = rows.filter(r => r.kind === 'admit');

  const group = (lotId, lot) => {
    const own = lines.filter(r => r.lotId === lotId);
    const sold = own.filter(r => num(r.soldTickets));
    // Un lote borrado se muestra con el nombre de su venta más reciente
    const newest = own.filter(r => r.lotName)
      .sort((a, b) => new Date(b.lastSaleAt || 0) - new Date(a.lastSaleAt || 0))[0];
    const name = lot ? lot.name : newest ? newest.lotName : 'Sin nombre';

    const byPack = new Map();
    const packRow = (packSize, discountPercent) => {
      const key = `${num(packSize)}:${num(discountPercent).toFixed(2)}`;
      if (!byPack.has(key)) {
        byPack.set(key, { packSize: num(packSize), discountPercent: num(discountPercent), tickets: 0, cents: 0, offered: false });
      }
      return byPack.get(key);
    };
    if (lot) {
      for (const p of packs.filter(p => p.lotId === lotId)) packRow(p.quantity, p.discountPercent).offered = true;
    }
    for (const r of sold.filter(r => r.packSize != null)) {
      const row = packRow(r.packSize, r.discountPercent);
      row.tickets += num(r.soldTickets);
      row.cents += num(r.soldCents);
    }
    const singles = own.filter(r => r.packSize == null);

    return {
      lotId,
      name,
      position: lot ? lot.position : null,
      soldAs: [...new Set(sold.map(r => r.lotName).filter(n => n && n !== name))].sort((a, b) => a.localeCompare(b, 'es')),
      deleted: !lot,
      status: !lot ? null : lot.ticketsAvailable <= 0 ? 'sold_out' : lot.locked ? 'locked' : 'on_sale',
      quantity: lot ? lot.quantity : null,
      available: lot ? lot.ticketsAvailable : null,
      sold: sum(own, 'soldTickets'),
      revenue: pesos(sum(own, 'soldCents')),
      pending: sum(own, 'pendingTickets'),
      refunded: sum(own, 'refundedTickets'),
      admitted: sum(admits.filter(r => r.lotId === lotId), 'admittedTickets'),
      breakdown: [
        { kind: 'single', tickets: sum(singles, 'soldTickets'), revenue: pesos(sum(singles, 'soldCents')) },
        ...[...byPack.values()]
          .sort((a, b) => a.packSize - b.packSize || a.discountPercent - b.discountPercent)
          .map(p => ({ kind: 'pack', packSize: p.packSize, discountPercent: p.discountPercent,
            packs: p.tickets / p.packSize, tickets: p.tickets, revenue: pesos(p.cents), offered: p.offered })),
      ],
    };
  };

  const currentIds = new Set(lots.map(l => l.id));
  const deletedIds = [...new Set(lines.filter(r => !currentIds.has(r.lotId)).map(r => r.lotId))];
  const noLotSold = num(header.noLotTickets);
  const noLotCents = num(header.noLotCents);

  return {
    totals: {
      sold: sum(lines, 'soldTickets') + noLotSold,
      revenue: pesos(num(header.revenueCents)),
      courtesies: num(header.courtesyTickets),
      admitted: num(header.admittedTickets),
      admittable: num(header.admittableTickets),
      available: sum(lots, 'ticketsAvailable'),
      pending: sum(lines, 'pendingTickets') + num(header.pendingNoLotTickets),
    },
    lots: [
      ...lots.map(lot => group(lot.id, lot)),
      ...deletedIds.map(id => group(id, null))
        .sort((a, b) => a.name.localeCompare(b.name, 'es') || String(a.lotId).localeCompare(String(b.lotId))),
    ],
    noLot: noLotSold || noLotCents ? { sold: noLotSold, revenue: pesos(noLotCents) } : null,
    roundingAdjustment: pesos(num(header.roundingCents)),
  };
}

// Panel (admin y organizador): totales y ventas por tanda de la pantalla Compradores.
// Recibe `stats` armado por salesStatsFromTotals y solo le da formato.
// Diseño: docs/ux/estadisticas-por-tanda.md
function renderSalesStats(stats, { showCourtesies = false } = {}) {
  if (!stats || !stats.totals || !Array.isArray(stats.lots)) {
    return '<p class="msg err" role="alert">No se pudieron mostrar las estadísticas. Recargá la página.</p>';
  }
  const { totals, lots, noLot } = stats;
  const num = (n) => Number(n) || 0;
  const plural = (n, one, many) => `${num(n)} ${num(n) === 1 ? one : many}`;
  const card = (label, value, note = '') =>
    `<div class="card stat"><div class="muted">${label}</div><div class="statv">${value}</div>${note}</div>`;
  const courtesyCount = showCourtesies ? num(totals.courtesies) : 0;
  const cards = `<div class="stats ss-stats">
    ${card('Entradas vendidas', num(totals.sold), num(totals.pending) > 0 ? `<div class="ss-stat-note">En pago: ${num(totals.pending)}</div>` : '')}
    ${card('Recaudado', money(totals.revenue))}
    ${courtesyCount > 0 ? card('Cortesías', courtesyCount) : ''}
    ${card('Ingresaron', `${num(totals.admitted)} / ${num(totals.admittable)}`)}
    ${card('Disponibles', num(totals.available))}
  </div>`;

  const showNoLot = !!noLot && (num(noLot.sold) > 0 || num(noLot.revenue) > 0);
  const section = (head, body) => `${cards}
  <section class="ss" aria-labelledby="ssTitle">
    <div class="ss-head"><h3 id="ssTitle">Ventas por tanda</h3>${head}</div>
    ${body}
  </section>`;
  if (!lots.length && !showNoLot) return section('', '<p class="muted">Este evento todavía no tiene tandas ni ventas.</p>');

  const many = lots.length > 3;
  const statusTags = { on_sale: ['onsale', 'En venta'], locked: ['soon', 'Próximamente'], sold_out: ['soldout', 'Agotada'] };
  // Dos grupos del mismo tipo (actuales o borrados) con el mismo nombre se distinguen por su orden en la lista
  const nameKey = (l) => `${!!l.deleted}|${String(l.name ?? '').trim().toLowerCase()}`;
  const repeated = {};
  for (const l of lots) repeated[nameKey(l)] = (repeated[nameKey(l)] || 0) + 1;

  const figures = (sold, soldLabel, revenue) =>
    `<p class="ss-fig ss-sold"><b>${num(sold)}</b> <span>${soldLabel}</span></p>
        <p class="ss-fig ss-money"><b>${money(revenue)}</b> <span>recaudado</span></p>`;
  const soldWord = (n) => num(n) === 1 ? 'vendida' : 'vendidas';

  const row = (b, deleted) => {
    const isPack = b.kind === 'pack';
    const label = isPack
      ? `Pack ×${num(b.packSize)} (−${num(b.discountPercent).toLocaleString('es-AR')} %)`
      : 'Entradas sueltas';
    const off = isPack && b.offered === false && !deleted ? ' <span class="tag ss-off">Ya no está a la venta</span>' : '';
    const tickets = plural(b.tickets, 'entrada', 'entradas');
    return `<li class="ss-row">
              <span class="ss-row-name">${label}${off}</span>
              <span class="ss-row-qty">${isPack ? `${plural(b.packs, 'pack', 'packs')} · ${tickets}` : tickets}</span>
              <b class="ss-row-money">${money(b.revenue)}</b>
            </li>`;
  };
  // Sueltas primero; después los packs por tamaño y descuento
  const rowOrder = (a, b) => (a.kind === 'pack') - (b.kind === 'pack') ||
    num(a.packSize) - num(b.packSize) || num(a.discountPercent) - num(b.discountPercent);

  const lotCard = (l, i) => {
    const suffix = repeated[nameKey(l)] > 1 ? ` (n.º ${i + 1})` : '';
    const title = esc(l.deleted ? `Lote borrado: «${l.name}»${suffix}` : `${l.name}${suffix}`);
    const tag = !l.deleted && statusTags[l.status];
    const soldAs = l.soldAs || [];
    const sold = num(l.sold);
    const meta = [
      l.deleted ? '' : `<span>Disponibles: <b>${num(l.available)}</b></span>`,
      sold || num(l.admitted) ? `<span>Ingresaron: <b>${num(l.admitted)} de ${sold}</b></span>` : '',
    ].filter(Boolean).join(' ');
    const fine = [
      num(l.pending) > 0 ? `<span>En pago: ${num(l.pending)}</span>` : '',
      num(l.refunded) > 0 ? `<span>Devueltas: ${num(l.refunded)}</span>` : '',
    ].filter(Boolean).join(' ');
    return `<li class="card ss-lot${l.deleted ? ' ss-extra' : ''}">
      <div class="ss-top">
        <div class="ss-id">
          <h4 class="ss-name">${title}</h4>
          ${tag ? `<span class="tag ${tag[0]}">${tag[1]}</span>` : ''}
          ${soldAs.length ? `<p class="ss-alias">Vendida como ${soldAs.map(n => `«${esc(n)}»`).join(', ')}</p>` : ''}
        </div>
        ${figures(sold, l.deleted ? soldWord(sold) : `de ${num(l.quantity)} ${soldWord(l.quantity)}`, l.revenue)}
      </div>
      ${!l.deleted && num(l.quantity) > 0 ? `<progress class="ss-bar" max="${num(l.quantity)}" value="${Math.min(sold, num(l.quantity))}" aria-hidden="true"></progress>` : ''}
      ${meta ? `<p class="ss-meta">${meta}</p>` : ''}
      ${fine ? `<p class="ss-fine">${fine}</p>` : ''}
      <details class="ss-detail"${many ? '' : ' open'}>
        <summary>Sueltas y packs<span class="ss-sr"> de ${title}</span></summary>
        <ul class="ss-break">
          ${[...(l.breakdown || [])].sort(rowOrder).map(b => row(b, l.deleted)).join('')}
        </ul>
      </details>
    </li>`;
  };

  const noLotCard = showNoLot ? `<li class="card ss-lot ss-extra">
      <div class="ss-top">
        <div class="ss-id">
          <h4 class="ss-name">Sin lote</h4>
          <p class="ss-alias">Compras muy antiguas que no guardaron a qué tanda pertenecían.</p>
        </div>
        ${figures(noLot.sold, soldWord(noLot.sold), noLot.revenue)}
      </div>
    </li>` : '';

  const rounding = num(stats.roundingAdjustment);
  const occupying = lots.some(l => num(l.pending) > 0 || num(l.refunded) > 0);
  return section(
    many ? '<a class="ghost-link ss-jump" href="#bSearch">Buscar comprador</a>' : '',
    `${num(totals.sold) === 0 ? '<p class="muted">Todavía no hay entradas vendidas.</p>' : ''}
    <ul class="ss-list">
      ${lots.map(lotCard).join('')}${noLotCard}
    </ul>
    ${rounding !== 0 ? `<p class="ss-rounding">Ajuste de redondeo: <b>${rounding > 0 ? '+' : '−'}${money(Math.abs(rounding))}</b> (diferencia entre el total cobrado y la suma del detalle).</p>` : ''}
    ${occupying ? '<p class="ss-note">Las entradas en pago y las devueltas no suman a lo vendido, pero siguen ocupando cupo.</p>' : ''}
    ${courtesyCount > 0 ? '<p class="ss-note">Las cortesías no pertenecen a ninguna tanda: no aparecen en este detalle.</p>' : ''}`
  );
}

// ---------- Panel (admin y organizador): pantalla Compradores ----------
// Diseño: docs/ux/compradores-paginado.md. Las estadísticas y la lista (paginada y buscada en el
// servidor) se piden, cargan y fallan por separado
const purchaseStatus = { completed: 'Pagada', pending: 'Pendiente', failed: 'Rechazada', refunded: 'Reembolsada' };
const emptyBuyers = {
  all: 'Todavía no hay compras en este evento.', completed: 'Todavía no hay compras pagadas.',
  pending: 'No hay compras pendientes.', failed: 'No hay compras rechazadas.', refunded: 'No hay compras devueltas.',
};
const buyerFilters = { completed: 'Pagadas', all: 'Todas', pending: 'Pendientes', failed: 'Rechazadas', refunded: 'Devueltas' };
const SEARCH_WAIT_MS = 300;

// Estado de la pantalla abierta (null fuera de ella). Una respuesta que llega para otra pantalla se descarta
let buyersScreen = null;

// La llama go() de cada panel al cambiar de pantalla (también al salir o vencer la sesión)
function closeBuyers() {
  if (buyersScreen) clearTimeout(buyersScreen.timer);
  buyersScreen = null;
}

const clockTime = () => new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// aria-disabled en lugar de disabled: el botón no pierde el foco mientras carga
function setBusy(el, busy) {
  if (busy) el.setAttribute('aria-disabled', 'true');
  else el.removeAttribute('aria-disabled');
}

const buyersShell = () => `
  <p class="bl-update">
    <button type="button" class="ghost" id="bRefresh">Actualizar</button>
    <span class="muted" id="bUpdated"></span>
  </p>
  <p class="msg err hidden" id="bStatsWarn" role="alert"></p>
  <div id="bStats" tabindex="-1"><p class="muted">Cargando estadísticas…</p></div>
  <section class="card" aria-labelledby="bTitle">
    <h3 id="bTitle">Compras</h3>
    <div class="toolbar bl-toolbar">
      <form class="bl-search" id="bForm" role="search" method="post" novalidate>
        <div class="bl-field">
          <label for="bSearch">Buscar por nombre, email, lote o código</label>
          <input id="bSearch" type="search" maxlength="100" autocomplete="off" autocapitalize="none"
                 spellcheck="false" enterkeyhint="search" aria-describedby="bHint">
        </div>
        <button type="submit">Buscar</button>
      </form>
      <div class="bl-filter">
        <label for="bFilter">Estado</label>
        <select id="bFilter">${Object.entries(buyerFilters).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select>
      </div>
      <button type="button" class="ghost" id="bExport" aria-describedby="bExportHelp">Exportar CSV</button>
    </div>
    <p class="bl-hint" id="bHint"></p>
    <p class="bl-hint" id="bExportHelp">El CSV incluye todas las compras del evento, sin importar el filtro ni la búsqueda.</p>
    <p class="msg err hidden" id="bExportError" role="alert"></p>
    <p class="ss-sr" id="bExportStatus" role="status"></p>
    <p class="bl-status" id="bStatus" role="status" tabindex="-1"></p>
    <div class="bl-results" id="bList" aria-busy="false"></div>
    <nav class="bl-pager hidden" id="bPager" aria-label="Páginas de compras">
      <button type="button" class="ghost" id="bPrev">Anterior</button>
      <span class="bl-page" id="bPage"></span>
      <button type="button" class="ghost" id="bNext">Siguiente</button>
    </nav>
  </section>`;

// Abre la pantalla. Cada panel aporta cómo leer el evento, el encabezado y el pie (page), cómo
// dibujar las estadísticas (renderStats) y la etiqueta extra de una fila (rowTag, opcional)
async function showBuyers(eventId, { loadEvent, page, renderStats, rowTag = () => '' }) {
  closeBuyers();
  const screen = buyersScreen = {
    eventId, renderStats, rowTag, event: null, timer: null,
    statsSeq: 0, statsAt: null, listSeq: 0, query: { page: 1, status: 'completed', q: '' },
    failed: false, hasRows: false, loading: false, totalPages: 0, refreshing: false, exporting: false,
  };
  $('view').innerHTML = '<p class="muted">Cargando…</p>';
  try {
    screen.event = await loadEvent();
    if (buyersScreen !== screen) return;
    $('view').innerHTML = page(screen.event, buyersShell());
  } catch (err) {
    if (buyersScreen !== screen) return;
    $('view').innerHTML = '';
    return flash(err.message, 'err');
  }
  $('bFilter').value = screen.query.status;
  $('bSearch').addEventListener('input', onBuyersTyping);
  $('bForm').addEventListener('submit', (ev) => { ev.preventDefault(); searchBuyers(); });
  $('bFilter').addEventListener('change', () => searchBuyers());
  $('bPrev').addEventListener('click', () => turnBuyersPage(-1));
  $('bNext').addEventListener('click', () => turnBuyersPage(1));
  $('bRefresh').addEventListener('click', refreshBuyers);
  $('bExport').addEventListener('click', exportBuyers);
  await reloadBuyers('first');
}

// Estadísticas y lista juntas: al abrir, con «Actualizar» y después de anular
async function reloadBuyers(mode = 'reload') {
  const screen = buyersScreen;
  if (!screen) return;
  const [stats, list] = await Promise.all([loadBuyersStats(), loadBuyersPage(screen.query, { mode })]);
  if (buyersScreen === screen && stats && list) $('bUpdated').textContent = 'Actualizado a las ' + clockTime();
}

async function refreshBuyers() {
  const screen = buyersScreen;
  if (!screen || screen.refreshing) return;
  screen.refreshing = true;
  $('bRefresh').textContent = 'Actualizando…';
  setBusy($('bRefresh'), true);
  await reloadBuyers();
  if (buyersScreen !== screen) return;
  screen.refreshing = false;
  $('bRefresh').textContent = 'Actualizar';
  setBusy($('bRefresh'), false);
}

// true = se mostraron; false = fallaron; null = respuesta vieja o pantalla cerrada
async function loadBuyersStats() {
  const screen = buyersScreen;
  const seq = ++screen.statsSeq;
  const current = () => buyersScreen === screen && seq === screen.statsSeq;
  if (!screen.statsAt) $('bStats').innerHTML = '<p class="muted">Cargando estadísticas…</p>';
  try {
    const stats = salesStatsFromTotals(await api('/purchases/event/' + screen.eventId + '/stats', { auth: true }));
    if (!current()) return null;
    if (!stats) throw new Error('Sin totalizadores');
    $('bStats').innerHTML = screen.renderStats(stats);
    screen.statsAt = clockTime();
    $('bStatsWarn').classList.add('hidden');
    return true;
  } catch {
    if (!current()) return null;
    if (screen.statsAt) {
      // Se conservan las anteriores
      $('bStatsWarn').textContent = `No se pudieron actualizar las estadísticas. Se muestran las de las ${screen.statsAt}.`;
      $('bStatsWarn').classList.remove('hidden');
    } else {
      $('bStats').innerHTML = screen.renderStats(null) +
        '<p><button type="button" class="ghost" id="bStatsRetry">Reintentar estadísticas</button></p>';
      $('bStatsRetry').addEventListener('click', () => { $('bStats').focus({ preventScroll: true }); loadBuyersStats(); });
    }
    return false;
  }
}

function onBuyersTyping() {
  const screen = buyersScreen;
  if (!screen) return;
  clearTimeout(screen.timer);
  const q = $('bSearch').value.trim();
  const short = q.length === 1 || q.length === 2;
  $('bHint').textContent = short ? 'Seguí escribiendo o tocá «Buscar».' : '';
  // Con 1 o 2 letras no se busca solo; vacío solo si había una búsqueda aplicada
  if (!short && (q || screen.query.q)) screen.timer = setTimeout(searchBuyers, SEARCH_WAIT_MS);
}

// Buscar o filtrar: página 1 con lo escrito. No repite el último pedido si no falló
function searchBuyers() {
  const screen = buyersScreen;
  if (!screen) return;
  clearTimeout(screen.timer);
  $('bHint').textContent = '';
  const query = { page: 1, status: $('bFilter').value, q: $('bSearch').value.trim() };
  const last = screen.query;
  if (!screen.failed && query.page === last.page && query.status === last.status && query.q === last.q) return;
  return loadBuyersPage(query, { mode: 'search' });
}

function turnBuyersPage(step) {
  const screen = buyersScreen;
  if (!screen || screen.loading) return;
  const page = screen.query.page + step;
  if (page < 1 || page > screen.totalPages) return;
  clearTimeout(screen.timer);
  return loadBuyersPage({ ...screen.query, page }, { mode: 'page' });
}

// Pide una página. query: { page, status, q }; q viaja solo en el cuerpo del POST.
// true = se mostró; false = falló; null = respuesta vieja o pantalla cerrada
async function loadBuyersPage(query, { mode, retried = false } = {}) {
  const screen = buyersScreen;
  const seq = ++screen.listSeq;
  const current = () => buyersScreen === screen && seq === screen.listSeq;
  Object.assign(screen, { query, failed: false, loading: true });
  $('bStatus').textContent = mode === 'search' ? 'Buscando…' : mode === 'page' ? `Cargando página ${query.page}…`
    : mode === 'reload' ? 'Actualizando compras…' : 'Cargando compras…';
  if (screen.hasRows) {
    // Las filas anteriores quedan atenuadas y sin poder usarse
    $('bList').setAttribute('aria-busy', 'true');
    $('bList').setAttribute('inert', '');
  } else {
    $('bList').innerHTML = '';
    $('bPager').classList.add('hidden');
  }
  setBusy($('bPrev'), true);
  setBusy($('bNext'), true);

  let data, error;
  try {
    data = await api('/purchases/event/' + screen.eventId + '/list', { method: 'POST', auth: true, body: query });
    if (!Array.isArray(data.purchases)) throw new Error('El servidor devolvió una respuesta inesperada');
  } catch (err) { error = err; }
  if (!current()) return null;

  // La página quedó vacía (por ejemplo, tras anular): se pide una sola vez la anterior
  const emptyPage = !error && !data.purchases.length && data.total > 0;
  if (emptyPage && query.page > 1 && !retried) {
    const page = Math.max(1, Math.min(query.page - 1, data.totalPages));
    return loadBuyersPage({ ...query, page }, { mode, retried: true });
  }

  screen.loading = false;
  $('bList').setAttribute('aria-busy', 'false');
  $('bList').removeAttribute('inert');
  setBusy($('bPrev'), false);
  setBusy($('bNext'), false);
  // Si el foco venía del paginador y este se va a ocultar, hay que llevarlo a otro lado
  const fromPager = mode === 'page' || ['bPrev', 'bNext'].includes(document.activeElement?.id);
  screen.hasRows = !error && data.purchases.length > 0;
  screen.totalPages = screen.hasRows ? data.totalPages : 0;
  $('bPager').classList.toggle('hidden', screen.totalPages <= 1);

  // Botones que reemplazan a las filas: [id, texto, acción]
  const actions = (buttons) => {
    $('bList').innerHTML += buttons.length
      ? `<p>${buttons.map(([id, label]) => `<button type="button" class="ghost" id="${id}">${label}</button>`).join(' ')}</p>` : '';
    for (const [id, , run] of buttons) $(id).addEventListener('click', run);
  };

  if (error) {
    screen.failed = true;
    $('bStatus').textContent = '';
    $('bList').innerHTML = `<p class="msg err" role="alert">No se pudieron cargar las compras. ${esc(error.message)}</p>`;
    actions([['bRetry', 'Reintentar', () => {
      $('bStatus').focus({ preventScroll: true });
      loadBuyersPage(screen.query, { mode: 'retry' });
    }]]);
    if (fromPager) $('bRetry').focus();
    return false;
  }

  if (!screen.hasRows) {
    $('bList').innerHTML = '';
    if (emptyPage) {
      $('bStatus').textContent = 'Esta página ya no tiene compras.';
      actions([['bFirst', 'Ir a la primera página', () => {
        $('bStatus').focus({ preventScroll: true });
        loadBuyersPage({ ...screen.query, page: 1 }, { mode: 'page' });
      }]]);
    } else if (!query.q) {
      $('bStatus').textContent = emptyBuyers[query.status];
    } else {
      $('bStatus').textContent = `No hay compras que coincidan con «${query.q}»` +
        (query.status === 'all' ? '.' : ` en «${buyerFilters[query.status]}».`);
      actions([
        ...(query.status === 'all' ? [] : [['bSearchAll', 'Buscar en todas', () => {
          $('bFilter').value = 'all';
          $('bFilter').focus();
          searchBuyers();
        }]]),
        ['bClear', 'Limpiar búsqueda', () => {
          $('bSearch').value = '';
          $('bSearch').focus();
          searchBuyers();
        }],
      ]);
    }
    if (fromPager) $('bStatus').focus({ preventScroll: true });
    return true;
  }

  const { purchases, total, totalPages } = data;
  const from = (data.page - 1) * data.pageSize + 1;
  $('bStatus').textContent = `${total} ${total === 1 ? 'compra' : 'compras'}` +
    (totalPages > 1 ? ` · mostrando ${from}–${from + purchases.length - 1}` : '') +
    (query.q ? ` · resultados para «${query.q}»` : '');
  $('bList').innerHTML = buyersTable(purchases, screen.event.id, screen.rowTag);
  $('bPage').textContent = `Página ${data.page} de ${totalPages}`;
  $('bPrev').disabled = data.page <= 1;
  $('bNext').disabled = data.page >= totalPages;
  if (mode === 'page') {
    $('bStatus').focus({ preventScroll: true });
    $('bTitle').scrollIntoView();
  }
  return true;
}

// Filas de la lista (data-label y role: en celular cada fila se ve como tarjeta)
function buyersTable(purchases, eventId, rowTag) {
  const time = (d) => new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const code = (t) => `<span class="tag ${esc(t.status)}" title="${t.status === 'used' ? 'Ingresó a las ' + time(t.usedAt) : ''}">${esc(t.code)}${t.status === 'used' ? ' ✓<span class="ss-sr"> ingresó</span>' : t.status === 'void' ? '<span class="ss-sr"> anulada</span>' : ''}</span>`;
  const actions = (p) => {
    const name = esc(p.buyerName);
    return `<a href="/#/entradas/${esc(p.accessToken)}" target="_blank" rel="noopener" aria-label="Ver entradas de ${name}">Ver entradas</a><br>
          <button class="ghost" aria-label="Copiar link de ${name}" onclick="copyPurchaseLink('${esc(p.accessToken)}', this)">Copiar link</button>
          <button class="ghost" aria-label="Enviar mail a ${name}" data-email="${esc(p.buyerEmail)}" onclick="resendTicketsEmail('${eventId}', '${p.id}', this)">Enviar mail</button>
          <button class="ghost danger" aria-label="Anular entradas de ${name}" data-name="${name}" onclick="voidPurchaseTickets('${eventId}', '${p.id}', this)">Anular</button>`;
  };
  return `
  <div class="table-wrap"><table class="bl-table" role="table">
    <thead role="rowgroup"><tr role="row">${['Comprador', 'Entradas', 'Total', 'Estado', 'Fecha', '<span class="ss-sr">Acciones</span>']
      .map(h => `<th role="columnheader">${h}</th>`).join('')}</tr></thead>
    <tbody role="rowgroup">${purchases.map(p => `
      <tr role="row">
        <td role="cell"><b>${esc(p.buyerName)}</b>${rowTag(p)}<br><span class="muted">${esc(p.buyerEmail)}</span></td>
        <td role="cell">${esc(p.quantity)}${p.lotName ? ` · <b>${esc(p.lotName)}</b>` : ''}${p.Tickets.length ? `<br>${p.Tickets.map(code).join(' ')}` : ''}</td>
        <td role="cell" data-label="Total">${money(p.totalPrice)}</td>
        <td role="cell"><span class="tag ${esc(p.status)}">${purchaseStatus[p.status]}</span></td>
        <td role="cell" class="muted" data-label="Fecha">${new Date(p.createdAt).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}</td>
        <td role="cell" class="actions">${p.status === 'completed' ? actions(p) : ''}</td>
      </tr>`).join('')}
    </tbody>
  </table></div>`;
}

// CSV de todo el evento, armado por el servidor. Se baja con la sesión en la cabecera (nunca en un enlace)
async function exportBuyers() {
  const screen = buyersScreen;
  if (!screen || screen.exporting) return;
  screen.exporting = true;
  const current = () => buyersScreen === screen;
  const button = $('bExport');
  button.textContent = $('bExportStatus').textContent = 'Preparando CSV…';
  setBusy(button, true);
  $('bExportError').classList.add('hidden');
  let serverMessage = '';
  try {
    const res = await fetch(`${API}/purchases/event/${screen.eventId}/export`, { headers: { Authorization: 'Bearer ' + session.token } });
    if (res.status === 401) onUnauthorized();
    if (!res.ok) {
      serverMessage = (await res.json().catch(() => ({}))).message || 'Error ' + res.status;
      throw new Error(serverMessage);
    }
    // Si el servidor corta la descarga a mitad, falla acá y no se guarda un archivo incompleto
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `compradores-${screen.event.title.replace(/[^\w-]+/g, '_')}.csv`;
    a.click();
    // Los navegadores de celular necesitan un momento antes de liberar la URL
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (current()) $('bExportStatus').textContent = 'CSV descargado.';
  } catch {
    if (current()) {
      $('bExportStatus').textContent = '';
      $('bExportError').textContent = 'No se pudo exportar el CSV. Probá de nuevo.' + (serverMessage ? ' ' + serverMessage : '');
      $('bExportError').classList.remove('hidden');
    }
  }
  screen.exporting = false;
  if (!current()) return;
  button.textContent = 'Exportar CSV';
  setBusy(button, false);
}

// Sesión guardada por sitio (staff y admin no se pisan si comparten el navegador).
// La crea cada página con createSession('staff' | 'admin')
let session = { token: null, user: null };
function createSession(site) {
  const key = 'ticketera_session_' + site;
  try { session = JSON.parse(localStorage.getItem(key)) || session; } catch { /* sesión corrupta: se ignora */ }
  return {
    set(token, user) {
      session = { token, user };
      if (token) localStorage.setItem(key, JSON.stringify(session));
      else localStorage.removeItem(key);
    },
  };
}

// Si el backend responde 401 la sesión venció o el usuario fue borrado
let onUnauthorized = () => {};

async function api(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && session.token) headers.Authorization = 'Bearer ' + session.token;
  let res;
  try { res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error('No se pudo conectar con el servidor'); }
  const data = await res.json().catch(() => ({}));
  if (auth && res.status === 401) onUnauthorized();
  if (!res.ok || data.success === false) throw Object.assign(new Error(data.message || 'Error ' + res.status), { code: data.code });
  return data;
}

// Formulario de login para staff y admin. allowedRoles: roles que pueden entrar a ese sitio
function renderLogin(title, allowedRoles, onLogin) {
  $('view').innerHTML = `
  <div class="card" style="max-width:380px;margin:auto">
    <h2>${esc(title)}</h2>
    <form id="loginForm">
      <label>Email</label><input id="aEmail" type="email" required autocomplete="username">
      <label>Contraseña</label><input id="aPass" type="password" required autocomplete="current-password">
      <p><button>Ingresar</button></p>
    </form>
  </div>`;
  $('loginForm').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const { token, user } = await api('/auth/login', { method: 'POST', body: { email: $('aEmail').value.trim(), password: $('aPass').value } });
      if (!allowedRoles.includes(user.role)) throw new Error('Esta cuenta no tiene acceso a esta sección');
      onLogin(token, user);
    } catch (err) { flash(err.message, 'err'); }
  };
}

// Mapa de Google embebido sin API key: busca el texto (dirección o nombre del lugar)
const mapSrc = q => 'https://www.google.com/maps?q=' + encodeURIComponent(q) + '&output=embed&hl=es';

// Año del copyright en el pie de página
document.querySelectorAll('[data-year]').forEach(el => { el.textContent = new Date().getFullYear(); });
