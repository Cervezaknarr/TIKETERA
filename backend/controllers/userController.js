const { UniqueConstraintError, ValidationError } = require("sequelize");
const User = require("../models/User");
const Event = require("../models/Event");
const StaffEvent = require("../models/StaffEvent");
const { audit } = require("../utils/audit");
const {
  assignmentsByUser,
  accessByEvent,
  parseEventIds,
  parseEventAccess,
  setAssignments,
} = require("../utils/staffEvents");

const MIN_PASSWORD_LENGTH = 8;

/**
 * Formato de usuario que se devuelve (nunca la contraseña)
 */
// `eventIds`: eventos asignados (solo staff; el organizador tiene los suyos en Event.organizerId)
// `eventAccess`: { eventId: "door"|"parking"|"both" } de esos eventos
const serializeUser = (user, eventIds, eventAccess) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  eventIds: user.role === "staff" ? eventIds || [] : undefined,
  eventAccess: user.role === "staff" ? eventAccess || {} : undefined,
  createdAt: user.createdAt,
});

// Roles que el admin gestiona desde el panel: staff general u organizador de eventos
const CREATABLE_ROLES = ["staff", "organizer"];

/**
 * Buscar un usuario staff u organizador por id. Los admin no se modifican desde la
 * API: así un admin no puede borrar o cambiar la contraseña de otro
 * @returns {Promise<User|null>}
 */
const findStaff = (id) => User.findOne({ where: { id, role: CREATABLE_ROLES } });

const validatePassword = (password) =>
  typeof password === "string" && password.length >= MIN_PASSWORD_LENGTH;

/**
 * @desc    Listar el personal (staff, organizadores y admins)
 * @route   GET /api/users
 * @access  Admin
 */
const getUsers = async (req, res) => {
  try {
    const users = await User.findAll({
      where: { role: ["staff", "organizer", "admin"] },
      order: [
        ["role", "ASC"],
        ["name", "ASC"],
      ],
    });
    const staffIds = users.filter((u) => u.role === "staff").map((u) => u.id);
    const assigned = await assignmentsByUser(staffIds);
    const access = await accessByEvent(staffIds);
    res.json({
      success: true,
      users: users.map((u) => serializeUser(u, assigned[u.id], access[u.id])),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      success: false,
      message: "Error al obtener los usuarios",
      error: process.env.NODE_ENV === "development" ? error.message : undefined,
    });
  }
};

/**
 * @desc    Crear un usuario staff (control de acceso) u organizador de eventos
 * @route   POST /api/users
 * @access  Admin
 * @body    { name, email, password, role?: "organizer", eventIds, eventAccess? }  (sin rol, o con otro, se
 *          crea staff). El staff exige `eventIds`: los eventos donde trabaja (uno o varios);
 *          no hay staff general. El organizador recibe sus eventos desde el formulario del evento
 */
