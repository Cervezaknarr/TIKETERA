/**
 * SOLO PARA TESTS (PC.10): DOM mínimo sobre node:vm para la pantalla «Compradores». A diferencia
 * de un mock plano, los elementos existen solo mientras su `id` está en el HTML dibujado, los
 * controles deshabilitados o `inert` ignoran el clic, y un elemento que se borra o se oculta pierde
 * el foco (como en el navegador). No hay layout ni CSS.
 */
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const FRONT = path.join(__dirname, "..", "..", "frontend");
const read = (f) => fs.readFileSync(path.join(FRONT, f), "utf8");

const VOID_TAGS = new Set(["input", "br", "img", "meta", "link", "hr"]);
const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const escapeText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textOf = (html) => html.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);

function createDom() {
  const byId = new Map();
  const dom = { byId, focused: null, focusLog: [], scrolls: [] };

  class El {
    constructor(id, tag = "div", attrs = {}, parent = null) {
      this.id = id;
      this.tag = tag;
      this.parent = parent;
      this.attrs = { ...attrs };
      this.classes = new Set((attrs.class || "").split(/\s+/).filter(Boolean));
      this.value = attrs.value || "";
      this.disabled = "disabled" in attrs;
      this.dataset = {};
      this.listeners = {};
      this.owned = [];
      this.html = "";
      this.classList = {
        add: (c) => { this.classes.add(c); dom.blurHidden(); },
        remove: (c) => { this.classes.delete(c); },
        contains: (c) => this.classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !this.classes.has(c) : !!force;
          this.classList[on ? "add" : "remove"](c);
          return on;
        },
      };
    }
    get innerHTML() { return this.html; }
    set innerHTML(value) {
      this.owned.forEach(destroy);
      this.owned = [];
      this.html = String(value);
      parse(this, this.html);
    }
    get textContent() { return textOf(this.html); }
    set textContent(value) { this.innerHTML = escapeText(value); }
    setAttribute(name, value) { this.attrs[name] = String(value); }
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
    removeAttribute(name) { delete this.attrs[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    chain() { const list = []; for (let el = this; el; el = el.parent) list.push(el); return list; }
    get hidden() { return this.chain().some((el) => el.classes.has("hidden")); }
    get inert() { return this.chain().some((el) => "inert" in el.attrs); }
    focus(options) {
      if (this.hidden) return;
      dom.focused = this;
      dom.focusLog.push({ id: this.id, preventScroll: !!(options && options.preventScroll) });
    }
    scrollIntoView() { dom.scrolls.push(this.id); }
  }

  function destroy(el) {
    el.owned.forEach(destroy);
    el.owned = [];
    if (dom.focused === el) dom.focused = null;
    if (byId.get(el.id) === el) byId.delete(el.id);
  }

  // Registra los elementos con id de un HTML (los anidados quedan como hijos del que los contiene)
  function parse(parent, html) {
    const tags = /<([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/g;
    let match;
    while ((match = tags.exec(html))) {
      const [open, tag, rawAttrs] = match;
      const attrs = {};
      for (const a of rawAttrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? "";
      if (!attrs.id) continue;
      assert.ok(!byId.has(attrs.id), `id repetido en la página: ${attrs.id}`);
      const el = new El(attrs.id, tag.toLowerCase(), attrs, parent);
      byId.set(el.id, el);
      parent.owned.push(el);
      if (VOID_TAGS.has(el.tag)) continue;
      const from = match.index + open.length;
      const same = new RegExp(`<(/?)${tag}(?=[\\s/>])[^>]*>`, "g");
      same.lastIndex = from;
      let depth = 1;
      let close;
      while (depth && (close = same.exec(html))) depth += close[1] ? -1 : 1;
      assert.ok(close, `<${tag} id="${el.id}"> sin cierre`);
      el.innerHTML = html.slice(from, close.index);
      tags.lastIndex = close.index;
    }
  }

  dom.blurHidden = () => {
    if (dom.focused && dom.focused.hidden) dom.focused = null;
  };
  dom.root = (id) => {
    const el = new El(id);
    byId.set(id, el);
    return el;
  };
  return dom;
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

const EVENT = { id: "e1", title: "Fiesta de Primavera", location: "Club", date: "2030-01-01T20:00:00Z" };

/**
 * Carga common.js y un panel ("adminGt" u "organizadorGt") con sesión iniciada, reloj y
 * temporizadores controlados, y la API simulada.
 *
 * `routes`: { "MÉTODO /ruta": respuesta | función(pedido) }. Respuesta: { status, body, blob,
 * network, badBlob } o una promesa de eso. `fetch` reemplaza la API simulada (servidor real).
 */
function openPanel(panel, { routes = {}, fetch: realFetch, origin = "http://localhost", event = EVENT } = {}) {
  const dom = createDom();
  ["msg", "view", "nav"].forEach(dom.root);
  const calls = [];
  const downloads = [];
  const revoked = [];
  const blobs = [];
  const stored = [];
  const logged = [];
  const prompts = [];
  const timers = new Map();
  let now = 0;
  let timerId = 0;

  const log = (...args) => logged.push(args.join(" "));
  const api = {
    "GET /events/e1": { body: { success: true, event } },
    "GET /events": { body: { success: true, events: [] } },
    "GET /organizer/events": { body: { success: true, events: [event] } },
    ...routes,
  };

  const simulated = async (url, opts) => {
    const full = String(url).replace(`${origin}/api`, "");
    const method = opts.method || "GET";
    const call = {
      method, url: full, key: `${method} ${full}`, headers: opts.headers || {},
      body: opts.body === undefined ? undefined : JSON.parse(opts.body),
    };
    calls.push(call);
    let out = api[call.key] || api[`${method} ${full.split("?")[0]}`] ||
      { status: 404, body: { success: false, message: `sin ruta ${call.key}` } };
    if (typeof out === "function") out = out(call);
    out = await out;
    if (out.network) throw new TypeError("fetch failed");
    const status = out.status || 200;
    return {
      ok: status < 400,
      status,
      json: async () => {
        if (out.body === undefined) throw new SyntaxError("sin JSON");
        return out.body;
      },
      blob: async () => {
        if (out.badBlob) throw new TypeError("terminated");
        return out.blob ?? "BLOB";
      },
    };
  };

  const ctx = {
    document: {
      getElementById: (id) => dom.byId.get(id) || null,
      querySelectorAll: () => [],
      createElement: () => ({
        click() { downloads.push({ href: this.href, download: this.download }); },
      }),
    },
    localStorage: { getItem: () => null, setItem: (k, v) => stored.push(`${k}=${v}`), removeItem() {} },
    location: { origin, hash: "", pathname: `/${panel}/`, search: "" },
    history: { pushState: () => assert.fail("no se toca el historial"), replaceState: () => assert.fail("no se toca el historial") },
    console: { log, info: log, warn: log, error: log, debug: log },
    scrollTo() {},
    confirm: () => true,
    prompt: (text) => { prompts.push(text); return ctx.__answer; },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: {
      createObjectURL: (blob) => { blobs.push(blob); return `blob:${blobs.length}`; },
      revokeObjectURL: (url) => revoked.push(url),
    },
    setTimeout: (fn, ms = 0) => { timers.set(++timerId, { fn, at: now + ms }); return timerId; },
    clearTimeout: (id) => { timers.delete(id); },
    __answer: "Devolución de prueba",
    __now: new Date(2030, 0, 1, 23, 14).getTime(),
  };
  ctx.fetch = realFetch
    ? (url, opts = {}) => {
        const full = String(url).replace(`${origin}/api`, "");
        const method = opts.method || "GET";
        calls.push({ method, url: full, key: `${method} ${full}`, headers: opts.headers || {},
          body: opts.body === undefined ? undefined : JSON.parse(opts.body) });
        return realFetch(url, opts);
      }
    : (url, opts = {}) => simulated(url, opts);
  ctx.window = ctx;
  vm.createContext(ctx);
  const run = (code, filename) => vm.runInContext(code, ctx, { filename });
  // Reloj fijo: `new Date()` sin argumentos devuelve __now
  run("{ const Real = Date; Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(globalThis.__now); } }; }");
  run(read("common.js"), "common.js");
  for (const m of read(`${panel}/index.html`).matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    run(m[1], `${panel}/index.html`);
  }
  // Sin sesión guardada, el go('events') del final solo dibujó el login: no pidió nada
  ctx.__session = { token: "tok-secreto", user: { name: "Persona", role: panel === "adminGt" ? "admin" : "organizer" } };
  run("session = __session");
  if (panel === "organizadorGt") {
    ctx.__events = [event];
    run("myEvents = __events");
  }

  const el = (id) => {
    const found = dom.byId.get(id);
    assert.ok(found, `no existe #${id}`);
    return found;
  };
  const dispatch = (target, type, ev = {}) => (target.listeners[type] || []).map((fn) => fn(ev));

  const env = {
    ctx, run, dom, calls, downloads, revoked, blobs, stored, logged, prompts, el,
    has: (id) => dom.byId.has(id),
    html: (id) => el(id).innerHTML,
    text: (id) => el(id).textContent,
    focused: () => (dom.focused ? dom.focused.id : null),
    count: (key) => calls.filter((c) => c.key === key).length,
    keys: () => calls.map((c) => c.key),
    open: (eventId = "e1") => run(`viewBuyers(${JSON.stringify(eventId)})`),
    async click(id) {
      const target = el(id);
      assert.ok(!target.hidden, `#${id} está oculto: no se puede tocar`);
      if (target.disabled || target.inert) return;
      target.focus();
      dispatch(target, "click");
      await flush();
    },
    // Escribir en el buscador: reemplaza el texto y dispara `input`
    async type(value) {
      const target = el("bSearch");
      target.focus();
      target.value = value;
      dispatch(target, "input");
      await flush();
    },
    async submit() {
      let prevented = false;
      dispatch(el("bForm"), "submit", { preventDefault: () => { prevented = true; } });
      assert.ok(prevented, "el envío del formulario se cancela");
      await flush();
    },
    async filter(value) {
      const target = el("bFilter");
      target.focus();
      target.value = value;
      dispatch(target, "change");
      await flush();
    },
    // Avanzar el reloj de los temporizadores
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = end;
      await flush();
    },
    // Anular desde la fila: lo que hace su onclick
    async voidRow(purchaseId, eventId = "e1") {
      const button = { dataset: { name: "Ana" }, disabled: false };
      ctx.__button = button;
      await run(`voidPurchaseTickets(${JSON.stringify(eventId)}, ${JSON.stringify(purchaseId)}, __button)`);
      await flush();
      return button;
    },
  };
  return env;
}

module.exports = { openPanel, createDom, flush, deferred, read, EVENT, FRONT };
