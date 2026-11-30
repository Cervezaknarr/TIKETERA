const { Resend } = require("resend");
const QRCode = require("qrcode");
const {
  NOT_INCLUDED,
  PASS_COLOR,
  PASS_QR_COLOR,
  parkingNotes,
  doorPriceNotice,
} = require("./parking");

// El envío queda inactivo hasta que se configure RESEND_API_KEY
const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

// Aviso único al cargar el módulo: el servidor sigue funcionando sin envío de emails
if (!resend && process.env.NODE_ENV === "production") {
  console.warn(
    "AVISO: RESEND_API_KEY no está configurada; en producción no se enviarán emails con las entradas"
  );
}

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );

/**
 * Link a la página donde el comprador ve sus entradas
 * @param {string} accessToken - Token privado de la compra
 */
const ticketsUrl = (accessToken) =>
  `${process.env.FRONTEND_URL || "http://localhost:5500"}/#/entradas/${accessToken}`;

// QR como imágenes inline (cid:): Gmail y otros bloquean imágenes en base64
const qrFile = async (code, filename, contentId, color) => ({
  filename,
  content: await QRCode.toBuffer(code, { width: 300, margin: 2, ...(color ? { color } : {}) }),
  contentId,
});

// Hora de Argentina en 24 horas explícitas: el es-AR de Node escribe las 18:47 como "06:47"
const eventDate = (event) =>
  `${new Date(event.date).toLocaleString("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })} hs`;

// Email de las entradas. `passes`: si la compra además tiene estacionamiento (va en otro email)
const ticketsEmail = async ({ purchase, event, tickets, passes }) => {
  const ticketsHtml = tickets
    .map(
      (ticket, i) => `
      <div style="border:1px solid #e4e6ee;border-radius:12px;padding:16px;margin:12px 0;text-align:center">
        <p style="margin:0 0 8px;color:#6b7080">Entrada ${i + 1} de ${tickets.length}${ticket.lotName ? ` · ${esc(ticket.lotName)}` : ""}</p>
        <img src="cid:qr-${i + 1}" width="220" height="220" alt="QR ${esc(ticket.code)}">
        <p style="font-family:monospace;font-size:22px;letter-spacing:2px;margin:8px 0 0"><b>${esc(ticket.code)}</b></p>
      </div>`
    )
    .join("");
  // Con estacionamiento, el resumen guardado en la compra lo mezcla: se usan los lotes de las entradas
  const lots = passes.length
    ? [...new Set(tickets.map((ticket) => ticket.lotName).filter(Boolean))].join(", ")
    : purchase.lotName;

  return {
    subject: `Tus entradas para ${event.title}`,
    html: `
      <div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#1c1e26">
        <h2>¡Hola ${esc(purchase.buyerName)}!</h2>
        <p>Estas son tus entradas${lots ? ` (${esc(lots)})` : ""} para <b>${esc(event.title)}</b>.</p>
        <p style="color:#6b7080">📅 ${esc(eventDate(event))}<br>📍 ${esc(event.location)}</p>
        <p>Cada QR es para una persona. Si alguien no puede escanearlo, el staff puede ingresar el código a mano.</p>
        ${passes.length ? "<p><b>Tu estacionamiento te llega en un email aparte.</b></p>" : ""}
        ${ticketsHtml}
        <p><a href="${ticketsUrl(purchase.accessToken)}">Ver tus entradas en la web</a></p>
      </div>`,
    attachments: await Promise.all(
      tickets.map((ticket, i) => qrFile(ticket.code, `entrada-${i + 1}.png`, `qr-${i + 1}`))
    ),
  };
};

