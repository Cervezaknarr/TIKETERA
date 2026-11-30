const PaymentAccount = require("../models/PaymentAccount");
const Setting = require("../models/Setting");
const { decrypt } = require("./secrets");

const SALES_PAUSED = "salesPaused";

// Con las ventas pausadas el checkout no acepta compras nuevas; los avisos de pago
// y las entradas ya emitidas siguen funcionando
const isSalesPaused = async () => (await Setting.findByPk(SALES_PAUSED))?.value === "true";

const setSalesPaused = (paused) =>
  Setting.upsert({ key: SALES_PAUSED, value: paused ? "true" : "false" });

// Access token en claro de una cuenta, o null si no existe
const tokenOfAccount = async (id) => {
  const account = await PaymentAccount.findByPk(id);
  return account ? decrypt(account.accessToken) : null;
};

// Vencimiento del token. Mercado Pago no informa cuándo vence un access token pegado a mano:
// vale la fecha que cargue el admin o el organizador y, si no hay, se estima con la duración de
// los tokens de OAuth (180 días) contada desde que se cargó la cuenta. Es solo informativo
const TOKEN_LIFETIME_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

// "YYYY-MM-DD" en Argentina, sin importar la zona horaria del servidor
const argentinaDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Argentina/Buenos_Aires",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dayNumber = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY_MS;
const ymdOf = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/**
 * @returns {{ date: string, estimated: boolean, daysLeft: number }} daysLeft: 0 = vence hoy,
 *   negativo = ya venció
 */
const tokenExpiry = (account, now = new Date()) => {
  const date =
    account.expiresOn ||
    ymdOf(dayNumber(argentinaDate.format(new Date(account.createdAt))) + TOKEN_LIFETIME_DAYS);
  return {
    date,
    estimated: !account.expiresOn,
    daysLeft: dayNumber(date) - dayNumber(argentinaDate.format(now)),
  };
};

/**
 * Fecha de vencimiento que llega del cliente. undefined = no tocar; null o "" = quitarla
 * @returns {{ error: string } | { expiresOn?: ?string }}
 */
const parseExpiresOn = (value) => {
  if (value === undefined) return {};
  if (value === null || value === "") return { expiresOn: null };
  const valid =
    typeof value === "string" &&
    /^20[2-9]\d-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(dayNumber(value)) &&
    ymdOf(dayNumber(value)) === value; // descarta fechas como 31/02
  return valid ? { expiresOn: value } : { error: "La fecha de vencimiento no es válida" };
};

module.exports = {
  isSalesPaused,
  setSalesPaused,
  tokenOfAccount,
  tokenExpiry,
  parseExpiresOn,
  TOKEN_LIFETIME_DAYS,
};
