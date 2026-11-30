const { Op } = require("sequelize");
const Event = require("../models/Event");
const Lot = require("../models/Lot");
const Purchase = require("../models/Purchase");
const Pack = require("../models/Pack");
const { sequelize } = require("../config/database");
const { parseLotInput, withLots } = require("../utils/lots");
const { audit } = require("../utils/audit");
const PurchaseItem = require("../models/PurchaseItem");
const { isParking } = require("../utils/parking");

/**
 * Buscar el evento y verificar que el usuario logueado puede administrarlo.
 * Si no puede, responde el error y devuelve null
 */
const findManagedEvent = async (req, res) => {
  const event = await Event.findByPk(req.params.eventId);
  if (!event) {
    res.status(404).json({ success: false, message: "Evento no encontrado" });
    return null;
  }
  if (event.userId !== req.user.id && req.user.role !== "admin") {
    res.status(403).json({
      success: false,
      message: "No tienes permiso para modificar los lotes de este evento",
    });
    return null;
  }
  return event;
};

const nameTaken = async (eventId, name, exceptId) => {
  const lots = await Lot.findAll({ where: { eventId } });
  return lots.some((l) => l.id !== exceptId && l.name.toLowerCase() === name.toLowerCase());
};

const serverError = (res, error, message) => {
  console.error(error);
  res.status(500).json({
    success: false,
    message,
    error: process.env.NODE_ENV === "development" ? error.message : undefined,
  });
};

/**
 * @desc    Agregar un lote a un evento
 * @route   POST /api/events/:eventId/lots
 * @access  Private (organizador del evento)
 */