// Email del estacionamiento: otro asunto, otros colores y sus aclaraciones, para que no se
// confunda con una entrada. Tablas y estilos en línea, que es lo que respetan los correos
const parkingEmail = async ({ purchase, event, tickets, passes }) => {
  const passesHtml = passes
    .map(
      (pass, i) => `
      <div style="border:2px dashed ${PASS_COLOR};border-radius:14px;padding:16px;margin:16px 0;text-align:center">
        <p style="margin:0 0 8px;color:#6b7080">Vehículo ${i + 1} de ${passes.length} · ${esc(pass.lotName)}</p>
        <img src="cid:parking-${i + 1}" width="220" height="220" alt="QR de estacionamiento ${esc(pass.code)}">
        <p style="font-family:monospace;font-size:20px;letter-spacing:2px;margin:6px 0 14px"><b>${esc(pass.code)}</b></p>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto"><tr><td style="border:3px solid #1c1e26;border-radius:8px;padding:6px 22px;text-align:center">
          <span style="display:block;font-size:11px;letter-spacing:3px;color:#6b7080">PATENTE</span>
          <span style="font-family:monospace;font-size:26px;font-weight:bold;letter-spacing:3px">${esc(pass.plate)}</span>
        </td></tr></table>
        <p style="margin:12px 0 0">Titular: <b>${esc(pass.holderName)}</b></p>
      </div>`
    )
    .join("");
  // El precio en puerta va destacado arriba, no entre las aclaraciones
  const door = doorPriceNotice(event.parkingDoorPrice);
  const notes = parkingNotes(null)
    .map((note) => `<li style="margin:0 0 6px">${esc(note)}</li>`)
    .join("");

  return {
    subject: `🅿️ Estacionamiento para ${event.title} (no incluye la entrada)`,
    html: `
      <div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#1c1e26;background:#ffffff">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PASS_COLOR};border-radius:16px 16px 0 0"><tr>
          <td width="68" style="padding:16px 0 16px 16px"><div style="width:52px;height:52px;line-height:52px;border-radius:10px;background:#ffffff;color:${PASS_COLOR};font-size:34px;font-weight:bold;text-align:center">P</div></td>
          <td style="padding:16px;color:#ffffff"><span style="display:block;font-size:20px;font-weight:bold;letter-spacing:2px">ESTACIONAMIENTO</span><span style="font-size:14px">${esc(event.title)}</span></td>
        </tr></table>
        <div style="border:2px solid ${PASS_COLOR};border-top:0;border-radius:0 0 16px 16px;padding:18px">
          <p style="margin:0 0 12px;background:#fff1de;border-radius:10px;padding:12px;text-align:center;font-size:17px"><b>⚠️ ${esc(NOT_INCLUDED)}</b><br><span style="font-size:14px">Cada persona necesita su propia entrada.</span></p>
          ${door ? `<p style="margin:0 0 12px;border:2px solid ${PASS_COLOR};border-radius:10px;padding:12px;text-align:center;font-size:16px"><b>${esc(door)}</b></p>` : ""}
          <p>¡Hola ${esc(purchase.buyerName)}! ${passes.length === 1 ? "Este es tu comprobante" : "Estos son tus comprobantes"} de estacionamiento.</p>
          <p style="color:#6b7080">📅 ${esc(eventDate(event))}<br>📍 ${esc(event.location)}</p>
          ${passesHtml}
          <p style="margin:16px 0 8px"><b>Antes de ir</b></p>
          <ul style="margin:0;padding-left:20px">${notes}</ul>
          ${tickets.length ? "<p><b>Tus entradas te llegan en un email aparte.</b></p>" : ""}
          <p><a href="${ticketsUrl(purchase.accessToken)}" style="color:${PASS_COLOR}">Ver tu estacionamiento en la web</a></p>
        </div>
      </div>`,
    attachments: await Promise.all(
      passes.map((pass, i) =>
        qrFile(pass.code, `estacionamiento-${i + 1}.png`, `parking-${i + 1}`, PASS_QR_COLOR)
      )
    ),
  };
};

/**
 * Los emails de una compra: uno con las entradas y otro, aparte, con el estacionamiento
 * @param {{ purchase: object, event: object, tickets: object[], passes?: object[] }} data
 * @returns {Promise<Array<{subject: string, html: string, attachments: object[]}>>}
 */
const buildEmails = async ({ purchase, event, tickets, passes = [] }) => {
  const data = { purchase, event, tickets, passes };
  const emails = [];
  if (tickets.length || !passes.length) emails.push(await ticketsEmail(data));
  if (passes.length) emails.push(await parkingEmail(data));
  return emails;
};

/**
 * Enviar al comprador los QR y códigos de sus entradas y estacionamientos
 * @param {{ purchase: object, event: object, tickets: object[], passes?: object[] }} data
 * @returns {Promise<boolean>} true si se envió, false si el envío está inactivo
 */
const sendTicketsEmail = async (data) => {
  const { purchase } = data;
  if (!resend) {
    if (process.env.NODE_ENV === "production") {
      // En producción nunca se escribe el email ni el link (lleva el accessToken)
      console.error(`EMAIL NO ENVIADO: falta RESEND_API_KEY (compra ${purchase.id})`);
    } else {
      // Desarrollo y tests: el link sale por consola para poder probar sin Resend
      console.log(
        `[email inactivo] Entradas de ${purchase.buyerEmail}: ${ticketsUrl(purchase.accessToken)}`
      );
    }
    return false;
  }

  // De a uno: si falla el segundo, «Enviar mail» vuelve a mandar los dos
  for (const email of await buildEmails(data)) {
    const { error } = await resend.emails.send({
      from: process.env.RESEND_FROM,
      to: purchase.buyerEmail,
      ...email,
    });
    if (error) throw new Error(`Resend: ${error.message}`);
  }
  return true;
};

module.exports = { sendTicketsEmail, buildEmails, ticketsUrl };
