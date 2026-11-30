const express = require("express");
const router = express.Router();
const {
  syncCheckin,
  getCheckinStats,
  getMyEvents,
} = require("../controllers/checkinController");
const { syncParking, getParkingStats, searchParking } = require("../controllers/parkingCheckinController");
const { protect, staff, scanAccess } = require("../middleware/authMiddleware");

const door = scanAccess("door");
const parking = scanAccess("parking");
// Nombres y patentes: no se guardan en caché
const noStore = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

// Rutas del control de acceso (staff o admin)
// Eventos donde puede escanear quien consulta (el selector del escáner)
router.get("/my-events", protect, staff, getMyEvents);
router.post("/events/:eventId/sync", protect, staff, door, syncCheckin);
router.get("/events/:eventId/stats", protect, staff, door, getCheckinStats);
router.post("/events/:eventId/parking/sync", noStore, protect, staff, parking, syncParking);
router.get("/events/:eventId/parking/stats", noStore, protect, staff, parking, getParkingStats);
router.post("/events/:eventId/parking/search", noStore, protect, staff, parking, searchParking);

module.exports = router;
