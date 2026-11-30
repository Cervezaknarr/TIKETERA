// Control de acceso del estacionamiento (PLAN.md > EC-4). Solo en línea: el dispositivo nunca
// descarga la lista completa de vehículos
const { Op, QueryTypes, UniqueConstraintError } = require("sequelize");
const Purchase = require("../models/Purchase");
const Ticket = require("../models/Ticket");
const ParkingPass = require("../models/ParkingPass");
const ParkingScan = require("../models/ParkingScan");
const { sequelize } = require("../config/database");
const { normalizeTicketCode } = require("../utils/ticketCode");
const { auditBulk } = require("../utils/audit");
const { recordParkingUse } = require("../utils/salesTotals");
const { escapeLike, lowered } = require("../utils/buyersQuery");

const MAX_SCANS_PER_SYNC = 50;
const MIN_SEARCH_LENGTH = 3;
const MAX_SEARCH_RESULTS = 20;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Un pase "pending" no está pago: para el escáner no existe
const present = (pass) =>
  pass && pass.status !== "pending"
    ? {
        code: pass.code,
        status: pass.status,
        holderName: pass.holderName,
        plate: pass.plate,
        lotName: pass.lotName,
        usedAt: pass.usedAt,
      }
    : null;

// Datos personales: en el log solo la operación, el evento y el tipo de error
const fail = (res, action, eventId, error, message) => {
  console.error(`Error al ${action} del evento ${eventId}: ${error.name}`);
  res.status(500).json({ success: false, message });
};

