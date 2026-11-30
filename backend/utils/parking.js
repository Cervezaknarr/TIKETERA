/**
 * Estacionamiento (PLAN.md > EC-2 a EC-5). Un lote `parking` tiene precio y cupo como uno de
 * entradas, pero nunca genera un `Ticket`: emite un `ParkingPass`, así el escáner de la puerta
 * no lo encuentra. Funciones puras, sin base de datos
 */
const KINDS = ["ticket", "parking"];
const PASS_STATUSES = ["pending", "valid", "used", "void"];
const ACCESS = ["door", "parking", "both"];

/** ¿Es de estacionamiento un lote o una línea de compra? Sin `kind` (datos viejos) es entrada */
const isParking = (row) => Boolean(row) && row.kind === "parking";

const maxParkingPerPurchase = () => Number(process.env.MAX_PARKING_PER_PURCHASE) || 10;

/** Patente en mayúsculas, sin espacios, guiones ni puntos. null si no son 5 a 10 letras o números */
const normalizePlate = (value) => {
  if (typeof value !== "string" || value.length > 20) return null;
  const plate = value.toUpperCase().replace(/[\s.\-]/g, "");
  return /^[A-Z0-9]{5,10}$/.test(plate) ? plate : null;
};

/** Nombre y apellido: dos palabras como mínimo, hasta 100 caracteres. null si no cumple */
const parseHolderName = (value) => {
  if (typeof value !== "string" || value.includes("\0")) return null;
  const name = value.normalize("NFC").trim().replace(/\s+/g, " ");
  return name.length <= 100 && name.split(" ").length >= 2 ? name : null;
};

const NAME_ERROR = "Ingresá nombre y apellido para cada estacionamiento (hasta 100 caracteres)";
const PLATE_ERROR = "Ingresá la patente de cada vehículo (de 5 a 10 letras o números)";

/**
 * Validar la lista `parking` del checkout: un elemento por vehículo
 * @returns {{ error: string } | { vehicles: Array<{lotId, holderName, plate}> }}
 */
const parseVehicles = (list) => {
  const vehicles = [];
  for (const item of list) {
    if (!item || typeof item.lotId !== "string" || !item.lotId) {
      return { error: "Elegí el estacionamiento" };
    }
    const holderName = parseHolderName(item.holderName);
    if (!holderName) return { error: NAME_ERROR };
    const plate = normalizePlate(item.plate);
    if (!plate) return { error: PLATE_ERROR };
    vehicles.push({ lotId: item.lotId, holderName, plate });
  }
  return { vehicles };
};

/**
 * Precio informativo del estacionamiento en puerta. undefined = no tocar; null o "" = quitarlo
 * @returns {{ error: string } | { parkingDoorPrice: ?number }}
 */
const parseDoorPrice = (value) => {
  if (value === undefined) return {};
  if (value === null || value === "") return { parkingDoorPrice: null };
  const price = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  const rounded = Math.round(price * 100) / 100;
  if (!Number.isFinite(price) || rounded <= 0 || rounded > 99999999) {
    return { error: "El precio del estacionamiento en puerta tiene que ser un número mayor a 0" };
  }
  return { parkingDoorPrice: rounded };
};

const NOT_INCLUDED = "No incluye la entrada al evento.";

/** Segunda frase de la leyenda; vacía si el evento no cargó el precio en puerta */
const doorPriceNotice = (price) =>
  price == null || !(Number(price) > 0)
    ? ""
    : `Sin reserva previa, el estacionamiento en puerta sale $${Number(price).toLocaleString("es-AR")}, ` +
      "sujeto a disponibilidad de lugar.";

// El comprobante de estacionamiento se distingue de una entrada: naranja (como el modo del
// escáner) y QR marrón oscuro, que conserva contraste de sobra sobre blanco para leerse
const PASS_COLOR = "#a85b00";
const PASS_QR_COLOR = { dark: "#5c2e00ff", light: "#ffffffff" };

/** Aclaraciones del comprobante, para el email y «mis entradas» (además de NOT_INCLUDED) */
const parkingNotes = (doorPrice) =>
  [
    "Mostrá este QR en el ingreso al estacionamiento. No sirve en la puerta del evento.",
    "Vale para un vehículo y un solo ingreso: no lo compartas.",
    "Si vas en otro auto, no hay problema: el comprobante está a nombre del titular.",
    "Si no podés mostrar el QR, el personal puede buscarte por apellido o patente.",
    doorPriceNotice(doorPrice),
  ].filter(Boolean);

module.exports = {
  PASS_COLOR,
  PASS_QR_COLOR,
  parkingNotes,
  KINDS,
  PASS_STATUSES,
  ACCESS,
  NOT_INCLUDED,
  NAME_ERROR,
  PLATE_ERROR,
  isParking,
  maxParkingPerPurchase,
  normalizePlate,
  parseHolderName,
  parseVehicles,
  parseDoorPrice,
  doorPriceNotice,
};
