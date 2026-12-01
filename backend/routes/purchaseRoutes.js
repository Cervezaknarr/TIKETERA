const express = require("express");
const router = express.Router();
const {
  createCheckoutSession,
  handlePaymentWebhook,
  getSalesStatus,
  getEventPurchases,
  getEventSalesTotals,
  getEventPaymentFees,
  syncEventPaymentFees,
  listEventPurchases,
  exportEventPurchases,
  exportFilteredPurchases,
  getPurchaseTickets,
  resendPurchaseEmail,
  voidPurchaseFromPanel,
  updateParkingPass,
} = require("../controllers/purchaseController");
const { protect, eventManager } = require("../middleware/authMiddleware");
const { webhookLimiter, ticketLinkLimiter } = require("../middleware/rateLimit");

// Rutas públicas
router.get("/status", getSalesStatus);
router.post("/checkout", createCheckoutSession);
router.post("/webhook", webhookLimiter(), handlePaymentWebhook);
router.get("/tickets/:accessToken", ticketLinkLimiter(), getPurchaseTickets);

// Los datos de compradores no se guardan en caché (tampoco las respuestas de error)
const noStore = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

// Compradores de un evento: el admin o el organizador de ese evento
router.get("/event/:eventId", noStore, protect, eventManager, getEventPurchases);
router.get("/event/:eventId/stats", noStore, protect, eventManager, getEventSalesTotals);
router.post("/event/:eventId/list", noStore, protect, eventManager, listEventPurchases);
router.get("/event/:eventId/export", noStore, protect, eventManager, exportEventPurchases);
router.post("/event/:eventId/export", noStore, protect, eventManager, exportFilteredPurchases);
router.put("/event/:eventId/parking/:passId", noStore, protect, eventManager, updateParkingPass);
// Comisión, impuestos y neto de lo cobrado por la pasarela
router.get("/event/:eventId/payment-fees", noStore, protect, eventManager, getEventPaymentFees);
router.post("/event/:eventId/payment-fees/sync", noStore, protect, eventManager, syncEventPaymentFees);
router.post("/event/:eventId/:purchaseId/resend", protect, eventManager, resendPurchaseEmail);
router.post("/event/:eventId/:purchaseId/void", protect, eventManager, voidPurchaseFromPanel);

module.exports = router;
