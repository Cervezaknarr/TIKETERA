/**
 * Ver qué informa Mercado Pago sobre la comisión, las cuotas y los impuestos de UN pago real.
 * Solo lee (GET a la API de Mercado Pago): no toca la base ni cambia nada.
 *
 * Uso (desde backend/, en PowerShell):
 *   $env:MP_ACCESS_TOKEN = "<access token de la cuenta>"
 *   node scripts/mpPaymentPeek.js <número de operación>
 *   Remove-Item Env:MP_ACCESS_TOKEN
 *
 * El número de operación está en Mercado Pago > Actividad > el pago.
 * No muestra datos del comprador (nombre, email, documento, tarjeta): solo montos y cargos.
 */
const { mercadoPagoBreakdown } = require("../utils/feeBreakdown");

// Sin process.exit: en Windows cortar con un fetch recién cerrado hace fallar a Node
class StopError extends Error {}
const fail = (message) => {
  throw new StopError(message);
};

const main = async () => {
  const id = process.argv[2];
  if (!id || !/^\d{1,20}$/.test(id)) fail("Uso: node scripts/mpPaymentPeek.js <número de operación (solo dígitos)>");
  const token = process.env.MP_ACCESS_TOKEN;
  if (!token) fail("Falta la variable MP_ACCESS_TOKEN con el access token de la cuenta de Mercado Pago");

  const res = await fetch(`https://api.mercadopago.com/v1/payments/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const payment = await res.json().catch(() => ({}));
  if (!res.ok) fail(`Mercado Pago respondió ${res.status}: ${payment.message || "sin detalle"}`);

  // Solo los campos de montos y cargos (nada del comprador)
  const pick = {
    id: payment.id,
    status: payment.status,
    status_detail: payment.status_detail,
    date_approved: payment.date_approved,
    money_release_date: payment.money_release_date,
    money_release_schema: payment.money_release_schema,
    currency_id: payment.currency_id,
    transaction_amount: payment.transaction_amount,
    payment_method_id: payment.payment_method_id,
    payment_type_id: payment.payment_type_id,
    installments: payment.installments,
    taxes_amount: payment.taxes_amount,
    fee_details: payment.fee_details,
    charges_details: (payment.charges_details || []).map(({ id: _id, client_id, ...c }) => c),
    transaction_details: payment.transaction_details && {
      net_received_amount: payment.transaction_details.net_received_amount,
      total_paid_amount: payment.transaction_details.total_paid_amount,
      installment_amount: payment.transaction_details.installment_amount,
      overpaid_amount: payment.transaction_details.overpaid_amount,
    },
    taxes: payment.taxes,
  };

  console.log("=== Lo que informa Mercado Pago (sin datos del comprador) ===");
  console.log(JSON.stringify(pick, null, 2));
  console.log("\n=== Cómo lo mostraría el panel ===");
  console.log(JSON.stringify(mercadoPagoBreakdown(payment), null, 2));
};

main().catch((error) => {
  console.error(error instanceof StopError ? error.message : `Error: ${error.message}`);
  process.exitCode = 2;
});
