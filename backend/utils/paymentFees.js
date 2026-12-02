// Lo que la pasarela descuenta de cada pago (comisión, cuotas, impuestos) y lo que le
// queda al vendedor. Solo informa: nunca cambia una compra ni los totalizadores.
// El cálculo del desglose está en utils/feeBreakdown.js (sin base de datos)
const { Op } = require("sequelize");
const PaymentFee = require("../models/PaymentFee");
const Purchase = require("../models/Purchase");
const PaymentAccount = require("../models/PaymentAccount");
const { getProvider } = require("./payments");
const { mercadoPagoBreakdown, taxLabel, cents } = require("./feeBreakdown");

/**
 * Guardar (o actualizar) el desglose de una compra
 */
const savePaymentFee = async (purchase, breakdown, provider) => {
  if (!breakdown) return null;
  const data = { ...breakdown, purchaseId: purchase.id, eventId: purchase.eventId, provider };
  const existing = await PaymentFee.findOne({ where: { purchaseId: purchase.id } });
  if (existing) return existing.update(data);
  return PaymentFee.create(data);
};

/**
 * Registrar el desglose de un pago recién aprobado. Nunca lanza: si falla, el pago ya
 * quedó confirmado y el detalle se puede traer después desde el panel
 */
const recordPaymentFee = async (purchase, breakdown) => {
  try {
    const provider = getProvider();
    let data = breakdown;
    if (!data && typeof provider.fetchPayment === "function") data = await provider.fetchPayment(purchase);
    await savePaymentFee(purchase, data, provider.name);
  } catch (error) {
    console.error(`No se pudo guardar el detalle de cobro de la compra ${purchase.id}: ${error.message}`);
  }
};

// Tipo de medio de pago de lo guardado ("visa credit_card" -> "credit_card"; sin dato -> "other")
const METHOD_TYPES = ["account_money", "credit_card", "debit_card", "prepaid_card", "ticket", "bank_transfer", "atm", "digital_currency", "digital_wallet"];
const methodType = (paymentMethod) => {
  const last = String(paymentMethod || "").trim().split(/\s+/).pop();
  return METHOD_TYPES.includes(last) ? last : "other";
};

// Compras pagas que pasaron por la pasarela (sin cortesías ni compras en 0)
const paidWhere = (eventId) => ({
  eventId,
  status: "completed",
  courtesy: { [Op.not]: true },
  totalPrice: { [Op.gt]: 0 },
});

/**
 * Totales de lo cobrado por la pasarela en un evento (solo compras pagas).
 * `activeAccountId`: la cuenta activa del evento, para marcarla en el desglose por cuenta
 */
