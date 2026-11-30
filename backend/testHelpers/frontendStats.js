/**
 * SOLO PARA TESTS: `salesStatsFromTotals` de frontend/common.js, cargado con node:vm. Recibe el
 * cuerpo de GET /api/purchases/event/:eventId/stats y devuelve el objeto `stats` de E-4.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ctx = {
  document: { getElementById: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  location: { origin: "http://localhost" },
};
ctx.window = ctx;
vm.createContext(ctx);
const file = path.join(__dirname, "..", "..", "frontend", "common.js");
vm.runInContext(fs.readFileSync(file, "utf8"), ctx, { filename: file });
if (vm.runInContext("typeof salesStatsFromTotals", ctx) !== "function") {
  throw new Error("frontend/common.js no define salesStatsFromTotals");
}

const salesStatsFromTotals = (body) => {
  ctx.__body = JSON.stringify(body);
  // Ida y vuelta por JSON: los objetos de otro contexto de vm tienen otros prototipos
  return JSON.parse(vm.runInContext("JSON.stringify(salesStatsFromTotals(JSON.parse(__body)))", ctx));
};

module.exports = { salesStatsFromTotals };