const addLot = async (req, res) => {
  try {
    const event = await findManagedEvent(req, res);
    if (!event) return;

    const { error, data } = parseLotInput(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    if (await nameTaken(event.id, data.name)) {
      return res.status(400).json({ success: false, message: "Ya existe un lote con ese nombre" });
    }

    const position = (await Lot.max("position", { where: { eventId: event.id } })) ?? -1;
    const lot = await Lot.create({
      ...data,
      eventId: event.id,
      ticketsAvailable: data.quantity,
      position: position + 1,
    });
    await audit(req, {
      action: "LOT_CREATE",
      entityType: "Lot",
      entityId: lot.id,
      eventId: event.id,
      details: {
        price: Number(lot.price),
        quantity: lot.quantity,
        ...(lot.afterPrevious ? { afterPrevious: true } : {}),
        ...(isParking(lot) ? { kind: lot.kind } : {}),
      },
    });
    res.status(201).json({ success: true, lot });
  } catch (error) {
    serverError(res, error, "Error al agregar el lote");
  }
};

/**
 * @desc    Editar un lote: nombre, precio y cantidad asignada. Mandar
 *          `soldOut: true` lo agota (la cantidad pasa a ser lo ya vendido)
 * @route   PUT /api/events/:eventId/lots/:lotId
 * @access  Private (organizador del evento)
 */
const updateLot = async (req, res) => {
  try {
    const event = await findManagedEvent(req, res);
    if (!event) return;

    const lot = await Lot.findOne({ where: { id: req.params.lotId, eventId: event.id } });
    if (!lot) return res.status(404).json({ success: false, message: "Lote no encontrado" });

    const { error, data } = parseLotInput(req.body, { partial: true });
    if (error) return res.status(400).json({ success: false, message: error });
    if (req.body.kind !== undefined && req.body.kind !== lot.kind) {
      return res.status(400).json({ success: false, message: "El tipo de un lote no se puede cambiar" });
    }
    if (isParking(lot)) delete data.afterPrevious;
    if (data.name && (await nameTaken(event.id, data.name, lot.id))) {
      return res.status(400).json({ success: false, message: "Ya existe un lote con ese nombre" });
    }

    const before = {
      name: lot.name,
      price: Number(lot.price),
      quantity: lot.quantity,
      afterPrevious: lot.afterPrevious,
    };
    await sequelize.transaction(async (transaction) => {
      // Nombre y precio solo cambian para las compras futuras
      const plain = {};
      if (data.name) plain.name = data.name;
      if (data.price !== undefined) plain.price = data.price;
      if (data.afterPrevious !== undefined) plain.afterPrevious = data.afterPrevious;
      if (Object.keys(plain).length) await lot.update(plain, { transaction });

      if (req.body.soldOut === true) {
        // Atómico: la cantidad queda en lo vendido/reservado y no queda nada a la venta
        await Lot.update(
          { quantity: sequelize.literal('"quantity" - "ticketsAvailable"'), ticketsAvailable: 0 },
          { where: { id: lot.id }, transaction }
        );
      } else if (data.quantity !== undefined) {
        // Atómico: el cupo cambia por la diferencia de lo asignado, sin pisar las
        // compras que estén entrando. No se puede asignar menos de lo ya vendido
        // o reservado (quantity es un entero validado, es seguro interpolarlo)
        const [changed] = await Lot.update(
          {
            quantity: data.quantity,
            ticketsAvailable: sequelize.literal(`"ticketsAvailable" + (${data.quantity} - "quantity")`),
          },
          {
            where: {
              id: lot.id,
              [Op.and]: sequelize.literal(`"quantity" - "ticketsAvailable" <= ${data.quantity}`),
            },
            transaction,
          }
        );
        if (changed === 0) {
          const current = await Lot.findByPk(lot.id, { transaction });
          const sold = current.quantity - current.ticketsAvailable;
          const err = new Error(
            `No se puede asignar menos de ${sold}: ya hay ${sold} entradas vendidas o reservadas en este lote`
          );
          err.status = 400;
          throw err;
        }
      }
    });

    const updated = await Lot.findByPk(lot.id);
    const details = {};
    if (updated.name !== before.name) details.name = { from: before.name, to: updated.name };
    if (Number(updated.price) !== before.price) details.price = { from: before.price, to: Number(updated.price) };
    if (updated.quantity !== before.quantity) details.quantity = { from: before.quantity, to: updated.quantity };
    if (updated.afterPrevious !== before.afterPrevious) {
      details.afterPrevious = { from: before.afterPrevious, to: updated.afterPrevious };
    }
    if (req.body.soldOut === true) details.soldOut = true;
    await audit(req, { action: "LOT_UPDATE", entityType: "Lot", entityId: lot.id, eventId: event.id, details });
    res.json({ success: true, lot: updated });
  } catch (error) {
    if (error.status === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    serverError(res, error, "Error al actualizar el lote");
  }
};

/**
 * @desc    Eliminar un lote que nunca se vendió. Si ya tiene compras, hay que
 *          agotarlo en lugar de borrarlo
 * @route   DELETE /api/events/:eventId/lots/:lotId
 * @access  Private (organizador del evento)
 */
const deleteLot = async (req, res) => {
  try {
    const event = await findManagedEvent(req, res);
    if (!event) return;

    const lot = await Lot.findOne({ where: { id: req.params.lotId, eventId: event.id } });
    if (!lot) return res.status(404).json({ success: false, message: "Lote no encontrado" });

    if (!isParking(lot) && (await Lot.count({ where: { eventId: event.id, kind: "ticket" } })) === 1) {
      return res.status(400).json({
        success: false,
        message: "El evento tiene que tener al menos un lote",
      });
    }
    // El estacionamiento mira también las líneas: en un carrito la compra no guarda el lote
    const sold =
      (await Purchase.count({ where: { lotId: lot.id } })) > 0 ||
      (isParking(lot) && (await PurchaseItem.count({ where: { lotId: lot.id } })) > 0);
    if (sold) {
      return res.status(400).json({
        success: false,
        message: "Este lote ya tiene compras: no se puede borrar, pero podés agotarlo",
      });
    }

    // Los paquetes de este lote ya no tienen sentido
    await Pack.destroy({ where: { lotId: lot.id } });
    await lot.destroy();
    await audit(req, {
      action: "LOT_DELETE",
      entityType: "Lot",
      entityId: lot.id,
      eventId: event.id,
      details: { price: Number(lot.price), quantity: lot.quantity, afterPrevious: lot.afterPrevious },
    });
    res.json({ success: true, message: "Lote eliminado" });
  } catch (error) {
    serverError(res, error, "Error al eliminar el lote");
  }
};

/**
 * @desc    Reordenar los lotes del evento (el orden de la lista es también el orden de
 *          venta de las tandas). Body: { order: [lotId, ...] } con TODOS los lotes, una vez
 * @route   PUT /api/events/:eventId/lots-order
 * @access  Private (administrador)
 */
const reorderLots = async (req, res) => {
  try {
    const event = await findManagedEvent(req, res);
    if (!event) return;

    const order = req.body && req.body.order;
    if (!Array.isArray(order) || order.some((id) => typeof id !== "string")) {
      return res.status(400).json({ success: false, message: "order tiene que ser una lista de ids de lote" });
    }
    if (new Set(order).size !== order.length) {
      return res.status(400).json({ success: false, message: "La lista tiene lotes repetidos" });
    }

    const result = await sequelize.transaction(async (transaction) => {
      // Bloquea TODOS los lotes del evento en orden de id (igual que el checkout): los UPDATE
      // siguientes pueden ir en cualquier orden sin deadlock con una compra ni con otro reorden
      const lots = await Lot.findAll({
        where: { eventId: event.id },
        order: [["id", "ASC"]],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      const ids = new Set(lots.map((l) => l.id));
      if (order.length !== lots.length || order.some((id) => !ids.has(id))) {
        return { error: "La lista tiene que incluir todos los lotes del evento, una sola vez cada uno" };
      }
      for (let i = 0; i < order.length; i++) {
        await Lot.update({ position: i }, { where: { id: order[i], eventId: event.id }, transaction });
      }
      return {};
    });
    if (result.error) return res.status(400).json({ success: false, message: result.error });

    await audit(req, {
      action: "LOT_REORDER",
      entityType: "Event",
      entityId: event.id,
      eventId: event.id,
      details: { lots: order.length },
    });
    res.json({ success: true, event: await withLots(event, { admin: true }) });
  } catch (error) {
    serverError(res, error, "Error al reordenar los lotes");
  }
};

module.exports = { addLot, updateLot, deleteLot, reorderLots, findManagedEvent };