const createStaffUser = async (req, res) => {
  try {
    const { name, email, password } = req.body;
    // Solo "organizer" se respeta; cualquier otro valor (incluido "admin") crea un staff
    const role = req.body.role === "organizer" ? "organizer" : "staff";

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Nombre, email y contraseña son obligatorios",
      });
    }

    if (!validatePassword(password)) {
      return res.status(400).json({
        success: false,
        message: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`,
      });
    }

    let eventIds = [];
    let access = {};
    if (role === "staff") {
      const parsed = await parseEventIds(req.body.eventIds);
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      eventIds = parsed.ids;
      const parsedAccess = parseEventAccess(req.body.eventAccess, eventIds);
      if (parsedAccess.error) return res.status(400).json({ success: false, message: parsedAccess.error });
      access = parsedAccess.access;
    }

    const user = await User.create({
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      password,
      role,
    });
    if (role === "staff") await setAssignments(user.id, eventIds, access);
    await audit(req, {
      action: "USER_CREATE",
      entityType: "User",
      entityId: user.id,
      details: {
        role,
        ...(role === "staff" ? { eventIds } : {}),
        ...(Object.keys(access).length ? { eventAccess: access } : {}),
      },
    });

    const saved = (await accessByEvent([user.id]))[user.id];
    res.status(201).json({ success: true, user: serializeUser(user, eventIds, saved) });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      return res.status(400).json({
        success: false,
        message: "Ya existe un usuario con ese email",
      });
    }
    if (error instanceof ValidationError) {
      return res.status(400).json({
        success: false,
        message: "El email no es válido",
      });
    }
    console.error(error);
    res.status(500).json({
      success: false,
      message: "Error al crear el usuario",
      error: process.env.NODE_ENV === "development" ? error.message : undefined,
    });
  }
};

/**
 * @desc    Modificar un usuario staff u organizador (nombre, contraseña y, en el staff,
 *          los eventos donde trabaja)
 * @route   PUT /api/users/:id
 * @access  Admin
 * @body    { name?, password?, eventIds?, eventAccess? }
 */
const updateStaffUser = async (req, res) => {
  try {
    const user = await findStaff(req.params.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Usuario staff no encontrado",
      });
    }

    const { name, password } = req.body;

    if (password !== undefined && !validatePassword(password)) {
      return res.status(400).json({
        success: false,
        message: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`,
      });
    }

    let eventIds;
    if (req.body.eventIds !== undefined && user.role === "staff") {
      const parsed = await parseEventIds(req.body.eventIds);
      if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
      eventIds = parsed.ids;
    }

    let access = {};
    if (req.body.eventAccess !== undefined && user.role === "staff") {
      const ids = eventIds || (await assignmentsByUser([user.id]))[user.id] || [];
      const parsedAccess = parseEventAccess(req.body.eventAccess, ids);
      if (parsedAccess.error) return res.status(400).json({ success: false, message: parsedAccess.error });
      access = parsedAccess.access;
    }

    const details = {};
    if (name && String(name).trim() !== user.name) details.name = { from: user.name, to: String(name).trim() };
    if (password) details.passwordChanged = true;
    if (eventIds) {
      const before = (await assignmentsByUser([user.id]))[user.id] || [];
      const same = before.length === eventIds.length && eventIds.every((id) => before.includes(id));
      if (!same) details.eventIds = { from: before, to: eventIds };
    }
    if (Object.keys(access).length) {
      const before = (await accessByEvent([user.id]))[user.id] || {};
      const changed = Object.entries(access).filter(([id, value]) => (before[id] || "door") !== value);
      if (changed.length) details.eventAccess = Object.fromEntries(changed);
    }
    // Hoy la API no cambia el rol; si algún día lo hace, registrarlo aquí como { role: {from, to} }

    if (name) user.name = String(name).trim();
    if (password) user.password = password; // Se hashea en el hook beforeUpdate
    await user.save();
    if (!eventIds && user.role === "staff") {
      const current = (await assignmentsByUser([user.id]))[user.id] || [];
      if (Object.keys(access).length) await setAssignments(user.id, current, access);
      eventIds = current;
    } else if (eventIds) {
      await setAssignments(user.id, eventIds, access);
    }
    await audit(req, { action: "USER_UPDATE", entityType: "User", entityId: user.id, details });
    const saved = (await accessByEvent([user.id]))[user.id];

    res.json({ success: true, user: serializeUser(user, eventIds, saved) });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      success: false,
      message: "Error al modificar el usuario",
      error: process.env.NODE_ENV === "development" ? error.message : undefined,
    });
  }
};

/**
 * @desc    Borrar un usuario staff. Su sesión deja de funcionar en el acto
 *          (el middleware busca al usuario en cada request)
 * @route   DELETE /api/users/:id
 * @access  Admin
 */
const deleteStaffUser = async (req, res) => {
  try {
    const user = await findStaff(req.params.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Usuario staff no encontrado",
      });
    }

    // Un organizador borrado deja sus eventos sin organizador (los maneja el admin)
    if (user.role === "organizer") {
      await Event.update({ organizerId: null }, { where: { organizerId: user.id } });
    }

    // Los escaneos guardan staffUserId como dato de auditoría, sin clave
    // foránea, así que el historial de ingresos no se pierde
    await StaffEvent.destroy({ where: { userId: user.id } });
    await user.destroy();
    await audit(req, { action: "USER_DELETE", entityType: "User", entityId: user.id, details: { role: user.role } });

    res.json({ success: true, message: "Usuario eliminado" });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      success: false,
      message: "Error al eliminar el usuario",
      error: process.env.NODE_ENV === "development" ? error.message : undefined,
    });
  }
};

module.exports = {
  MIN_PASSWORD_LENGTH,
  getUsers,
  createStaffUser,
  updateStaffUser,
  deleteStaffUser,
};
