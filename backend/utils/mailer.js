const { Resend } = require("resend");
const QRCode = require("qrcode");
const { NOT_INCLUDED, doorPriceNotice } = require("./parking");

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

/**
 * Enviar al comprador un email con el QR y el código de cada entrada y estacionamiento
 * @param {{ purchase: object, event: object, tickets: object[], passes?: object[] }} data
 * @returns {Promise<boolean>} true si se envió, false si el envío está inactivo
 */
const sendTicketsEmail = async ({ purchase, event, tickets, passes = [] }) => {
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

  // QR como imágenes inline (cid:): Gmail y otros bloquean imágenes en base64
  const qrFile = async (code, filename, contentId) => ({
    filename,
    content: await QRCode.toBuffer(code, { width: 300, margin: 2 }),
    contentId,
  });
  const attachments = await Promise.all([
    ...tickets.map((ticket, i) => qrFile(ticket.code, `entrada-${i + 1}.png`, `qr-${i + 1}`)),
    ...passes.map((pass, i) =>
      qrFile(pass.code, `estacionamiento-${i + 1}.png`, `parking-${i + 1}`)
    ),
  ]);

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

  const notice = [NOT_INCLUDED, doorPriceNotice(event.parkingDoorPrice)].filter(Boolean).join(" ");
  // Borde y título distintos: no tiene que confundirse con una entrada
  const parkingHtml = passes
    .map(
      (pass, i) => `
      <div style="border:3px dashed #1c1e26;border-radius:12px;padding:16px;margin:12px 0;text-align:center">
        <p style="margin:0;font-size:20px;letter-spacing:2px"><b>ESTACIONAMIENTO</b></p>
        <p style="margin:4px 0 8px;color:#6b7080">${i + 1} de ${passes.length} · ${esc(pass.lotName)}</p>
        <img src="cid:parking-${i + 1}" width="220" height="220" alt="QR ${esc(pass.code)}">
        <p style="font-family:monospace;font-size:22px;letter-spacing:2px;margin:8px 0"><b>${esc(pass.code)}</b></p>
        <p style="margin:0">${esc(pass.holderName)}<br>Patente <b>${esc(pass.plate)}</b></p>
        <p style="margin:8px 0 0"><b>${esc(notice)}</b></p>
      </div>`
    )
    .join("");
  const onlyParking = passes.length > 0 && tickets.length === 0;
  const what = onlyParking ? "tu estacionamiento" : "tus entradas";

  const date = new Date(event.date).toLocaleString("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
  });

  const { error } = await resend.emails.send({
    from: process.env.RESEND_FROM,
    to: purchase.buyerEmail,
    subject: onlyParking ? `Tu estacionamiento para ${event.title}` : `Tus entradas para ${event.title}`,
    html: `
      <div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;color:#1c1e26">
        <h2>¡Hola ${esc(purchase.buyerName)}!</h2>
        <p>${onlyParking ? "Este es tu estacionamiento" : `Estas son tus entradas${purchase.lotName ? ` (${esc(purchase.lotName)})` : ""}`} para <b>${esc(event.title)}</b>.</p>
        <p style="color:#6b7080">📅 ${esc(date)}<br>📍 ${esc(event.location)}</p>
        ${tickets.length ? "<p>Cada QR es para una persona. Si alguien no puede escanearlo, el staff puede ingresar el código a mano.</p>" : ""}
        ${ticketsHtml}
        ${parkingHtml}
        <p><a href="${ticketsUrl(purchase.accessToken)}">Ver ${what} en la web</a></p>
      </div>`,
    attachments,
  });

  if (error) throw new Error(`Resend: ${error.message}`);
  return true;
};

module.exports = { sendTicketsEmail, ticketsUrl };
