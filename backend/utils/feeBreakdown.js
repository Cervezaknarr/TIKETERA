// Desglose de un pago de Mercado Pago: comisión, cuotas, impuestos y neto. Funciones puras,
// sin base de datos (las usan la pasarela, utils/paymentFees.js y scripts/mpPaymentPeek.js)

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const cents = (n) => Math.round(Number(n || 0) * 100);
const sumOf = (list) => round2(list.reduce((s, x) => s + Number(x.amount || 0), 0));

// Provincia al final del nombre ("...-buenos_aires") -> "Buenos Aires"
const provinceOf = (n) => {
  const m = /-([a-z_]+)$/.exec(n);
  if (!m) return null;
  return m[1].split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
};

// Nombre de un impuesto de Mercado Pago en castellano. Ejemplo real:
// "tax_withholding_sirtac_noinsc-buenos_aires" -> "Ingresos Brutos (SIRTAC · no inscripto · Buenos Aires)".
// La condición y la provincia importan: a un no inscripto le retienen la alícuota más alta
const taxLabel = (name) => {
  const n = String(name || "").toLowerCase();
  const regime = n.includes("sircreb") ? "SIRCREB" : n.includes("sirtac") ? "SIRTAC" : null;
  if (regime || /iibb|ingresos_brutos|gross_income/.test(n)) {
    const extra = [regime, /noinsc|no_insc/.test(n) ? "no inscripto" : null, provinceOf(n)].filter(Boolean);
    return extra.length ? `Ingresos Brutos (${extra.join(" · ")})` : "Ingresos Brutos";
  }
  if (/ganancias|income_tax/.test(n)) return "Ganancias";
  if (/\biva\b|_iva|iva_|vat/.test(n)) return "IVA";
  return "Otro impuesto";
};

/**
 * Desglose de un pago de Mercado Pago (respuesta de GET /v1/payments/:id). Lo que no
 * se puede atribuir a la comisión, las cuotas o un impuesto con nombre queda como
 * «Otros descuentos», así la suma siempre cierra con el neto que informa Mercado Pago
 * @returns {object|null} null si el pago no está aprobado o no trae información de cobro
 */
const mercadoPagoBreakdown = (payment) => {
  if (!payment || payment.status !== "approved") return null;
  const gross = Number(payment.transaction_amount);
  if (!Number.isFinite(gross)) return null;

  // Solo lo que paga el vendedor (fee_payer "collector"); el interés de cuotas que paga
  // el comprador no sale de la venta
  const sellerFees = (payment.fee_details || []).filter((f) => f && f.fee_payer === "collector");
  const gatewayFee = sumOf(sellerFees.filter((f) => f.type !== "financing_fee"));
  const financingFee = sumOf(sellerFees.filter((f) => f.type === "financing_fee"));

  // Impuestos retenidos al vendedor
  let taxes = (payment.charges_details || [])
    .filter((c) => c && c.type === "tax" && (!c.accounts || c.accounts.from === "collector"))
    .map((c) => {
      const amounts = c.amounts || {};
      return {
        label: taxLabel(c.name),
        name: String(c.name || "").slice(0, 80),
        amount: round2(Number(amounts.original || 0) - Number(amounts.refunded || 0)),
      };
    })
    .filter((t) => t.amount > 0);

  const netRaw = payment.transaction_details && payment.transaction_details.net_received_amount;
  const net = netRaw !== null && netRaw !== undefined && Number.isFinite(Number(netRaw)) ? round2(netRaw) : null;
  // Sin comisión, impuestos ni neto informados no hay nada que mostrar
  if (net === null && !sellerFees.length && !taxes.length) return null;

  const details = [];
  if (gatewayFee > 0) details.push({ label: "Comisión de Mercado Pago", name: "mercadopago_fee", amount: gatewayFee });
  if (financingFee > 0) details.push({ label: "Costo de cuotas", name: "financing_fee", amount: financingFee });

  if (net !== null) {
    const deducted = cents(gross) - cents(net);
    const known = cents(gatewayFee) + cents(financingFee);
    // Si los impuestos con nombre no cierran con el neto (por ejemplo, vienen repetidos),
    // se usa la diferencia sin detalle
    if (known + cents(sumOf(taxes)) > deducted) taxes = [];
    const other = deducted - known - cents(sumOf(taxes));
    details.push(...taxes);
    if (other > 0) details.push({ label: "Otros descuentos", name: "unexplained", amount: other / 100 });
  } else {
    details.push(...taxes);
  }

  const taxTotal = sumOf(details.filter((d) => d.name !== "mercadopago_fee" && d.name !== "financing_fee"));
  const method = [payment.payment_method_id, payment.payment_type_id].filter(Boolean).join(" ");
  return {
    paymentId: payment.id !== undefined && payment.id !== null ? String(payment.id) : null,
    grossAmount: round2(gross),
    gatewayFee,
    financingFee,
    taxes: taxTotal,
    netAmount: net,
    details,
    paymentMethod: method ? method.slice(0, 40) : null,
    installments: Number.isInteger(payment.installments) ? payment.installments : null,
    moneyReleaseDate: payment.money_release_date ? new Date(payment.money_release_date) : null,
  };
};

module.exports = { mercadoPagoBreakdown, taxLabel, round2, cents };