const eventFeeSummary = async (eventId, { activeAccountId = null } = {}) => {
  const paid = await Purchase.count({ where: paidWhere(eventId) });
  const fees = await PaymentFee.findAll({
    where: { eventId },
    include: [{ model: Purchase, attributes: ["paymentAccountId"], where: { status: "completed" } }],
    attributes: ["grossAmount", "gatewayFee", "financingFee", "taxes", "netAmount", "details", "paymentMethod"],
  });

  let gross = 0, gatewayFee = 0, financingFee = 0, taxes = 0, net = 0, withoutNet = 0;
  const byLabel = new Map();
  const byMethod = new Map();
  // Por cuenta de Mercado Pago con la que se cobró (null = token general, compras anteriores
  // a las cuentas por evento)
  const byAccount = new Map();
  for (const f of fees) {
    const accountId = (f.Purchase && f.Purchase.paymentAccountId) || null;
    const a = byAccount.get(accountId) || {
      accountId, payments: 0, gross: 0, deducted: 0, net: 0, withoutNet: 0, gatewayFee: 0, financingFee: 0, taxes: new Map(),
    };
    a.payments += 1;
    a.gross += cents(f.grossAmount);
    a.deducted += cents(f.gatewayFee) + cents(f.financingFee) + cents(f.taxes);
    a.gatewayFee += cents(f.gatewayFee);
    a.financingFee += cents(f.financingFee);
    // Cada impuesto por su nombre (p. ej. «Ingresos Brutos (SIRTAC · no inscripto · Buenos Aires)»)
    for (const d of Array.isArray(f.details) ? f.details : []) {
      if (d.name === "mercadopago_fee" || d.name === "financing_fee") continue;
      a.taxes.set(d.label, (a.taxes.get(d.label) || 0) + cents(d.amount));
    }
    if (f.netAmount === null) a.withoutNet += 1;
    else a.net += cents(f.netAmount);
    byAccount.set(accountId, a);
    const type = methodType(f.paymentMethod);
    const m = byMethod.get(type) || { type, payments: 0, gross: 0, deducted: 0 };
    m.payments += 1;
    m.gross += cents(f.grossAmount);
    m.deducted += cents(f.gatewayFee) + cents(f.financingFee) + cents(f.taxes);
    byMethod.set(type, m);
    gross += cents(f.grossAmount);
    gatewayFee += cents(f.gatewayFee);
    financingFee += cents(f.financingFee);
    taxes += cents(f.taxes);
    if (f.netAmount === null) withoutNet += 1;
    else net += cents(f.netAmount);
    for (const d of Array.isArray(f.details) ? f.details : []) {
      if (d.name === "mercadopago_fee" || d.name === "financing_fee") continue;
      byLabel.set(d.label, (byLabel.get(d.label) || 0) + cents(d.amount));
    }
  }
  const pesos = (c) => c / 100;
  // Nombre y últimos caracteres del token de cada cuenta (nunca el token)
  const ids = [...byAccount.keys()].filter(Boolean);
  const accounts = new Map(
    (ids.length ? await PaymentAccount.findAll({ where: { id: ids }, attributes: ["id", "name", "tokenHint"] }) : [])
      .map((acc) => [acc.id, acc])
  );
  return {
    paidPurchases: paid,
    withDetail: fees.length,
    missing: Math.max(0, paid - fees.length),
    gross: pesos(gross),
    gatewayFee: pesos(gatewayFee),
    financingFee: pesos(financingFee),
    taxes: pesos(taxes),
    net: pesos(net),
    withoutNet,
    taxBreakdown: [...byLabel].map(([label, c]) => ({ label, amount: pesos(c) })).sort((a, b) => b.amount - a.amount),
    // Por medio de pago: cantidad, cobrado y descontado (comisión, cuotas e impuestos)
    byMethod: [...byMethod.values()]
      .map((m) => ({ type: m.type, payments: m.payments, gross: pesos(m.gross), deducted: pesos(m.deducted) }))
      .sort((a, b) => b.gross - a.gross),
    // Por cuenta de cobro. kind: "account" (cargada en la web), "general" (token de las variables
    // de entorno) o "deleted" (la compra apunta a una cuenta que ya no existe)
    byAccount: [...byAccount.values()]
      .map((a) => {
        const acc = a.accountId ? accounts.get(a.accountId) : null;
        return {
          accountId: a.accountId,
          kind: !a.accountId ? "general" : acc ? "account" : "deleted",
          name: acc ? acc.name : null,
          tokenHint: acc ? acc.tokenHint : null,
          active: !!a.accountId && a.accountId === activeAccountId,
          payments: a.payments,
          gross: pesos(a.gross),
          deducted: pesos(a.deducted),
          // El descuento por concepto: comisión, cuotas y cada impuesto
          gatewayFee: pesos(a.gatewayFee),
          financingFee: pesos(a.financingFee),
          taxes: [...a.taxes].map(([label, c]) => ({ label, amount: pesos(c) })).sort((x, y) => y.amount - x.amount),
          net: pesos(a.net),
          withoutNet: a.withoutNet,
        };
      })
      .sort((a, b) => b.active - a.active || b.gross - a.gross),
    // Porcentaje que se llevaron comisión, cuotas e impuestos sobre lo cobrado
    deductedPercent: gross ? Math.round(((gatewayFee + financingFee + taxes) / gross) * 10000) / 100 : null,
  };
};

const SYNC_BATCH = 25;

/**
 * Traer de la pasarela el detalle de las compras pagas que todavía no lo tienen
 * (por ejemplo, las anteriores a esta función). De a SYNC_BATCH por llamada.
 * `skip`: cuántas de las que faltan saltear (las que el panel ya consultó en esta
 * pasada sin resultado), así una compra que la pasarela no encuentra no frena al resto
 * @returns {Promise<{ updated: number, notFound: number, failed: number, remaining: number }>}
 *   remaining: las que siguen sin detalle después de las salteadas y las de esta tanda
 */
const syncEventFees = async (eventId, { skip = 0 } = {}) => {
  const provider = getProvider();
  if (typeof provider.fetchPayment !== "function") {
    return { updated: 0, notFound: 0, failed: 0, remaining: 0, unsupported: true };
  }
  const pending = await Purchase.findAll({
    where: paidWhere(eventId),
    include: [{ model: PaymentFee, as: "fee", attributes: ["id"], required: false }],
    order: [["createdAt", "ASC"], ["id", "ASC"]],
  });
  const missing = pending.filter((p) => !p.fee).slice(skip);
  const batch = missing.slice(0, SYNC_BATCH);
  let updated = 0, notFound = 0, failed = 0;
  for (const purchase of batch) {
    try {
      const data = await provider.fetchPayment(purchase);
      if (data) {
        await savePaymentFee(purchase, data, provider.name);
        updated += 1;
      } else notFound += 1;
    } catch (error) {
      failed += 1;
      console.error(`No se pudo traer el detalle de cobro de la compra ${purchase.id}: ${error.message}`);
    }
  }
  return { updated, notFound, failed, remaining: missing.length - batch.length };
};

module.exports = { mercadoPagoBreakdown, recordPaymentFee, savePaymentFee, eventFeeSummary, syncEventFees, taxLabel };