/** Registrar un escaneo de estacionamiento. Idempotente por id, como el de la puerta */
const applyParkingScan = async ({ scan, eventId, deviceId, staffUserId }) => {
  const replay = async (saved) => {
    // Un escaneo de otro evento no se devuelve ni se toca
    if (saved.eventId !== eventId) return { result: "invalid", pass: null, code: null };
    const pass = saved.passId ? await ParkingPass.findByPk(saved.passId) : null;
    return { result: saved.result, pass, code: saved.code, replayed: true };
  };

  const existing = await ParkingScan.findByPk(scan.id);
  if (existing) return replay(existing);

  const code = normalizeTicketCode(scan.code);
  const scannedAt = new Date(Math.min(new Date(scan.scannedAt).getTime(), Date.now()));

  try {
    return await sequelize.transaction(async (transaction) => {
      const pass = code
        ? await ParkingPass.findOne({ where: { code, eventId }, transaction })
        : null;

      let result;
      if (!pass || pass.status === "pending") {
        result = "invalid";
      } else if (pass.status === "void") {
        result = "void";
      } else {
        // Update condicional: solo una request puede pasarlo de "valid" a "used"
        const [affected] = await ParkingPass.update(
          { status: "used", usedAt: scannedAt, usedByDevice: deviceId },
          { where: { id: pass.id, status: "valid" }, transaction }
        );
        result = affected === 1 ? "admitted" : "duplicate";
        await pass.reload({ transaction });
        // Si no se admitió porque se anuló recién, informarlo como anulado
        if (result === "duplicate" && pass.status === "void") result = "void";
      }

      await ParkingScan.create(
        {
          id: scan.id,
          eventId,
          passId: pass ? pass.id : null,
          code: code || String(scan.code).slice(0, 64),
          deviceId,
          staffUserId,
          scannedAt,
          result,
        },
        { transaction }
      );

      // Último paso: los totalizadores
      if (result === "admitted") {
        const purchase = await Purchase.findByPk(pass.purchaseId, {
          attributes: ["id", "eventId", "status", "courtesy"],
          transaction,
        });
        await recordParkingUse(pass, purchase, transaction);
      }

      return { result, pass, code };
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      const saved = await ParkingScan.findByPk(scan.id);
      if (saved) return replay(saved);
    }
    throw error;
  }
};

/**
 * @desc    Validar códigos de estacionamiento (QR o marca manual desde la búsqueda)
 * @route   POST /api/checkin/events/:eventId/parking/sync
 * @access  Staff con acceso al estacionamiento / organizador / admin
 * @body    { deviceId, scans: [{ id, code, scannedAt }] }
 */
const syncParking = async (req, res) => {
  const event = req.managedEvent;
  try {
    const { deviceId, scans = [] } = req.body;
    if (!deviceId || typeof deviceId !== "string" || deviceId.length > 64) {
      return res.status(400).json({ success: false, message: "deviceId es requerido (hasta 64 caracteres)" });
    }
    if (!Array.isArray(scans) || scans.length > MAX_SCANS_PER_SYNC) {
      return res.status(400).json({
        success: false,
        message: `scans debe ser una lista de hasta ${MAX_SCANS_PER_SYNC} elementos`,
      });
    }
    const invalid = scans.some(
      (scan) =>
        !scan ||
        !UUID_REGEX.test(scan.id) ||
        typeof scan.code !== "string" ||
        isNaN(new Date(scan.scannedAt).getTime())
    );
    if (invalid) {
      return res.status(400).json({
        success: false,
        message: "Cada escaneo debe tener id (UUID), code y scannedAt",
      });
    }
    if (event.status === "cancelled") {
      return res.status(400).json({ success: false, message: "El evento está cancelado" });
    }

    const results = [];
    const auditEntries = [];
    for (const scan of scans) {
      const { result, pass, code, replayed } = await applyParkingScan({
        scan,
        eventId: event.id,
        deviceId,
        staffUserId: req.user.id,
      });
      // ¿Es una entrada? No se toca: solo se avisa que se escaneó en el modo equivocado
      const isTicket =
        result === "invalid" && code && !pass
          ? (await Ticket.count({ where: { code, eventId: event.id } })) > 0
          : false;
      if (!replayed) {
        auditEntries.push({
          action: result === "admitted" ? "CHECKIN_PARKING_OK" : "CHECKIN_PARKING_REJECTED",
          entityType: "ParkingPass",
          entityId: pass ? pass.id : null,
          eventId: event.id,
          result: result === "admitted" ? "success" : result === "invalid" ? "failure" : "denied",
          details: { scanId: scan.id, scanResult: result, deviceId: deviceId.slice(0, 64) },
        });
      }
      results.push({
        id: scan.id,
        result,
        ...(isTicket ? { reason: "ticket" } : {}),
        pass: present(pass),
      });
    }
    await auditBulk(req, auditEntries);
    res.json({ success: true, results });
  } catch (error) {
    fail(res, "validar estacionamientos", event.id, error, "Error al validar el estacionamiento");
  }
};

/**
 * @desc    Reservados, ingresados y por ingresar
 * @route   GET /api/checkin/events/:eventId/parking/stats
 */
const getParkingStats = async (req, res) => {
  const eventId = req.managedEvent.id;
  try {
    const counts = await ParkingPass.count({ where: { eventId }, group: ["status"] });
    const byStatus = { valid: 0, used: 0, void: 0 };
    for (const row of counts) if (row.status in byStatus) byStatus[row.status] = row.count;
    const rejectedScans = await ParkingScan.count({
      where: { eventId, result: { [Op.ne]: "admitted" } },
    });
    res.json({
      success: true,
      stats: {
        total: byStatus.valid + byStatus.used,
        admitted: byStatus.used,
        pending: byStatus.valid,
        void: byStatus.void,
        rejectedScans,
      },
    });
  } catch (error) {
    fail(res, "contar estacionamientos", eventId, error, "Error al obtener las estadísticas");
  }
};

/**
 * @desc    Buscar un estacionamiento pago por apellido, nombre o patente (conductor sin QR).
 *          Va por POST para que el texto no quede en la URL
 * @route   POST /api/checkin/events/:eventId/parking/search
 * @body    { q }  de 3 a 100 caracteres
 */
const searchParking = async (req, res) => {
  const eventId = req.managedEvent.id;
  try {
    const q = typeof req.body.q === "string" ? req.body.q.normalize("NFC").trim().toLowerCase() : "";
    if (q.length < MIN_SEARCH_LENGTH || q.length > 100 || q.includes("\0")) {
      return res.status(400).json({
        success: false,
        message: `Escribí entre ${MIN_SEARCH_LENGTH} y 100 caracteres del apellido o la patente`,
      });
    }
    const bind = [eventId, `%${escapeLike(q)}%`];
    const conditions = [`${lowered('"p"."holderName"')} LIKE $2 ESCAPE '!'`];
    // La patente solo se compara si lo escrito, sin espacios ni guiones, puede ser parte de una
    const compact = q.replace(/[\s.\-]/g, "");
    if (compact.length >= MIN_SEARCH_LENGTH && /^[a-z0-9]+$/.test(compact)) {
      bind.push(`%${compact}%`);
      conditions.push(`lower("p"."plate") LIKE $${bind.length} ESCAPE '!'`);
    }
    const rows = await sequelize.query(
      `SELECT "p"."id" AS "id" FROM "ParkingPasses" AS "p" ` +
        `WHERE "p"."eventId" = $1 AND "p"."status" <> 'pending' AND (${conditions.join(" OR ")}) ` +
        `ORDER BY "p"."holderName", "p"."plate", "p"."id" LIMIT ${MAX_SEARCH_RESULTS}`,
      { bind, type: QueryTypes.SELECT }
    );
    const passes = rows.length
      ? await ParkingPass.findAll({
          where: { id: rows.map((r) => r.id), eventId },
          order: [["holderName", "ASC"], ["plate", "ASC"], ["id", "ASC"]],
        })
      : [];
    res.json({ success: true, passes: passes.map(present) });
  } catch (error) {
    fail(res, "buscar estacionamientos", eventId, error, "Error al buscar el estacionamiento");
  }
};

module.exports = { syncParking, getParkingStats, searchParking };
