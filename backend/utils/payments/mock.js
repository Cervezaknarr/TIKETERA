const { v4: uuidv4 } = require("uuid");
const { taxLabel } = require("../feeBreakdown");

// Pasarela simulada para desarrollo: el "pago" lo aprueba el propio frontend
// llamando al webhook. Nunca debe usarse en producción
const assertNotProduction = () => {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "PAYMENT_PROVIDER=mock no está permitido en producción: configurá una pasarela real"
    );
  }
};

module.exports = {
  name: "mock",

  async createPayment() {
    assertNotProduction();
    // Sin checkoutUrl: el frontend simula la aprobación del pago
    return { gatewayId: `mock_${uuidv4()}`, checkoutUrl: null };
  },

  async resolveWebhook(req) {
    assertNotProduction();
    const { paymentGatewayId, status } = req.body;
    if (!paymentGatewayId || !["approved", "rejected", "pending", "refunded"].includes(status)) {
      return null;
    }
    // accountId null explícito: el mock no usa cuentas (el controlador falla cerrado si falta la clave)
    return { gatewayId: paymentGatewayId, status, accountId: null };
  },

  // Detalle de cobro simulado (para probar el panel en local), con las tasas de un pago real
  // de Buenos Aires: 6,60 % + IVA de comisión y 3 % de SIRTAC como no inscripto
  async fetchPayment(purchase) {
    assertNotProduction();
    const gross = Number(purchase.totalPrice);
    if (!(gross > 0)) return null;
    const r = (n) => Math.round(n * 100) / 100;
    const fee = r(gross * 0.066 * 1.21);
    const iibb = r(gross * 0.03);
    const iibbName = "tax_withholding_sirtac_noinsc-buenos_aires";
    return {
      paymentId: null,
      grossAmount: r(gross),
      gatewayFee: fee,
      financingFee: 0,
      taxes: iibb,
      netAmount: r(gross - fee - iibb),
      details: [
        { label: "Comisión de Mercado Pago", name: "mercadopago_fee", amount: fee },
        { label: taxLabel(iibbName), name: iibbName, amount: iibb },
      ],
      // Medio de pago repartido según la compra, para ver el cuadro por medio de pago en local
      paymentMethod: ["account_money account_money", "visa credit_card", "debvisa debit_card"][
        String(purchase.id).charCodeAt(0) % 3
      ],
      installments: 1,
      moneyReleaseDate: null,
    };
  },
};
