const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();
const { sequelize, testConnection } = require('./config/database');
const { startExpirationSweep } = require('./utils/purchases');
const { migrateEventsToLots } = require('./utils/migrateLots');
const { checkoutLimiter, authLimiter } = require('./middleware/rateLimit');
const { ensureAdmin } = require('./utils/admin');
const { backfillSlugs } = require('./utils/slug');
const Event = require('./models/Event');
const AuditLog = require('./models/AuditLog');
require('./models/SalesTotal'); // Registrar el modelo antes del sync para que cree su tabla
require('./models/PaymentFee'); // Ídem: detalle de comisiones e impuestos de cada pago
const { migrateStaffEvents } = require('./utils/staffEvents');
const { initSalesTotals, startSalesTotalsRecheck } = require('./utils/salesTotals');

// Importar rutas
const authRoutes = require("./routes/authRoutes");
const eventRoutes = require("./routes/eventRoutes");
const purchaseRoutes = require("./routes/purchaseRoutes");
const checkinRoutes = require("./routes/checkinRoutes");
const userRoutes = require("./routes/userRoutes");
const paymentAccountRoutes = require("./routes/paymentAccountRoutes");
const courtesyRoutes = require("./routes/courtesyRoutes");
const organizerRoutes = require("./routes/organizerRoutes");
const auditRoutes = require("./routes/auditRoutes");

// Inicializar Express
const app = express();

// Middlewares
// Detrás del proxy del host (Render) la IP real del cliente viene en
// X-Forwarded-For. Sin esto, los límites por IP verían a todos como una sola IP.
// TRUST_PROXY = cantidad de proxies delante del servidor (0 para desactivarlo)
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy !== undefined) app.set("trust proxy", Number(trustProxy));
else if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);

// Cabeceras de seguridad. El frontend usa scripts y onclick en línea, por eso
// necesita 'unsafe-inline'; igual se limita a dónde puede conectarse o enviar datos
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        // La portada puede ser una URL externa; blob: es la vista previa al subirla
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        frameSrc: ["https://www.google.com"], // Mapa de la página del evento
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    // Sin subdominios: el aviso no debe alcanzar a un dominio propio futuro
    strictTransportSecurity: { includeSubDomains: false },
  })
);

// El frontend se sirve desde este mismo servidor, así que en producción no hace
// falta CORS. Se habilita solo si CORS_ORIGIN lista orígenes (separados por coma)
// o fuera de producción, para abrir el frontend desde otro puerto
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN.split(",").map((o) => o.trim()) }));
} else if (process.env.NODE_ENV !== "production") {
  app.use(cors());
}
app.use(express.json({ limit: "2mb" })); // Parsear solicitudes con JSON (la portada viaja como data URL)
app.use(express.urlencoded({ extended: true })); // Parsear solicitudes con formularios

// Middleware para registrar solicitudes (útil para desarrollo)
if (process.env.NODE_ENV !== "production") {
  app.use((req, res, next) => {
    // Solo la ruta: la query string puede traer datos personales
    console.log(`${req.method} ${req.path}`);
    next();
  });
}

// Configurar rutas
// Límites por IP. El webhook de pago NO se limita: llega desde la pasarela
app.use("/api/auth", authLimiter(), authRoutes);
app.use("/api/events", eventRoutes);
app.use("/api/purchases/checkout", checkoutLimiter());
app.use("/api/purchases", purchaseRoutes);
app.use("/api/checkin", checkinRoutes);
app.use("/api/users", userRoutes);
app.use("/api/payment-accounts", paymentAccountRoutes);
app.use("/api/courtesies", courtesyRoutes);
app.use("/api/organizer", organizerRoutes);
app.use("/api/audit", auditRoutes);

// Health check (lo usa el host para saber si el servidor está vivo)
app.get("/health", async (req, res) => {
  try {
    // Comprueba la base con un tope de 2 s; no expone entorno ni versión
    await Promise.race([
      sequelize.query("SELECT 1"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000).unref()),
    ]);
    res.json({ status: "ok" });
  } catch (error) {
    res.status(503).json({ status: "degraded" });
  }
});

// Frontend estático: la navegación es por hash (#/...), no hace falta fallback.
// Tres sitios: / (visitantes: comprar y ver entradas), /staffGt (escáner) y /adminGt
// Cada evento tiene su URL pública /e/<slug>, que abre directo su compra
// Los sitios del personal no se indexan (buscadores): se pide no listarlos ni seguir sus links.
// No se usa robots.txt a propósito: listaría las direcciones que se quieren discretas
app.use(/^\/(adminGt|organizadorGt|staffGt)(\/|$)/i,(req, res, next) => {
  res.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
  next();
});
app.get("/e/:slug", (req, res) => {
  res.sendFile(path.join(__dirname, "..", "frontend", "index.html"));
});
app.use(express.static(path.join(__dirname, "..", "frontend")));

// Middleware para manejar rutas no encontradas
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Recurso no encontrado",
  });
});

// Middleware para manejar errores generales
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    success: false,
    message: "Error interno del servidor",
    error: process.env.NODE_ENV === "development" ? err.message : undefined,
  });
});

// Puerto
const PORT = process.env.PORT || 5000;

// Iniciar servidor
const startServer = async () => {
  const startedAt = new Date();
  try {
    // Verificar la conexión a la base de datos
    await testConnection();

    // Sincronizar modelos con la base de datos. `alter` modifica las tablas
    // existentes para que coincidan con los modelos: es lo que crea los lotes en una
    // base vieja, pero en Postgres repetirlo en cada arranque es riesgoso (puede
    // duplicar índices). Tras desplegar un cambio de modelos, poné
    // DB_SYNC_ALTER=false para que los reinicios solo creen las tablas faltantes
    await sequelize.sync({ alter: process.env.DB_SYNC_ALTER !== "false" });
    console.log("Base de datos sincronizada correctamente");

    // Trigger append-only de AuditLog (solo Postgres; idempotente, va después del sync)
    await AuditLog.ensureAppendOnlyTrigger();

    // Eventos anteriores a los lotes: pasan a tener un lote "General"
    const migrated = await migrateEventsToLots();
    if (migrated) console.log(`Eventos migrados a lotes: ${migrated}`);

    // Eventos anteriores a las URLs propias: reciben su slug
    const slugged = await backfillSlugs(Event);
    if (slugged) console.log(`Eventos con slug nuevo: ${slugged}`);

    // Staff creado por un organizador (User.eventId) pasa a la tabla de asignaciones
    const staffMigrated = await migrateStaffEvents();
    if (staffMigrated) console.log(`Staff migrado a asignaciones por evento: ${staffMigrated}`);

    // Totalizadores de ventas de los eventos que todavía no los tienen. Antes de atender:
    // si falla, el servicio no arranca
    const totalized = await initSalesTotals();
    if (totalized) console.log(`Totalizadores de ventas construidos: ${totalized} evento(s)`);

    // Crear el primer admin si está configurado ADMIN_EMAIL
    await ensureAdmin();

    // Iniciar servidor
    app.listen(PORT, () => {
      console.log(`Servidor corriendo en puerto ${PORT}`);
    });

    // Devolver al evento el cupo de las compras que nunca se pagaron
    startExpirationSweep();

    // Lo que la instancia anterior haya vendido mientras arrancaba esta se corrige una vez
    startSalesTotalsRecheck(startedAt);
  } catch (error) {
    console.error("Error al iniciar el servidor:", error);
    process.exit(1);
  }
};

// Solo arrancar si se ejecuta directamente (los tests importan la app sin levantarla)
if (require.main === module) {
  startServer();
}

module.exports = app;
