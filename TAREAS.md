# TAREAS — Endurecimiento SOC 2 / ISO 27001:2022

Tablero compartido. Plan, decisiones (D1..D13), matriz de trazabilidad y acciones manuales (M-xx): `PLAN.md`.

**Reglas del tablero**
- Rama `hardening-soc2-iso27001` (desde `main`). Sin push ni cambios en `prod` sin pedido explícito del usuario.
- Estados: `pendiente` → `en curso` → `hecha` (verificada por tester) → `cerrada` (revisada; si es `[SEGURIDAD]`, aprobada por el usuario).
- `[SEGURIDAD]` = toca autenticación, permisos, secretos o datos personales: el usuario la aprueba antes de cerrarla.
- `[MODELO]` = cambia el esquema de la base: respetar el orden de despliegue de `PLAN.md` §5.
- `‖` = se puede hacer en paralelo con las otras tareas `‖` de la misma ola. Dos tareas que tocan el mismo archivo no van en paralelo aunque tengan `‖` (se indica en «Dependencias»).
- Al terminar una tarea: actualizar su estado aquí y anotar el commit.
- Tests: desde `backend/`, `PURCHASE_HOLD_MINUTES= npm test`.

## Orden resumido

| Ola | Tareas | Despliegue al cerrar (lo ordena el usuario) |
|---|---|---|
| 0 Preparación | T0.01 → T0.02, T0.03 | — |
| 1 Crítico/alto | T1.01–T1.07 → **D0** → T1.08–T1.27 → T1.90–T1.93 | D0 (main + H-01 + H-04), D1 |
| 2 Media | T2.01–T2.23 → T2.90–T2.93 | D2 |
| 3 Baja | T3.01–T3.14 → T3.90–T3.93 | D3 |
| 4 Documental | T4.01–T4.13 → T4.90–T4.93 | — |

**Tareas que tocan el modelo de datos:** T1.03 (`PaymentAccount.collectorId`), T1.09 (baseline), T1.10 (índices), T1.11 (`AuditLog` nuevo), T1.14 (`User`: MFA/bloqueo), T2.11 (`PaymentAccount.webhookSecretEnc`), T3.08 (solo si hay que limpiar portadas). Todas en migraciones de Umzug desde T1.08; ninguna antes de D0.

---

## Ola 0 — Preparación

### T0.01 — Crear la rama de trabajo
- **Agente:** devops · **Hallazgos:** — · **Severidad:** — · **Dependencias:** — · **Estado:** pendiente
- **Descripción:** `git fetch`, revisar `git log main..origin/main` y `git log prod..main`; crear `hardening-soc2-iso27001` desde `main` actualizado. Anotar aquí los commits de `main` que no están en `prod` (insumo de D0).
- **Aceptación:** la rama existe en local, parte del último `main`, no se hizo push; lista de commits `prod..main` anotada en este archivo.

### T0.02 — Línea base de tests y dependencias
- **Agente:** tester · **Hallazgos:** I-07 · **Severidad:** — · **Dependencias:** T0.01 · **Estado:** pendiente
- **Descripción:** correr la suite completa y `npm audit` / `npm audit --omit=dev`; registrar resultados.
- **Aceptación:** cantidad de tests que pasan/fallan y salida resumida de `npm audit` anotadas aquí; cualquier falla previa queda identificada como preexistente.

### T0.03 — Borrar el log local con PII [SEGURIDAD]
- **Agente:** devops · **Hallazgos:** H-04 (datos locales), I-13 · **Severidad:** Alta · **Dependencias:** — ‖ · **Estado:** pendiente
- **Descripción:** borrar `/workspace/proyectos/tiketeraNew/datos-local/server.log` (contiene email y `accessToken` de prueba) **previa confirmación del usuario** (borrado irreversible). Buscar otros `*.log`/`*.sqlite` con datos fuera de git.
- **Aceptación:** el usuario confirmó; el archivo no existe; lista de otros archivos con datos encontrados (si hay) informada al usuario.

---

## Ola 1 — Crítico / alto

### T1.01 — Webhook: la cuenta sale de la compra, no de la URL [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-01, H-09 (acc inexistente) · **Severidad:** Crítica · **Dependencias:** T0.01 · **Estado:** hecho, pendiente de test T1.02
- **Descripción:** en `purchaseController.js` (webhook, ~l. 482-502) y `utils/payments/mercadopago.js` (~l. 217-219): rechazar `acc` que no exista en `PaymentAccount`; dentro de la transacción, con la compra bloqueada, exigir `String(acc ?? "") === String(purchase.paymentAccountId ?? "")` antes de cualquier rama (aprobación, aprobación tardía, devolución/anulación). Si no coincide: sin cambios, log de alerta `WEBHOOK_ACC_MISMATCH` (id de compra y de cuentas, sin email) y respuesta 200 sin efectos. Sin cambios de modelo.
- **Aceptación:** con `acc` ajeno, inexistente, presente en compra sin cuenta, o ausente en compra con cuenta, no se emiten ni anulan entradas ni cambia el estado; los flujos legítimos (cuenta del evento, cuenta general, compras viejas sin `acc`) siguen funcionando; la suite existente pasa.

### T1.02 — Tests de H-01 [SEGURIDAD]
- **Agente:** tester · **Hallazgos:** H-01 · **Severidad:** Crítica · **Dependencias:** T1.01 (los tests se pueden escribir antes y deben fallar con el código actual) · **Estado:** hecho (`backend/test/webhookAccount.test.js`, 9 casos; contra el código previo a T1.01 fallan 6 de 9 —los de ataque, acc faltante/sobrante y log—, con el arreglo pasan los 9)
- **Descripción:** nuevo `test/webhookAccount.test.js`: organizador A con cuenta propia crea un pago simulado cuyo `external_reference` es una compra del evento de B y llama al webhook con `?acc=<cuenta de A>`, con estado `approved` y con `refunded`; casos de `acc` inexistente y faltante; casos legítimos.
- **Aceptación:** los casos de ataque fallan contra el código anterior a T1.01 (comprobado y anotado) y pasan después; casos legítimos en verde.

### T1.03 — `PaymentAccount.collectorId` y verificación del cobrador [SEGURIDAD] [MODELO]
- **Agente:** dev-backend (migración revisada por dba) · **Hallazgos:** H-01 · **Severidad:** Crítica · **Dependencias:** T1.08, T1.09, T1.01 · **Estado:** pendiente
- **Descripción:** migración que agrega `collectorId` (nullable); al crear/verificar una cuenta contra `GET /users/me` guardar su `id`; en el webhook de MP exigir `payment.collector_id == account.collectorId` cuando esté cargado (si falta, log `WEBHOOK_NO_COLLECTOR` y se acepta, transición). Script o botón «Re-verificar» para completar cuentas existentes. La cuenta por defecto (`MERCADOPAGO_ACCESS_TOKEN`) obtiene su collector al arrancar.
- **Aceptación:** test: pago con `collector_id` distinto no emite entradas; cuentas nuevas guardan `collectorId`; migración con `down` probada en Postgres local.

### T1.04 — Logger estructurado con redacción; fuera PII y tokens de los logs [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-04, I-05 · **Severidad:** Alta · **Dependencias:** T0.01; en `purchaseController.js` después de T1.01 · **Estado:** hecho, pendiente de test T1.05 (parcial: ver nota)
- **Descripción:** `utils/logger.js` (JSON por línea: `ts`, `level`, `code`, `msg`, campos; helpers `maskEmail`, nunca serializa campos `token`/`accessToken`/`password`/`authorization`). Reemplazar `console.*` de `mailer.js` (l. 28-31: no loguear link ni email), del log de devoluciones (l. 496-499) y de los mensajes de pagos con códigos estables: `PAYMENT_NO_STOCK`, `PAYMENT_AMOUNT_MISMATCH`, `PURCHASE_REFUNDED`, `WEBHOOK_ACC_MISMATCH`. Con `NODE_ENV=production` y sin `RESEND_API_KEY`: log `EMAIL_DISABLED` nivel `alert` al arrancar y en cada envío omitido (decisión D10: no se cae).
- **Aceptación:** `grep` de `console.` en `backend/` (fuera de tests/scripts) sin resultados o justificados; los textos históricos de alerta siguen siendo encontrables (se mantienen en `msg`); suite en verde.
- **Nota dev-backend:** hecho solo el alcance reducido: `utils/redact.js` (`maskEmail`), `mailer.js` sin link/email en producción y aviso de arranque. No se creó `logger.js` ni códigos estables. El log de devoluciones (l. 496-499) no existe aún en `purchaseController.js`; `maskEmail` debe usarse cuando T1.01 lo agregue.

### T1.05 — Tests de logs sin PII [SEGURIDAD]
- **Agente:** tester · **Hallazgos:** H-04 · **Severidad:** Alta · **Dependencias:** T1.04 · **Estado:** pendiente
- **Descripción:** capturar stdout/stderr durante compra completa, envío sin Resend, reenvío, devolución y login fallido.
- **Aceptación:** ningún `accessToken`, link `#/entradas/<token>`, contraseña ni email completo aparece en la salida; `EMAIL_DISABLED` aparece en modo producción sin clave.

### T1.06 — Checklist de despliegue D0
- **Agente:** devops · **Hallazgos:** I-01, H-10, I-03 · **Severidad:** Alta · **Dependencias:** T0.01 ‖ · **Estado:** pendiente
- **Descripción:** `docs/operacion/despliegue.md`: pasos de D0 (export de la base, momento tranquilo sin ingreso en puerta (no hace falta pausar ventas), `DB_SYNC_ALTER` puede quedar en false (solo se crea `AuditLog`), merge a `prod` solo por orden del usuario, verificación de logs y de la migración de staff, `DB_SYNC_ALTER=false` después, asignar eventos al staff general, rollback). Incluir los cambios de esquema de `prod..main` (de T0.01).
- **Aceptación:** checklist con cada paso verificable y su responsable (usuario / agente); revisado por el usuario.

### T1.07 — Ensayo de D0 en Postgres local
- **Agente:** tester · **Hallazgos:** I-01, H-10 · **Severidad:** Alta · **Dependencias:** T1.01, T1.04, T1.06 · **Estado:** pendiente
- **Descripción:** como en `MEMORIA.md` (2026-10-23): Postgres local con SSL, base armada con el código de `prod` y datos de ejemplo; arrancar la rama con `NODE_ENV=production` y alter activo.
- **Aceptación:** arranque sin errores; enum `organizer` creado; tablas/columnas nuevas presentes; datos previos intactos; staff general migrado según lo esperado; resultado anotado aquí. **Después de esto, D0 queda a decisión del usuario.**

### T1.08 — Infraestructura de migraciones (Umzug) [MODELO]
- **Agente:** devops · **Hallazgos:** I-01, H-10 · **Severidad:** Alta · **Dependencias:** D0 desplegado (o decisión explícita del usuario de no hacerlo) · **Estado:** pendiente
- **Descripción:** agregar `umzug`; `backend/migrations/`, `backend/scripts/migrate.js`, scripts `migrate`, `migrate:down`, `migrate:status`. En `server.js`: con `NODE_ENV=production` no llamar a `sync` (si `DB_SYNC_ALTER` está definida, log de aviso de que se ignora); en test/desarrollo se mantiene `sync`. `render.yaml`: `preDeployCommand: npm run migrate`.
- **Aceptación:** `npm run migrate` sobre Postgres vacío no falla (con T1.09 crea el esquema); producción no ejecuta `sync` (test o inspección); tests en verde; `CLAUDE.md` marcado para actualizar en T1.92.

### T1.09 — Migración base y control de deriva [MODELO]
- **Agente:** dba · **Hallazgos:** I-01, H-10 · **Severidad:** Alta · **Dependencias:** T1.08 · **Estado:** pendiente
- **Descripción:** `0001-baseline`: si las tablas existen, verifica tablas y columnas esperadas (falla con mensaje claro si falta algo) y se marca aplicada; si la base está vacía, crea el esquema completo de los modelos post-D0. Script `scripts/schema-diff.js` que compara el esquema resultante de las migraciones con el de `sync` en una base limpia (lo usa CI).
- **Aceptación:** baseline aplicada sobre la base del ensayo T1.07 no cambia nada; sobre base vacía, `schema-diff` sin diferencias; `down` documentado (baseline no se revierte).

### T1.10 — Eliminar índices duplicados [MODELO]
- **Agente:** dba · **Hallazgos:** I-01 · **Severidad:** Alta · **Dependencias:** T1.09 · **Estado:** pendiente
- **Descripción:** `0002-dedupe-indices`: en Postgres, detectar índices únicos duplicados (misma tabla y columnas) en `Purchases`, `Tickets`, `Users` y demás; conservar uno y borrar el resto. Sin efecto en SQLite.
- **Aceptación:** en una base con duplicados generados por varios arranques con `alter`, queda un índice por restricción; las restricciones de unicidad siguen activas (test de inserción duplicada falla).

### T1.11 — Tabla `AuditLog` append-only [SEGURIDAD] [MODELO]
- **Agente:** dba · **Hallazgos:** H-02 · **Severidad:** Alta · **Dependencias:** T1.09 ‖ con T1.14 · **Estado:** hecho (modelo `backend/models/AuditLog.js` con hooks append-only + trigger Postgres idempotente `ensureAppendOnlyTrigger()` llamado tras el sync en `server.js`; tabla creada por `sync`, sin migración Umzug todavía; test `backend/test/auditModel.test.js`. Pendiente para T4.04: la purga de 1 año es un procedimiento manual que deshabilita el trigger `audit_log_append_only`, no está automatizada)
- **Descripción:** modelo `AuditLog` (`id`, `at`, `actorUserId`, `actorRole`, `action`, `targetType`, `targetId`, `eventId`, `ip`, `requestId`, `meta` JSON sin PII ni secretos, `result`) + migración `0003`; índices por `at`, `actorUserId`, `eventId`, `action`; en Postgres trigger que rechaza UPDATE y DELETE.
- **Aceptación:** migración ida/vuelta en Postgres local; UPDATE/DELETE fallan en Postgres; el modelo no expone métodos de actualización en el helper.

### T1.12 — Helper `audit()` e instrumentación [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-02 · **Severidad:** Alta · **Dependencias:** T1.11, T1.04; en `authController.js` después de T1.15 · **Estado:** hecho, testeado en T1.13
- **Descripción:** `utils/audit.js` que inserta en `AuditLog` (dentro de la transacción si la hay) y emite la misma línea por el logger (`code: AUDIT`). Instrumentar: login ok/fallido/bloqueado, MFA alta/baja/reset, logout; alta/baja/cambio de usuario, clave y `eventIds`; staff del organizador; cuentas de pago (alta, activación, borrado, re-verificación); pausa/reanudación de ventas (general y por evento); evento (alta, edición, estado, borrado, organizador); lotes y packs (precio, cupo, agotado, borrado); anulación manual (con autor); reenvío de mail y copia de link; anulaciones automáticas por webhook y `WEBHOOK_ACC_MISMATCH`. `GET /api/audit` solo admin, paginado y filtrable (fecha, acción, evento, actor).
- **Notas dev-backend:** `utils/audit.js` nunca lanza (AUDIT_WRITE_FAILED) y emite `{"audit":true,...}` por stdout. Ampliado: EVENT_CREATE/UPDATE/DELETE, PURCHASE_VOID_AUTO, PAYMENT_AMOUNT_MISMATCH, PAYMENT_NO_STOCK, fallos de TICKETS_RESEND; lote/pack también auditan alta y borrado. Sin instrumentar aún: MFA, logout, desbloqueo (dependen de T1.15/T1.16/T2.03); login sin estado de bloqueo; no existe re-verificación de cuenta ni endpoint de copia de link.
- **Aceptación:** cada acción listada genera exactamente un registro con autor, IP y fecha; ningún `meta` contiene email completo, token ni contraseña; un organizador recibe 403 en `/api/audit`.

### T1.13 — Tests de auditoría [SEGURIDAD]
- **Agente:** tester · **Hallazgos:** H-02 · **Severidad:** Alta · **Dependencias:** T1.12 · **Estado:** hecho
- **Descripción:** `test/audit.test.js` con una aserción por acción instrumentada y el control de acceso de `/api/audit`.
- **Aceptación:** todos los casos en verde; tabla «acción → test» anotada aquí como evidencia.
- **Evidencia (tester):** `backend/test/audit.test.js`, 40 casos en verde. Acción → test: LOGIN_OK/LOGIN_FAIL (failure, denied, email enmascarado, sin 400) → tests 1-5; USER_CREATE/UPDATE/DELETE (sin clave ni hash) → 6-8; STAFF_CREATE/UPDATE/DELETE → 9; PAYMENT_ACCOUNT_CREATE/ACTIVATE/DELETE (admin y organizador, sin token ni hint) → 10-12; SALES_PAUSE/RESUME (general y por evento) → 13-14; PURCHASE_VOID → 15-16; PURCHASE_VOID_AUTO, PAYMENT_AMOUNT_MISMATCH, WEBHOOK_ACC_MISMATCH, PAYMENT_NO_STOCK → 17-21; TICKETS_RESEND (éxito, 429, 502) → 22-23; EVENT_CREATE/UPDATE/DELETE → 24-26; LOT_*/PACK_* → 27; GET /api/audit (401/403/200, paginación, tope, filtros, fechas, 400, inyección) → 28-32; append-only → 33-34; fallo de escritura/AUDIT_WRITE_FAILED y `audit()` → 35-38; barrido final de secretos en toda la tabla → 39-40. Sin cubrir: MFA, logout, desbloqueo (no instrumentados aún) y TICKETS_RESEND 503 (mail no configurado).

### T1.14 — Columnas de `User` para MFA y bloqueo [SEGURIDAD] [MODELO]
- **Agente:** dba · **Hallazgos:** H-03 · **Severidad:** Alta · **Dependencias:** T1.09 ‖ con T1.11 · **Estado:** pendiente
- **Descripción:** migración `0004`: `mfaSecretEnc`, `mfaEnabledAt`, `mfaLastStep`, `mfaRecoveryCodes` (hashes), `failedLoginCount`, `lockedUntil`, `lastLoginAt`, `passwordChangedAt`.
- **Aceptación:** ida/vuelta en Postgres local; `schema-diff` sin diferencias; los usuarios existentes quedan con valores por defecto válidos.

### T1.15 — Política de contraseñas, bloqueo por cuenta y anti-enumeración [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-03 · **Severidad:** Alta · **Dependencias:** T1.14 · **Estado:** pendiente
- **Descripción:** `utils/passwordPolicy.js` (12 caracteres mínimo, 72 bytes máximo, lista `data/common-passwords.txt`, no contener el email) aplicado en `userController.js`, staff del organizador, cambio de clave y `utils/admin.js`. Bcrypt coste 12 con rehash al iniciar sesión. Login (`authController.js` l. 38-66): hash ficticio si el usuario no existe, **401 con el mismo mensaje** para inexistente, clave errónea, rol `user` y cuenta bloqueada. Bloqueo progresivo por cuenta (5 fallos → 15 min, se duplica hasta 24 h; se resetea al entrar); el admin puede desbloquear (`PUT /api/users/:id`, auditado).
- **Aceptación:** criterios cubiertos por T1.18; el límite por IP existente sigue funcionando.

### T1.16 — MFA TOTP para admin y organizador [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-03 · **Severidad:** Alta · **Dependencias:** T1.14, T1.15 · **Estado:** pendiente
- **Descripción:** `utils/totp.js` (RFC 6238 con `node:crypto`, SHA-1, 30 s, 6 dígitos, ventana ±1, anti-replay con `mfaLastStep`). Login en dos pasos: clave correcta → token temporal (5 min, `purpose: "mfa"`) → `POST /api/auth/mfa/verify` → JWT. Admin/organizador sin MFA: el token temporal solo permite `POST /api/auth/mfa/setup` (devuelve `otpauth://` y QR con `qrcode`) y `/mfa/enable` (confirma con un código; entrega 10 códigos de recuperación, se guardan hasheados). Secreto cifrado con `utils/secrets.js`. El admin puede resetear el MFA de un organizador (auditado). Staff: MFA opcional.
- **Aceptación:** criterios cubiertos por T1.18; ningún endpoint protegido acepta el token temporal.

### T1.17 — Interfaz de MFA y mensajes de contraseña [SEGURIDAD]
- **Agente:** dev-frontend · **Hallazgos:** H-03 · **Severidad:** Alta · **Dependencias:** T1.16 · **Estado:** pendiente
- **Descripción:** en `/admin` y `/organizador`: segundo paso de login, alta de MFA con QR y códigos de recuperación mostrados una vez (con «Copiar»), uso de código de recuperación; en formularios de alta/cambio de clave, requisitos de la política. `/staff`: mensaje genérico de error. **Código nuevo en archivos `.js`, sin scripts ni `onclick` en línea** (prepara T2.01).
- **Aceptación:** recorrido manual en navegador (alta de MFA, login con código, con código de recuperación, clave débil rechazada) anotado aquí; sin errores en consola.

### T1.18 — Tests de autenticación [SEGURIDAD]
- **Agente:** tester · **Hallazgos:** H-03 · **Severidad:** Alta · **Dependencias:** T1.15, T1.16 · **Estado:** pendiente
- **Descripción:** `test/auth-mfa.test.js`: vectores del RFC 6238, replay, ventana, códigos de recuperación de un solo uso, MFA obligatorio, token temporal sin acceso, bloqueo y desbloqueo, mismo status y cuerpo en los 4 casos de fallo, política de claves, rehash a coste 12.
- **Aceptación:** todos en verde; `roles.test.js` y demás adaptados sin perder cobertura.

### T1.19 — Procedimiento de recuperación de acceso del admin [SEGURIDAD]
- **Agente:** documentador · **Hallazgos:** H-03 · **Severidad:** Alta · **Dependencias:** T1.16 ‖ · **Estado:** pendiente
- **Descripción:** `docs/runbooks/recuperar-acceso-admin.md` («break-glass»): pérdida del teléfono, códigos agotados, quién lo autoriza, cómo resetear MFA desde la consola de Render, registro posterior en auditoría.
- **Aceptación:** `revisor-docs` lo verifica contra el código de T1.16.

_(T1.20: número reservado, sin tarea asignada.)_

### T1.21 — CI en GitHub Actions, CODEOWNERS y despliegue con checks
- **Agente:** devops · **Hallazgos:** I-02, H-10 · **Severidad:** Alta · **Dependencias:** T0.01 ‖ (el paso de migraciones se suma cuando exista T1.09) · **Estado:** pendiente
- **Descripción:** `.github/workflows/ci.yml` en PR y push a `main`/`prod`: Node 24, `npm ci`, `PURCHASE_HOLD_MINUTES= npm test`, servicio Postgres con `npm run migrate` + `schema-diff`, `npm audit --omit=dev --audit-level=high`. `.github/CODEOWNERS` (usuario como dueño de todo; obligatorio en `backend/controllers`, `middleware`, `utils/secrets.js`, `utils/payments/`, `migrations/`, `render.yaml`, `.github/`). `render.yaml`: `branch: prod`, `autoDeployTrigger: checksPass`.
- **Aceptación:** YAML válido (`actionlint` sin errores); los mismos comandos pasan en local; la protección de rama queda como M-01.

### T1.22 — Verificación de CI
- **Agente:** tester · **Hallazgos:** I-02 · **Severidad:** Alta · **Dependencias:** T1.21 · **Estado:** pendiente
- **Descripción:** reproducir localmente los pasos del workflow; romper a propósito un test y una migración en una copia y comprobar que los pasos fallan.
- **Aceptación:** resultados anotados aquí; tras M-01 y el primer push autorizado, enlace a la primera ejecución en verde.

### T1.23 — Backups, export previo y RPO/RTO
- **Agente:** devops · **Hallazgos:** I-03 · **Severidad:** Alta · **Dependencias:** — ‖ · **Estado:** pendiente
- **Descripción:** `backend/scripts/db-export.sh` (`pg_dump -Fc` con la URL por variable de entorno, archivo con fecha, nunca dentro del repo); `docs/operacion/backups.md`: qué ofrece el plan de Render (a confirmar por el usuario, M-04), RPO ≤ 24 h / RTO ≤ 4 h propuestos, frecuencia de simulacros (trimestral y antes de cambios de esquema), dónde se guardan los exports y por cuánto.
- **Aceptación:** script probado contra Postgres local; documento con RPO/RTO pendiente de aprobación del usuario.

### T1.24 — Simulacro de restauración
- **Agente:** devops · **Hallazgos:** I-03 · **Severidad:** Alta · **Dependencias:** T1.23 · **Estado:** pendiente
- **Descripción:** `docs/runbooks/restauracion.md`; restaurar un export en una base nueva local, arrancar la app contra ella y verificar conteos de eventos/compras/entradas; medir tiempos. El simulacro sobre Render lo hace el usuario con el runbook (M-04).
- **Aceptación:** registro en `docs/evidencias/restauracion-AAAA-MM-DD.md` con tiempos medidos (RTO real) y verificaciones.

### T1.25 — Log de requests y manejo de errores
- **Agente:** dev-backend · **Hallazgos:** I-05, H-02 · **Severidad:** Alta · **Dependencias:** T1.04 · **Estado:** pendiente
- **Descripción:** middleware con `requestId` (cabecera `X-Request-Id`), método, ruta **con tokens redactados** (`/api/purchases/tickets/:token` y similares), status, duración, IP; handlers de `unhandledRejection`/`uncaughtException` que loguean con `code: CRASH`; errores 5xx con `code: HTTP_5XX` sin stack al cliente.
- **Aceptación:** test: una request a la página de entradas no deja el token en el log; un error forzado produce `HTTP_5XX` y respuesta genérica.

### T1.26 — Monitoreo y alertas (documento operativo)
- **Agente:** devops · **Hallazgos:** I-05, H-02 · **Severidad:** Alta · **Dependencias:** T1.04, T1.25 ‖ · **Estado:** pendiente
- **Descripción:** `docs/operacion/monitoreo.md`: opciones de proveedor de log stream con retención ≥ 1 año (comparativa breve), paso a paso para Render (M-06), reglas de alerta por código (`PAYMENT_NO_STOCK`, `PAYMENT_AMOUNT_MISMATCH`, `PURCHASE_REFUNDED`, `WEBHOOK_ACC_MISMATCH`, `WEBHOOK_SIGNATURE_INVALID`, `LOGIN_LOCKED` repetido, `EMAIL_DISABLED`, `CRASH`, tasa de `HTTP_5XX`), monitor de uptime sobre `/health` (M-07), quién recibe cada alerta y qué runbook aplica.
- **Aceptación:** cada código emitido por el código tiene regla y runbook; el usuario elige proveedor.

### T1.27 — Plan de respuesta a incidentes y runbooks de pagos
- **Agente:** documentador · **Hallazgos:** I-04 · **Severidad:** Alta · **Dependencias:** T1.04 (códigos) ‖ · **Estado:** pendiente
- **Descripción:** `docs/seguridad/plan-incidentes.md` (roles, severidades, detección, contención, comunicación a compradores/organizadores, notificación a la AAIP según Ley 25.326 cuando aplique, conservación de evidencia, lecciones aprendidas, registro de incidentes). Runbooks en `docs/runbooks/`: `pago-aprobado-sin-cupo.md`, `pago-monto-distinto.md`, `compra-devuelta-contracargo.md`, `webhook-cuenta-no-coincide.md`, `credencial-comprometida.md`.
- **Aceptación:** cada runbook indica cómo se detecta (código de log), pasos en el panel de MP y en `/admin`, cómo se verifica la resolución y qué se registra; `revisor-docs` lo contrasta con el código.

### T1.28 — Webhook fail-closed ante cuenta desconocida [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Alta · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** `handlePaymentWebhook` trataba la falta de `accountId` como válida. Ahora, si la pasarela (que no sea `mock`) no devuelve la clave `accountId`, es mismatch (404, `WEBHOOK_ACC_MISMATCH`, auditoría). `mock` y `nave` devuelven `accountId: null` explícito.
- **Decisión/deuda:** los stubs de `payments.test.js` y el `deepEqual` de Nave se ajustaron (añaden `accountId: null`); cualquier pasarela nueva debe informar `accountId`. Tests en `audit.test.js`.
- **Aprobación:** el usuario aprobó la tarea el 2026-11-04, con el código ya desplegado en `prod` (`d64c1b4`). Las correcciones posteriores a la revisión del `revisor` (motivo enmascarado, patrón de ruta en `ACCESS_DENIED`, `bulkCreate` en check-in) no pasaron por una segunda revisión formal.

### T1.29 — Auditoría estricta en acciones de dinero [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Alta · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** `audit(req, { strict: true, transaction })` inserta dentro de la transacción y lanza si falla (sin `transaction` también lanza). Aplicado a `PURCHASE_VOID` (movido dentro de la transacción), `PURCHASE_VOID_AUTO` (webhook) y `PAYMENT_ACCOUNT_CREATE/ACTIVATE/DELETE` (admin y organizador, mutación + audit en una transacción). Si el audit falla: rollback y 500. Tests en `audit.test.js` y `refunds.test.js`.
- **Deuda:** el resto de las acciones sigue siendo no estricto (SALES_PAUSE, USER_*, etc.).
- **Aprobación:** el usuario aprobó la tarea el 2026-11-04, con el código ya desplegado en `prod` (`d64c1b4`). Las correcciones posteriores a la revisión del `revisor` (motivo enmascarado, patrón de ruta en `ACCESS_DENIED`, `bulkCreate` en check-in) no pasaron por una segunda revisión formal.

### T1.30 — Ampliar auditoría: check-in, accesos denegados, pago confirmado [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Media · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** `CHECKIN_OK` / `CHECKIN_REJECTED` (result success / denied para duplicada o anulada / failure para código inválido; un solo insert por sync, sin lecturas extra; los reenvíos idempotentes no se re-auditan; sin código ni datos del comprador). `ACCESS_DENIED` en cada 403 de `authMiddleware.js` (actor + `details.method` y `details.route` = patrón de la ruta, p. ej. `/api/organizer/events/:eventId/payments`, o `<baseUrl>/*` si no hay `req.route`; nunca la URL concreta). El check-in audita con un único `AuditLog.bulkCreate` al final del sync (fuera de transacciones, no estricto). En modo strict la línea de stdout sale en `afterCommit`. `PAYMENT_CONFIRMED` (actor null) tras el commit del webhook.
- **Pendiente:** logout — no existe endpoint de logout (JWT sin estado en el cliente), no se inventó; si se agrega, auditar `LOGOUT`.
- **Aprobación:** el usuario aprobó la tarea el 2026-11-04, con el código ya desplegado en `prod` (`d64c1b4`). Las correcciones posteriores a la revisión del `revisor` (motivo enmascarado, patrón de ruta en `ACCESS_DENIED`, `bulkCreate` en check-in) no pasaron por una segunda revisión formal.

### T1.31 — Anulación manual con motivo obligatorio [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Media · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** `POST /api/purchases/event/:eventId/:purchaseId/void` exige body `{ reason: string }` (trim, 3 a 200 caracteres); si no, 400 «Indicá el motivo de la anulación (entre 3 y 200 caracteres)». La validación 3 a 200 va sobre el texto original; en `details.reason` de `PURCHASE_VOID` se guarda enmascarado (`scrubFreeText`: emails con `maskEmail` y toda secuencia de 7 o más dígitos, aunque lleve puntos, guiones o espacios, pasa a `***`). El frontend ya pide el motivo.
- **Aprobación:** el usuario aprobó la tarea el 2026-11-04, con el código ya desplegado en `prod` (`d64c1b4`). Las correcciones posteriores a la revisión del `revisor` (motivo enmascarado, patrón de ruta en `ACCESS_DENIED`, `bulkCreate` en check-in) no pasaron por una segunda revisión formal.

### T1.32 — Enmascarar el email en la respuesta del reenvío [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Baja · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** `resendPurchaseEmail` responde «Entradas enviadas a a***@dominio.com» (`maskEmail`). Ojo: si el frontend mostraba el mensaje esperando el email completo, ahora ve el enmascarado.
- **Aprobación:** el usuario aprobó la tarea el 2026-11-04, con el código ya desplegado en `prod` (`d64c1b4`). Las correcciones posteriores a la revisión del `revisor` (motivo enmascarado, patrón de ruta en `ACCESS_DENIED`, `bulkCreate` en check-in) no pasaron por una segunda revisión formal.

### T1.33 — Cuentas de pago: chequeos de borrado dentro de la transacción
- **Agente:** dev-backend · **Severidad:** Media · **Estado:** pendiente
- **Descripción:** en `organizerController.js` (`deleteAccount`, ~345-353) y `paymentAccountController.js` (`deletePaymentAccount`, ~175) los chequeos (cuenta activa, compras que la usan) se hacen antes y fuera de la transacción: mover dentro con lock `UPDATE` para evitar la carrera con un checkout/activación concurrente.

### T1.34 — Auditar PAYMENT_REJECTED
- **Agente:** dev-backend · **Severidad:** Baja · **Estado:** pendiente
- **Descripción:** registrar los pagos rechazados/cancelados del webhook (hoy solo se auditan confirmados, anulaciones, monto distinto, sin cupo y cuenta distinta).

### T1.35 — Auditoría de logout [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Baja · **Estado:** pendiente (bloqueada: no existe endpoint de logout)
- **Descripción:** auditar `LOGOUT` cuando exista el endpoint.

### T1.36 — Auditoría estricta para SALES_* y USER_* [SEGURIDAD]
- **Agente:** dev-backend · **Severidad:** Media · **Estado:** pendiente
- **Descripción:** pasar `SALES_PAUSE/RESUME` (general y por evento) y `USER_CREATE/UPDATE/DELETE` a `strict` con la mutación en la misma transacción.

### T1.37 — Documentar que PAYMENT_CONFIRMED no es estricta
- **Agente:** documentador · **Severidad:** Baja · **Estado:** pendiente
- **Descripción:** dejar asentado en la documentación de auditoría que `PAYMENT_CONFIRMED` se registra tras el commit y no es strict por decisión: no se debe revertir un pago ya cobrado ni emitir entradas por un fallo del log; el aviso queda en `AUDIT_WRITE_FAILED`.

### Cierre de la Ola 1
- **T1.90** tester — regresión completa, criterios de T1.01–T1.27, ensayo de D1 en Postgres local (baseline + 0002–0004 sobre la base de T1.07). Deps: todas las anteriores. Estado: pendiente.
- **T1.91** revisor — revisión del diff de la ola, con foco en T1.01, T1.03, T1.12, T1.15, T1.16. Deps: T1.90. Estado: pendiente.
- **T1.92** documentador — `CLAUDE.md` (migraciones, fin de `DB_SYNC_ALTER`, logger, MFA), `MEMORIA.md`, `backend/.env.example`, checklist de D1 en `docs/operacion/despliegue.md`. Deps: T1.91. Estado: pendiente.
- **T1.93** revisor-docs — documentación contra el código. Deps: T1.92. Estado: pendiente.
- Al cerrar: aprobación del usuario de las tareas `[SEGURIDAD]` y decisión sobre D1.

---

## Ola 2 — Media

### T2.01 — Sacar el JavaScript en línea de los cuatro sitios [SEGURIDAD]
- **Agente:** dev-frontend · **Hallazgos:** H-05, H-16 (`esc()` en `onclick`), I-10 · **Severidad:** Media · **Dependencias:** cierre de Ola 1 · **Estado:** pendiente
- **Descripción:** mover los `<script>` en línea de `frontend/index.html`, `staff/`, `admin/`, `organizador/` a archivos `.js`; reemplazar todos los atributos `on*` por `addEventListener` con delegación y `data-*` (elimina el uso de `esc()` dentro de handlers).
- **Aceptación:** `grep` sin `<script>` con contenido ni atributos `on[a-z]+=` en `frontend/` (salvo `vendor/`); recorrido completo de los 4 sitios sin errores.

### T2.02 — CSP estricta [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-05, I-10 · **Severidad:** Media · **Dependencias:** T2.01 · **Estado:** pendiente
- **Descripción:** en `server.js`: `script-src 'self'`, `script-src-attr 'none'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`; `style-src` sin `'unsafe-inline'` si es viable (si no, documentar por qué queda).
- **Aceptación:** test de cabeceras; navegación de los 4 sitios sin violaciones CSP en consola (lo verifica T2.23).

### T2.03 — JWT: algoritmos, emisor, audiencia, duración por rol, logout [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-05 · **Severidad:** Media · **Dependencias:** cierre de Ola 1 ‖ · **Estado:** pendiente
- **Descripción:** firmar y verificar con `algorithms: ["HS256"]`, `issuer`, `audience`; duración admin/organizador 8 h y staff 12 h (variables de entorno); `POST /api/auth/logout` (auditado) y `POST /api/auth/logout-all` (`tokenVersion++`, auditado).
- **Aceptación:** token con `alg` distinto, sin `iss`/`aud` o vencido → 401; logout-all invalida otras sesiones (test).

### T2.04 — Botones de cierre de sesión [SEGURIDAD]
- **Agente:** dev-frontend · **Hallazgos:** H-05 · **Severidad:** Media · **Dependencias:** T2.03, T2.01 · **Estado:** pendiente
- **Descripción:** «Salir» y «Cerrar todas mis sesiones» en `/admin`, `/organizador`, `/staff`; ante 401, borrar la sesión local y volver al login.
- **Aceptación:** recorrido manual anotado; la sesión local queda vacía tras salir.

### T2.05 — Verificar la conexión a Postgres de Render
- **Agente:** devops · **Hallazgos:** H-06, I-09 · **Severidad:** Media · **Dependencias:** — ‖ · **Estado:** pendiente
- **Descripción:** confirmar si `fromDatabase.connectionString` es la URL interna (red privada) y si el certificado del servidor valida con la CA del sistema o hace falta una CA propia; documentar en `docs/operacion/` y proponer configuración (`DB_SSL_MODE`, `DB_CA_CERT`).
- **Aceptación:** conclusión escrita con fuentes; el usuario confirma lo que requiera el panel (M-08).

### T2.06 — TLS verificado hacia Postgres [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-06, I-09 · **Severidad:** Media · **Dependencias:** T2.05 · **Estado:** pendiente
- **Descripción:** en `config/database.js`, en producción `rejectUnauthorized: true` (CA del sistema o `DB_CA_CERT`); excepción solo para red privada interna si T2.05 lo justifica, explícita por variable y documentada.
- **Aceptación:** test de configuración por entorno; `test/database.test.js` actualizado; conexión probada contra Postgres local con certificado propio y CA.

### T2.07 — Sync del escáner sin datos personales [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-07 · **Severidad:** Media · **Dependencias:** cierre de Ola 1 ‖ · **Estado:** hecha parcial (lo hecho, aprobado por el usuario el 2026-11-04; sigue abierta)
- **Descripción:** `checkinController.js` l. 318-326 y 491-494: el sync devuelve solo código, estado, lote y hashes necesarios para validar sin conexión; sin nombre ni email. El escaneo en línea puede devolver solo el nombre de pila del titular de esa entrada (sin email).
- **Aceptación:** `checkin.test.js` verifica que ninguna respuesta de `/api/checkin/*` incluye `buyerEmail` y que el sync no incluye `buyerName`.
- **Nota (otro dev, 2026-11-04):** El sync del escáner ya no envía `buyerEmail` (commit `e4877c1`, `checkin.test.js`). `buyerName` SE MANTIENE por decisión del usuario (el staff lo ve en la puerta para comprobar el DNI): el criterio «el sync no incluye `buyerName`» no se aplica. Falta revisar las demás respuestas de `/api/checkin/*` y T2.08 (el escáner no guarda emails).
- **Aprobación:** se aprueba lo implementado (sync sin `buyerEmail`); la tarea sigue abierta por el resto de las respuestas de `/api/checkin/*` y T2.08.

### T2.08 — Escáner adaptado al sync sin PII
- **Agente:** dev-frontend · **Hallazgos:** H-07 · **Severidad:** Media · **Dependencias:** T2.07, T2.01 · **Estado:** pendiente
- **Descripción:** ajustar `/staff` para no esperar ni guardar nombre/email; borrar datos de sync viejos guardados en el dispositivo.
- **Aceptación:** escaneo en línea y manual funcionan; el almacenamiento local del navegador no contiene emails.

### T2.09 — `secrets.js` v2: KDF, AAD y rotación [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-08, I-12 · **Severidad:** Media · **Dependencias:** cierre de Ola 1 ‖ · **Estado:** pendiente
- **Descripción:** según D9: formato `v2:<kid>:<iv>:<tag>:<ct>`; clave de 32 bytes en base64 o scrypt sobre la frase; AAD `paymentAccount:<id>` y `user:<id>:mfa`; `PAYMENT_ACCOUNTS_KEY_PREVIOUS` solo para descifrar; lectura de v1; re-cifrado perezoso; `scripts/rotate-secrets.js` con `--dry-run`. Las cuentas con id autogenerado se cifran con el id ya asignado.
- **Aceptación:** criterios de T2.10.

### T2.10 — Tests de `secrets.js` v2 [SEGURIDAD]
- **Agente:** tester · **Hallazgos:** H-08 · **Severidad:** Media · **Dependencias:** T2.09 · **Estado:** pendiente
- **Descripción:** ida y vuelta v2; v1 legible y re-cifrada; cambiar el AAD (mover el cifrado a otra cuenta) falla; rotación con clave anterior; clave corta rechazada en producción; `--dry-run` no escribe.
- **Aceptación:** todos en verde; `paymentAccounts.test.js` y tests de MFA siguen pasando.

### T2.11 — Firma `x-signature` de Mercado Pago [SEGURIDAD] [MODELO]
- **Agente:** dev-backend (migración revisada por dba) · **Hallazgos:** H-09 · **Severidad:** Media · **Dependencias:** T2.09, T1.03 · **Estado:** pendiente
- **Descripción:** migración `PaymentAccount.webhookSecretEnc` (cifrado v2) y variable `MERCADOPAGO_WEBHOOK_SECRET` para la cuenta por defecto. Verificar HMAC-SHA256 del manifiesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` con comparación en tiempo constante y tolerancia de `ts`. Si la cuenta no tiene secreto: aceptar con log `WEBHOOK_UNSIGNED`; con `MP_WEBHOOK_SIGNATURE_REQUIRED=true`, rechazar. Firma inválida: 401 y `WEBHOOK_SIGNATURE_INVALID`.
- **Aceptación:** tests de firma válida, inválida, `ts` viejo, sin secreto y modo obligatorio; migración ida/vuelta.

### T2.12 — Campo de secreto de webhook en Pagos [SEGURIDAD]
- **Agente:** dev-frontend · **Hallazgos:** H-09 · **Severidad:** Media · **Dependencias:** T2.11, T2.01 · **Estado:** pendiente
- **Descripción:** en `/admin` > Pagos y `/organizador`: cargar/reemplazar el secreto (nunca se muestra; indicador «configurado / falta»).
- **Aceptación:** recorrido manual; la API nunca devuelve el secreto.

### T2.13 — Límite de pedidos al webhook
- **Agente:** dev-backend · **Hallazgos:** H-09 · **Severidad:** Media · **Dependencias:** T2.11 (mismo archivo de rutas) · **Estado:** hecha parcial
- **Descripción:** límite por IP generoso para `/api/purchases/webhook` (p. ej. 300/min, `RATE_LIMIT_WEBHOOK_MAX`, 0 = sin límite) en `middleware/rateLimit.js`; cuerpo máximo chico.
- **Aceptación:** test de 429 al superar el límite; webhooks normales no se afectan.
- **Nota (otro dev, 2026-11-04):** Webhook 300/min (`RATE_LIMIT_WEBHOOK_MAX`) y link privado de la compra 120 cada 10 min (`RATE_LIMIT_TICKETS_MAX`), 0 = sin límite; `webhookLimit.test.js` (commit `e4877c1`). Falta el cuerpo máximo chico por ruta (también pendiente en T3.06).

### T2.14 — Versión de Node fijada
- **Agente:** devops · **Hallazgos:** I-06 · **Severidad:** Media · **Dependencias:** — ‖ · **Estado:** pendiente
- **Descripción:** `engines.node` en `backend/package.json`, `.node-version`, `NODE_VERSION` en `render.yaml`, misma versión en CI (D13).
- **Aceptación:** `npm ci` y tests pasan con esa versión; las cuatro referencias coinciden.

### T2.15 — Dependencias vulnerables y Dependabot
- **Agente:** devops · **Hallazgos:** I-07, H-10 · **Severidad:** Media · **Dependencias:** T2.14 ‖ · **Estado:** pendiente
- **Descripción:** `uuid` directo a ≥ 11.1.1 o reemplazo por `crypto.randomUUID`; `overrides` para el `uuid` de `sequelize` si la última 6.x no lo resuelve; `nodemon` 3.x; `.github/dependabot.yml` (npm en `/backend` y github-actions, semanal); CI con `npm audit --omit=dev --audit-level=moderate`.
- **Aceptación:** `npm audit --omit=dev` sin vulnerabilidades moderadas o superiores; tests en verde.

### T2.16 — CodeQL, gitleaks y ESLint
- **Agente:** devops · **Hallazgos:** I-08 · **Severidad:** Media · **Dependencias:** T1.21 ‖ · **Estado:** pendiente
- **Descripción:** `.github/workflows/codeql.yml` (JavaScript), `.github/workflows/gitleaks.yml` (historial completo en el primer run), ESLint flat config (`recommended` + `no-eval`, `no-implied-eval`) con `npm run lint` en CI; corregir lo que marque o justificarlo.
- **Aceptación:** `npm run lint` sin errores; gitleaks local sobre el historial sin hallazgos; `CLAUDE.md` deja de decir «no hay linter» (T2.92).

### T2.17 — `render.yaml` completo [SEGURIDAD]
- **Agente:** devops · **Hallazgos:** I-10 · **Severidad:** Media · **Dependencias:** T1.21, T2.14, M-08 · **Estado:** pendiente
- **Descripción:** `region` explícita (la real, la informa el usuario), `branch: prod`, `autoDeployTrigger: checksPass`, `NODE_VERSION`, `preDeployCommand`; quitar `ADMIN_PASSWORD`; nuevas variables con `sync: false` (`MERCADOPAGO_WEBHOOK_SECRET`, `PAYMENT_ACCOUNTS_KEY_PREVIOUS`, etc.).
- **Aceptación:** YAML válido contra el esquema de Blueprint; ningún secreto con valor en el archivo; el usuario revisa antes de cualquier sync del Blueprint.

### T2.18 — Prueba de carga reproducible
- **Agente:** devops · **Hallazgos:** I-11 · **Severidad:** Media · **Dependencias:** — ‖ · **Estado:** pendiente
- **Descripción:** `backend/scripts/load-test.js` (sin dependencias, `fetch` concurrente) que reproduce los escenarios de `MEMORIA.md` (compras simultáneas, webhooks repetidos, edición de cupo) contra Postgres local con pasarela simulada; reporte de latencias y errores.
- **Aceptación:** reporte en `docs/evidencias/carga-AAAA-MM-DD.md`; cupo cuadra exacto y no hay entradas duplicadas.

### T2.19 — Plan de continuidad
- **Agente:** documentador · **Hallazgos:** I-11, I-03 · **Severidad:** Media · **Dependencias:** T1.23, T2.18 ‖ · **Estado:** pendiente
- **Descripción:** `docs/operacion/continuidad.md`: escenarios (caída de Render, de la base, de Mercado Pago, de Resend, pérdida de la tarjeta de pago del hosting, día del evento sin conexión), RPO/RTO, decisiones pendientes del usuario (instancia única, escalar plan, M-09).
- **Aceptación:** cada escenario con detección, acción y responsable; aprobado por el usuario.

### T2.20 — Validación de secretos al arrancar [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** I-12, H-08 · **Severidad:** Media · **Dependencias:** T2.09 · **Estado:** pendiente
- **Descripción:** con `NODE_ENV=production`, no arrancar si `JWT_SECRET` < 32 bytes o falta `PAYMENT_ACCOUNTS_KEY` válida; avisar (`alert`) si faltan secretos de webhook.
- **Aceptación:** tests de arranque con valores inválidos; los tests existentes no se ven afectados.

### T2.21 — Procedimiento de rotación de secretos [SEGURIDAD]
- **Agente:** documentador · **Hallazgos:** I-12 · **Severidad:** Media · **Dependencias:** T2.09, T2.03 ‖ · **Estado:** pendiente
- **Descripción:** `docs/runbooks/rotacion-secretos.md` (inventario de secretos, dueño, custodia, frecuencia, pasos para `JWT_SECRET`, `PAYMENT_ACCOUNTS_KEY`, tokens de MP, secretos de webhook, `RESEND_API_KEY`, verificación posterior). Corregir en `MEMORIA.md` lo de tokens de 30 días (hoy 3 días; luego 8/12 h).
- **Aceptación:** `revisor-docs` lo verifica contra el código; base de M-10.

### T2.22 — `/health` con comprobación de base
- **Agente:** dev-backend · **Hallazgos:** I-14 · **Severidad:** Baja · **Dependencias:** — ‖ · **Estado:** hecha
- **Descripción:** `server.js` l. 93: `SELECT 1` con timeout de 2 s; 200 `{status:"ok"}` o 503 `{status:"degraded"}`; sin `environment` ni versión.
- **Aceptación:** test con base disponible y simulando caída.
- **Nota (otro dev, 2026-11-04):** `/health` hace `SELECT 1` con tope de 2 s; 200 `{status:"ok"}` o 503 `{status:"degraded"}`, sin entorno ni versión (commit `e4877c1`). Falta confirmar que hay un test que simule la caída de la base.

### T2.23 — Tests y verificación de la ola [SEGURIDAD]
- **Agente:** tester · **Hallazgos:** H-05, H-06, H-07, H-09, I-12, I-14 · **Severidad:** Media · **Dependencias:** T2.01–T2.22 · **Estado:** pendiente
- **Descripción:** completar tests faltantes de T2.03, T2.06, T2.07, T2.11, T2.13, T2.20, T2.22; recorrido manual de los 4 sitios con la consola abierta (CSP).
- **Aceptación:** suite en verde; recorrido sin violaciones CSP anotado aquí.

### Cierre de la Ola 2
- **T2.90** tester — regresión completa y ensayo de D2 en Postgres local (migración de `webhookSecretEnc`, re-cifrado v2). Estado: pendiente.
- **T2.91** revisor — diff de la ola, foco en T2.02, T2.03, T2.09, T2.11. Estado: pendiente.
- **T2.92** documentador — `CLAUDE.md` (CSP, sesión, lint, Node), `MEMORIA.md`, `.env.example`, checklist de D2 (aviso de cierre de sesiones). Estado: pendiente.
- **T2.93** revisor-docs. Estado: pendiente.

---

## Ola 3 — Baja

### T3.01 — Listado de compradores sin `accessToken` ni ids de pasarela [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-11 · **Severidad:** Baja · **Dependencias:** cierre de Ola 2 ‖ · **Estado:** pendiente
- **Descripción:** `GET /api/purchases/event/:id` deja de devolver `accessToken`, `paymentGatewayId` y similares; nuevo `POST /api/purchases/event/:eventId/:purchaseId/link` (`eventManager`, auditado) que devuelve el link de una compra pagada.
- **Aceptación:** test de que el listado no contiene esos campos y de que el organizador no obtiene links de eventos ajenos.

### T3.02 — «Copiar link» usando el endpoint nuevo
- **Agente:** dev-frontend · **Hallazgos:** H-11 · **Severidad:** Baja · **Dependencias:** T3.01 · **Estado:** pendiente
- **Descripción:** adaptar `/admin` y `/organizador`; el export CSV no incluye tokens.
- **Aceptación:** recorrido manual; CSV sin tokens.

### T3.03 — Sin promoción a admin por `ADMIN_EMAIL` [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-12 · **Severidad:** Baja · **Dependencias:** cierre de Ola 2 ‖ · **Estado:** hecha parcial (lo hecho, aprobado por el usuario el 2026-11-04; sigue abierta)
- **Descripción:** `utils/admin.js`: crear el admin solo si no existe ningún admin y el email no existe; nunca promover una cuenta existente; registrar en auditoría. Habilita M-05 (borrar `ADMIN_EMAIL`/`ADMIN_PASSWORD`).
- **Aceptación:** tests: con admin existente no hace nada; con email de un staff no lo promueve.
- **Nota (otro dev, 2026-11-04):** `ensureAdmin` solo crea el primer admin y nunca asciende cuentas existentes (commit `e4877c1`, test en `roles.test.js`). Falta registrar la creación en el AuditLog. M-05 (borrar `ADMIN_EMAIL`/`ADMIN_PASSWORD` de Render) queda habilitada.
- **Aprobación:** se aprueba lo implementado (`ensureAdmin` no asciende cuentas); la tarea sigue abierta por el registro en el `AuditLog`.

### T3.04 — API pública sin datos de usuarios [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-13 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** quitar `userId` y nombre del admin de las respuestas públicas de eventos (`withLots` y relacionados).
- **Aceptación:** test sobre `GET /api/events` y `GET /api/events/:id` sin esos campos.
- **Nota (otro dev, 2026-11-04):** La API pública de eventos ya no expone `userId` ni el nombre del admin; el admin sí los ve (commit `e4877c1`, test en `roles.test.js`).
- **Aprobación:** aprobada por el usuario el 2026-11-04; ya desplegada en `prod`.

### T3.05 — Scan acotado por evento [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** H-14 · **Severidad:** Baja · **Dependencias:** ‖ (no en paralelo con otras tareas sobre `checkinController.js`) · **Estado:** cerrada (aprobada por el usuario el 2026-11-04)
- **Descripción:** `checkinController.js` l. 333-337: buscar el `Scan` por `id` **y** `eventId`.
- **Aceptación:** test: un scan de otro evento no se encuentra ni se modifica.
- **Nota (otro dev, 2026-11-04):** Un escaneo que ya existe en otro evento no se devuelve ni se modifica (resultado `invalid`); test en `checkin.test.js` (commit `e4877c1`). Tras el merge con la auditoría se registra como `CHECKIN_REJECTED`, no como reenvío.
- **Aprobación:** aprobada por el usuario el 2026-11-04; ya desplegada en `prod`.

### T3.06 — Validación de entradas
- **Agente:** dev-backend · **Hallazgos:** H-15 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** hecha parcial
- **Descripción:** `express.json` de 2 MB solo en alta/edición de evento (100 kB en el resto); `deviceId` ≤ 64; `buyerEmail` con formato y largo ≤ 254; `status` contra lista blanca.
- **Aceptación:** tests de 413/400 por cada caso.
- **Nota (otro dev, 2026-11-04):** Hecho: `deviceId` ≤ 64 y `buyerEmail` con formato y ≤ 254 (commit `e4877c1`). Falta el límite de cuerpo JSON por ruta (2 MB solo en eventos, 100 kB en el resto) y la lista blanca de `status`.

### T3.07 — Fin de `ticketera_api` en localStorage
- **Agente:** dev-frontend · **Hallazgos:** H-16 · **Severidad:** Baja · **Dependencias:** T2.01 · **Estado:** pendiente
- **Descripción:** el frontend usa siempre su propio origen; borrar la clave si existe; confirmar que no quedan `esc()` en handlers.
- **Aceptación:** `grep` sin `ticketera_api` en `frontend/` (salvo la limpieza).

### T3.08 — Portada solo como data URL [MODELO solo si hay datos a limpiar]
- **Agente:** dev-backend · **Hallazgos:** H-17 · **Severidad:** Baja · **Dependencias:** T2.02 · **Estado:** pendiente
- **Descripción:** aceptar solo `data:image/(png|jpeg|webp);base64,` con tamaño máximo; CSP `img-src 'self' data:`. Antes, consultar si en prod hay portadas `https` (pedírselo al usuario); si hay, migración de datos que las anula.
- **Aceptación:** tests de rechazo de URL externa y de tipo no permitido.

### T3.09 — Formulario de portada sin URL externa
- **Agente:** dev-frontend · **Hallazgos:** H-17 · **Severidad:** Baja · **Dependencias:** T3.08 · **Estado:** pendiente
- **Descripción:** el admin solo sube archivo (ya se reduce en el navegador); quitar la opción de URL.
- **Aceptación:** recorrido manual.

### T3.10 — Limpieza de `lastResend`
- **Agente:** dev-backend · **Hallazgos:** H-18 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** pendiente
- **Descripción:** borrar entradas vencidas del `Map` (en el barrido de 5 min o al consultar) y tope de tamaño.
- **Aceptación:** test de que las entradas vencidas desaparecen.

### T3.11 — `.gitignore` de la raíz
- **Agente:** devops · **Hallazgos:** I-13 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** pendiente
- **Descripción:** agregar `*.sqlite`, `datos-local/`, `*.log`, `.env*` (salvo `.env.example`), exports `*.dump`.
- **Aceptación:** `git status` no muestra esos archivos al crearlos de prueba.

### T3.12 — Higiene de ramas y autores
- **Agente:** devops · **Hallazgos:** I-15 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** pendiente
- **Descripción:** `.mailmap` para unificar autores; lista de ramas remotas con último commit y si están fusionadas, con propuesta (conservar `integracionPagos`). **No borra nada** (M-11).
- **Aceptación:** lista entregada al usuario; `git shortlog -se` sin duplicados.

### T3.13 — Vista «Auditoría» en /admin (opcional) [SEGURIDAD]
- **Agente:** dev-frontend · **Hallazgos:** H-02 · **Severidad:** Baja · **Dependencias:** T1.12, T2.01 · **Estado:** pendiente
- **Descripción:** tabla paginada y filtrable sobre `GET /api/audit`, con export CSV. Hacer solo si el usuario la quiere (la evidencia ya se puede obtener del log stream).
- **Aceptación:** recorrido manual; el organizador no ve la pestaña.

### T3.14 — Tests de la ola
- **Agente:** tester · **Hallazgos:** H-11..H-18 · **Severidad:** Baja · **Dependencias:** T3.01–T3.13 · **Estado:** pendiente
- **Descripción:** completar los tests faltantes y recorrido manual de lo visual.
- **Aceptación:** suite en verde; resultados anotados aquí.

### Cierre de la Ola 3
- **T3.90** tester — regresión completa. **T3.91** revisor — diff. **T3.92** documentador — `CLAUDE.md`, `MEMORIA.md`, checklist de D3 y recordatorio de M-05. **T3.93** revisor-docs. Estado: pendiente.

---

## Ola 4 — Documental

Todos los documentos en `docs/seguridad/`, con encabezado (versión, fecha, dueño, aprobado por, próxima revisión) y referencias a los controles SOC 2 / ISO de `PLAN.md` §6. Pueden escribirse en paralelo; se cierran tras la Ola 3.

### T4.01 — Política de control de acceso [SEGURIDAD]
- **Agente:** documentador · **Hallazgos:** I-16, H-03, H-12 · **Severidad:** Baja · **Dependencias:** T1.16 ‖ · **Estado:** pendiente
- **Descripción:** roles (admin, organizador, staff), mínimo privilegio, alta/baja/cambio, MFA, contraseñas, bloqueo, sesiones, revisión trimestral de accesos (app, GitHub, Render, MP, Resend) con registro.
- **Aceptación:** coincide con el código; plantilla de revisión de accesos incluida.

### T4.02 — Política de gestión de cambios
- **Agente:** documentador · **Hallazgos:** I-16, I-02, I-15 · **Severidad:** Baja · **Dependencias:** T1.21 ‖ · **Estado:** pendiente
- **Descripción:** ramas (`main`, `prod`, de trabajo), PR, CI, CODEOWNERS, revisión, migraciones, despliegue con aprobación del usuario, cambios de emergencia (hotfix) y su registro posterior.
- **Aceptación:** coincide con `.github/` y `render.yaml`.

### T4.03 — Política de secretos y rotación [SEGURIDAD]
- **Agente:** documentador · **Hallazgos:** I-16, I-12 · **Severidad:** Baja · **Dependencias:** T2.21 ‖ · **Estado:** pendiente
- **Descripción:** clasificación, custodia, frecuencia de rotación, rotación ante incidente o salida de una persona; remite al runbook.
- **Aceptación:** inventario de secretos completo y consistente con `.env.example` y `render.yaml`.

### T4.04 — Política de retención y borrado de datos personales [SEGURIDAD]
- **Agente:** documentador · **Hallazgos:** I-16, H-04, H-07 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** pendiente
- **Descripción:** qué PII se trata (nombre y email del comprador, emails de usuarios, IPs en auditoría/logs), base legal (Ley 25.326), plazos propuestos (p. ej. anonimizar compradores N meses después del evento; logs y auditoría ≥ 1 año), derechos de acceso/rectificación/supresión, borrado en backups. **Plazos a decidir por el usuario.**
- **Aceptación:** plazos aprobados por el usuario; si implican código, habilita T4.13.

### T4.05 — Política de proveedores
- **Agente:** documentador · **Hallazgos:** I-16 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** pendiente
- **Descripción:** criterios de selección, revisión anual (informes SOC 2 / ISO de cada proveedor cuando existan), alta y baja de proveedores, datos que reciben.
- **Aceptación:** aprobada por el usuario.

### T4.06 — Registro de proveedores
- **Agente:** documentador · **Hallazgos:** I-16 · **Severidad:** Baja · **Dependencias:** T4.05, T1.26 ‖ · **Estado:** pendiente
- **Descripción:** `docs/seguridad/registro-proveedores.md`: GitHub, Render (región), Mercado Pago, Resend, proveedor de logs y de uptime, Nave (inactivo); para cada uno: servicio, datos, ubicación, certificaciones, contacto, fecha de revisión.
- **Aceptación:** sin proveedores en uso fuera del registro (contrastado con el código y `render.yaml`).

### T4.07 — Política de continuidad y backups
- **Agente:** documentador · **Hallazgos:** I-16, I-03, I-11 · **Severidad:** Baja · **Dependencias:** T1.23, T2.19 ‖ · **Estado:** pendiente
- **Descripción:** nivel de política sobre `docs/operacion/backups.md` y `continuidad.md`: RPO/RTO aprobados, frecuencia de simulacros, responsables.
- **Aceptación:** consistente con los documentos operativos.

### T4.08 — Política de gestión de incidentes
- **Agente:** documentador · **Hallazgos:** I-16, I-04 · **Severidad:** Baja · **Dependencias:** T1.27 ‖ · **Estado:** pendiente
- **Descripción:** política corta que formaliza el plan de T1.27: obligación de reportar, registro, revisión post-incidente, simulacro anual.
- **Aceptación:** consistente con el plan y los runbooks.

### T4.09 — Política de desarrollo seguro
- **Agente:** documentador · **Hallazgos:** I-16, I-08 · **Severidad:** Baja · **Dependencias:** T2.16 ‖ · **Estado:** pendiente
- **Descripción:** requisitos (OWASP ASVS nivel 1 como referencia), revisión de código, tests obligatorios en cambios de seguridad, dependencias, SAST/secret scanning, datos de prueba sin PII real, separación de entornos.
- **Aceptación:** coincide con lo que CI realmente ejecuta.

### T4.10 — Inventario de activos
- **Agente:** documentador · **Hallazgos:** I-16 · **Severidad:** Baja · **Dependencias:** ‖ · **Estado:** pendiente
- **Descripción:** `docs/seguridad/inventario-activos.md`: servicios, bases, repositorio, dominios, cuentas de terceros, secretos (por nombre), datos (con clasificación pública/interna/confidencial/PII), dispositivos del staff; dueño de cada uno.
- **Aceptación:** contrastado con `render.yaml`, `.env.example` y modelos.

### T4.11 — Catálogo de evidencias
- **Agente:** documentador · **Hallazgos:** I-16 · **Severidad:** Baja · **Dependencias:** T4.01–T4.10 · **Estado:** pendiente
- **Descripción:** `docs/evidencias/README.md`: por control, qué evidencia (ejecuciones de CI, capturas de protección de ramas y 2FA, simulacros de restauración, revisiones de accesos, export de `AuditLog`, reportes de Dependabot/CodeQL, prueba de carga), dónde se guarda, frecuencia y responsable. Las capturas de M-01..M-13 se archivan aquí.
- **Aceptación:** cada fila de la matriz de `PLAN.md` §6 tiene al menos una evidencia definida.

### T4.12 — Declaración de aplicabilidad (SoA) simplificada
- **Agente:** documentador · **Hallazgos:** I-16 · **Severidad:** Baja · **Dependencias:** T4.11 · **Estado:** pendiente
- **Descripción:** tabla de los 93 controles del Anexo A: aplica / no aplica (con justificación, p. ej. controles físicos delegados en Render y GitHub), estado e implementación (referencia a tarea o documento).
- **Aceptación:** los controles de la matriz aparecen como «aplica» con referencia; aprobada por el usuario.

### T4.13 — Anonimización de compradores según la política (condicional) [SEGURIDAD]
- **Agente:** dev-backend · **Hallazgos:** I-16, H-04 · **Severidad:** Baja · **Dependencias:** T4.04 aprobada · **Estado:** pendiente
- **Descripción:** solo si el usuario aprueba plazos: script `scripts/anonymize-buyers.js` (con `--dry-run`) que reemplaza nombre y email de compras de eventos vencidos según el plazo; auditado.
- **Aceptación:** tests con `--dry-run` y ejecución real sobre SQLite; las entradas y estadísticas no se alteran.

### Cierre de la Ola 4
- **T4.90** tester — verifica T4.13 (si se hizo) y que los comandos citados en los documentos funcionan. **T4.91** revisor — diff de T4.13. **T4.92** documentador — `MEMORIA.md` final, índice `docs/README.md`. **T4.93** revisor-docs — todas las políticas contra el código y la configuración. Estado: pendiente.

---

## Acciones manuales del usuario (seguimiento)

Detalle en `PLAN.md` §9. Estado: todas pendientes.

| ID | Acción | Cuándo |
|---|---|---|
| M-01 | Protección de `prod` y `main` en GitHub | Tras T1.21 |
| M-02 | 2FA y revisión de colaboradores en GitHub | Ya |
| M-03 | Secret scanning, push protection, Dependabot, code scanning | Ya / tras T2.16 |
| M-04 | Backups de Render: confirmar, retención, exports previos, simulacro | Antes de D0 y T1.24 |
| M-05 | Borrar `ADMIN_PASSWORD` (ya), `DB_SYNC_ALTER` (tras D1), `ADMIN_EMAIL` (tras D3) | Según despliegue |
| M-06 | Log stream con retención ≥ 1 año y alertas | Tras T1.26 |
| M-07 | Monitor de uptime externo sobre `/health` | Tras T1.26 |
| M-08 | Confirmar región; `preDeployCommand` y `NODE_VERSION` | Antes de D1 / T2.17 |
| M-09 | Reactivar tarjeta; decidir escalado | Ya |
| M-10 | Rotación de claves y contraseñas existentes | Tras D2 |
| M-11 | Decidir ramas a borrar | Tras T3.12 |
| M-12 | Aprobar despliegues, tareas `[SEGURIDAD]` y políticas | Cada ola |
| M-13 | Secretos de webhook de MP y verificación de `collector_id` | Tras D2 |

---

## Verificación QA — 2026-11-06 (commits 6107ff5, d2adf3c, eeb96ad en `main`)

Alcance: cuentas de Mercado Pago por evento, evento «no listado», cortesías, `Event.mapQuery`, paneles/pie (frontend). No hay tareas T-xx para esto: se verificó contra lo descrito en `MEMORIA.md` y los mensajes de commit.

- **Suite completa** (`PURCHASE_HOLD_MINUTES= npm test`): 244 pasan, 0 fallan (132 s). `MEMORIA.md` dice 247: discrepancia menor de documentación.
- **Tests nuevos:** `backend/test/courtesiesEdge.test.js` (6 tests, pasan): cantidad por defecto/límites 1 y 20 con códigos únicos, tipos raros -> 400, cortesía inaccesible desde otro evento o con id inválido, compra real no manipulable por rutas de cortesías, anular dos veces -> 409 y enviar anulada -> 400, límites de `mapQuery` (200/201, no string, espacios).
- **Resultado:** `hecha` (backend verificado). Sin fallos que reportar.
- **Pendiente / observaciones:**
  - `[SEGURIDAD]` Cuentas de cobro por evento y cortesías (permisos solo-admin, tokens de Mercado Pago): el usuario debe aprobar antes de pasar a `cerrada`. `MEMORIA.md` ya advierte que nada detecta un token pegado en el evento equivocado.
  - Documentación (documentador): la nota de despliegue de `MEMORIA.md` habla de dos columnas nuevas (`Event.unlisted`, `Purchase.courtesy`) pero eeb96ad agrega una tercera, `Event.mapQuery`; hay que citarla para el paso con `DB_SYNC_ALTER`. `LEVANTAR-TIKETERA.md` dice 37 tests y son 244.
  - Frontend (paneles, mapa embebido, pie, `terminos.html`) sin tests automáticos: no hay framework de UI. Solo se revisó por lectura que `mapSrc` usa `encodeURIComponent` y que `esc()` se aplica al valor en el formulario. Falta prueba manual en navegador.

---

## Tandas de entradas (TT.xx) — 2026-11-10

Diseño: `PLAN.md` > «PLAN — Tandas de entradas secuenciales» (T-1..T-9, decisiones DT-1..DT-6). Ninguna es `[SEGURIDAD]`. TT.01 es `[MODELO]` (columna nueva `Lot.tierGroup`, **reemplazada por `Lot.afterPrevious` en TT.11**). Toda referencia a `tierGroup` / «grupo de tanda» / «Tanda de» en TT.01–TT.10 queda **REEMPLAZADA** por TT.11 (modelo de dos modos por lote).

Orden: TT.01 → TT.02 → (TT.03 ‖ TT.04) → TT.05 → (TT.06 ‖ TT.07) → TT.08 → TT.09. TT.05 se puede escribir en paralelo con TT.03/TT.04 (debe fallar antes). TT.03 y TT.04 tocan archivos distintos (`purchaseController.js` vs `lotController.js`/`eventController.js`/`eventRoutes.js`) pero ambos dependen de `utils/lots.js` de TT.02.

### TT.01 — Columna `Lot.tierGroup` [MODELO]
- **Agente:** dba · **Dependencias:** — · **Estado:** hecha (2026-11-10)
- **Nota de despliegue (para TT.09):** `Lot.tierGroup` es una columna nueva creada por `sequelize.sync({ alter })`: el deploy requiere `DB_SYNC_ALTER` sin definir o en `true`; con `false` el arranque se rompe. Poner `false` después. Los lotes existentes quedan con `tierGroup = null` (sin cambio de comportamiento). `migrateLots` no necesita cambios.
- **Descripción:** agregar `tierGroup: STRING(40)`, `allowNull: true`, default null, a `backend/models/Lot.js` con comentario (null = lote paralelo; mismo valor = cadena de tandas ordenada por `position`). Sin índice. Actualizar el comentario viejo «Una compra es siempre de un solo lote». Verificar que `migrateLots` no necesita cambios. Redactar la nota de despliegue (columna nueva → `DB_SYNC_ALTER` sin definir o `true` el día del deploy).
- **Aceptación:** `sequelize.sync({ force: true })` crea la columna en SQLite; la suite existente pasa sin cambios (`PURCHASE_HOLD_MINUTES= npm test`); lotes existentes quedan con `tierGroup = null`; nota de despliegue entregada para TT.09.

### TT.02 — `utils/tiers.js` y API pública con `locked`
- **Agente:** dev-backend · **Dependencias:** TT.01 · **Estado:** hecha (2026-11-10)
- **Descripción:** nuevo `utils/tiers.js` con `normalizeTierGroup(v)` (trim; `""`/null → null; clave de comparación en minúsculas) y `lockedLotIds(lots)` (función pura, regla de `PLAN.md` T-3: bloqueado si alguna tanda anterior de su cadena, por `position, createdAt, id`, tiene `ticketsAvailable > 0`). En `utils/lots.js`: `parseLotInput` acepta `tierGroup` (string 1–40 tras recortar, `""`/null = sin grupo, otro tipo → error); `withLots` agrega `locked` a cada lote y quita `tierGroup` si `!admin` (los lotes pasan a objetos planos con `toJSON()`).
- **Aceptación:** `GET /api/events/:id` de un evento sin grupos devuelve `locked: false` en todos los lotes y nada más cambia; con una cadena de 3 tandas (la 1.ª con cupo) devuelve `false, true, true`; visitante no recibe `tierGroup`, admin sí; `parseLotInput` rechaza `tierGroup` numérico o de 41 caracteres.
- **Notas:** `utils/tiers.js` (`lockedLotIds`, `normalizeTierGroup`, `tierKey`, `TIER_GROUP_MAX`) y tests en `test/tiersUnit.test.js`. `withLots` agrega `locked` y quita `tierGroup` si no es admin (el organizador tampoco lo ve). `parseLotInput` acepta `tierGroup` (normaliza; el setter del modelo SÍ corre en `lot.update(...)` de instancia y solo no corre en `Model.update` en masa; TT.04 usa `data.tierGroup` ya normalizado). Falta el rechazo en checkout (TT.03) y endpoints de escritura/reorden (TT.04).

### TT.03 — Checkout: rechazar tandas no activas dentro de la transacción
- **Agente:** dev-backend · **Dependencias:** TT.02 · **Estado:** hecha (2026-11-10) — requiere aprobación del usuario antes de cerrarse (cambia qué se puede vender)
- **Descripción:** en `createCheckoutSession` (`purchaseController.js`), ampliar `lotsToLock` con todos los lotes del evento que comparten `tierGroup` con algún lote pedido (sueltos o de packs); un único conjunto ordenado por id. Tras bloquear, calcular `lockedLotIds` con las filas bloqueadas; si algún lote pedido está bloqueado, devolver `{ locked: lot }` antes de los topes y de `reserveItems`, y responder **409** `{ success:false, code:"LOT_LOCKED", message:"La tanda «<nombre>» todavía no está a la venta. Actualizá la página y elegí de nuevo" }`. Sin desborde automático. No tocar la aprobación tardía del webhook (~l. 604): dejar un comentario de por qué no revalida tandas (DT-5).
- **Notas:** `purchaseController.js`: `lotsToLockAll` (pedidos + cadenas del mismo `tierGroup`, un solo conjunto ordenado por id), `lockedLotIds` con filas bloqueadas, 409 `LOT_LOCKED` antes de topes y reserva. Los ids de la cadena salen de la lectura previa de lotes (sin lock): si el admin cambia un `tierGroup` justo en ese instante podría evaluarse con la cadena anterior (deuda menor). Webhook tardío no revalida tandas (comentario en código). Tests: `test/tiersCheckout.test.js`.
- **Aceptación:** pedir una tanda bloqueada (suelta, por pack o mezclada en un carrito con un lote válido) → 409 `LOT_LOCKED`, sin compra creada y sin cambio de `ticketsAvailable` en ningún lote; la tanda activa y los lotes paralelos se compran como hoy; los tests de `cart`, `packs`, `limits`, `lots` siguen pasando.

### TT.04 — Admin API: grupo de tanda y reorden de lotes
- **Agente:** dev-backend · **Dependencias:** TT.02 · **Estado:** hecha (2026-11-10)
- **Descripción:** `addLot`/`updateLot` (`lotController.js`) y `createEvent` (`eventController.js`) guardan `tierGroup` normalizado; `LOT_UPDATE` audita el cambio (`tierGroup: {from,to}`). Nuevo `reorderLots` en `PUT /api/events/:eventId/lots-order` (`eventRoutes.js`, `protect, admin`, igual que las otras rutas de lotes) con `{ lotIds }`: debe traer exactamente todos los lotes del evento, sin repetidos (si no, 400); asigna `position = índice` en una transacción; auditoría `LOT_REORDER` (no estricta). Respuesta con los lotes ya ordenados y su `locked`.
- **Aceptación:** crear evento con lotes con `tierGroup` lo guarda; editar el grupo y quitarlo (`""`) funciona; reordenar cambia el orden de `GET /api/events/:id` y cuál tanda está activa; lista incompleta, con ids ajenos o repetidos → 400; staff/organizador/anónimo → 403/401 como el resto de rutas de lotes.
- **Notas:** `reorderLots` en `controllers/lotController.js`, ruta en `eventRoutes.js`. Body `{ order: [lotId...] }` (no `lotIds`). 400 si falta/sobra/repetido/ajeno o no es lista de strings; 404 evento inexistente; respuesta `{ success, event }` con `withLots(admin=true)`. Auditoría `LOT_REORDER` (`details.lots`, no estricta). `LOT_UPDATE` audita `tierGroup {from,to}`; `LOT_CREATE` incluye `tierGroup` si hay. Tests: `test/tiersAdmin.test.js`.

### TT.05 — Tests de tandas
- **Agente:** tester · **Dependencias:** TT.02–TT.04 (se pueden escribir antes) · **Estado:** hecha (2026-11-10)
- **Descripción:** nuevo `backend/test/tiers.test.js` (patrón habitual: SQLite en memoria, `PAYMENT_PROVIDER=mock`). Casos:
  1. Unitarios de `lockedLotIds`: sin grupos; una cadena; dos cadenas independientes; lotes paralelos mezclados; tanda con `quantity 0` salteada; desempate por `createdAt`; grupos «General» y « general » son la misma cadena.
  2. Evento existente sin grupos: compra igual que antes (regresión).
  3. Cadena T1/T2/T3: API pública `locked` = false/true/true; comprar T2 → 409 `LOT_LOCKED` sin cambios de cupo.
  4. Agotar T1 comprando todo su cupo → T2 queda `locked:false` y se compra; T3 sigue bloqueada.
  5. Agotar T1 con «Agotar» (`soldOut: true`) adelanta a T2.
  6. Reapertura: T1 agotada por una compra pendiente, se compra T2; vencer la pendiente (`releaseExpiredPurchases`) → T1 vuelve a `locked:false` y T2 a `locked:true`; la compra de T2 ya hecha no se toca.
  7. Carrito T1 (sus últimas 2) + T2 → 409 y nada reservado; carrito T1 + lote paralelo VIP → OK.
  8. Pack de un lote bloqueado → 409; pack de la tanda activa → OK.
  9. Aprobación tardía de una compra de T2 vencida cuando T1 recuperó cupo → se emiten las entradas (no revalida tandas).
  10. Reorden (`lots-order`) cambia la tanda activa; validaciones 400; permisos 401/403.
  11. `tierGroup` no aparece en la respuesta pública y sí para el admin.
- **Aceptación:** el archivo pasa completo y la suite entera pasa (`PURCHASE_HOLD_MINUTES= npm test`); cantidad de tests anotada aquí.
- **Notas (tester):** los casos del plan ya estaban repartidos en `tiersUnit`, `tiersCheckout` y `tiersAdmin`; se agregó `backend/test/tiersApi.test.js` (8 tests, e2e con SQLite y pasarela mock): `locked` en `GET /events` y `/events/:id` (público, staff, organizador, admin, por slug) sin `tierGroup`; cadena de 3 tandas pagada hasta completed (T2 se habilita, T3 sigue bloqueada); cupo liberado por vencimiento (T2 vuelve a bloquearse, 409 `LOT_LOCKED`, la compra ya hecha de T2 no se toca); «Agotar» (`soldOut`) por la API y reabrir subiendo `quantity`; pago tardío de tanda bloqueada emite entradas; eventos sin grupo; grupos «General»/« general » (y «GENERALES» como cadena aparte). Limitación: SQLite en memoria no admite transacciones simultáneas (`cannot start a transaction within a transaction`), así que la concurrencia real queda para TT.08 en Postgres; el test usa dos checkouts consecutivos.

### TT.06 — Página pública: tandas bloqueadas en gris
- **Agente:** dev-frontend · **Dependencias:** TT.02 (contrato `locked`), puede empezar con datos simulados · **Estado:** hecha (2026-11-10, sin verificar en navegador)
- **Notas (dev-frontend):** `lotBuyable` en `common.js`; `api()` ahora adjunta `err.code`. Tras 409 `LOT_LOCKED` se vacía el carrito, se recarga el evento y se muestra el mensaje. Tests en `backend/test/uiTiers.test.js`. Falta la prueba visual en navegador (criterios de aceptación) -> TT.08.
- **Descripción:** `common.js`: helper `lotBuyable(l)`. `index.html`: en `viewBuy` (`lotCard`, `packCard`, ajuste inicial de `cart`/`packCart`, `anyFree`, `stepQty`/`stepPack`) un lote `locked` no es comprable: tarjeta `.ev-lot.locked` sin stepper, precio atenuado, etiqueta «Próximamente» y texto «Se habilita al agotarse la tanda anterior»; packs de ese lote igual. `eventCard`: «Desde» y «Agotado» con `lotBuyable`. Ante 409 `LOT_LOCKED` en el checkout, mostrar el mensaje y recargar el evento. Estilos en `event.css` (bajo `body.ev`), contraste legible (no solo color: lleva texto).
- **Aceptación:** probado en el navegador con un servidor local (SQLite): evento con T1/T2/T3 muestra T1 comprable y T2/T3 en gris con «Próximamente» y sin selector; al agotar T1 desde el admin y recargar, T2 queda comprable y T1 «Agotada»; un evento sin tandas se ve igual que antes; el listado `/` muestra el precio de la tanda activa; `node --check` sin errores en los JS tocados.

### TT.07 — Panel admin: definir tandas y su orden
- **Agente:** dev-frontend · **Dependencias:** TT.04 · **Estado:** hecha (2026-11-10; falta probarla en navegador, ver TT.08)
- **Notas:** campo «Tanda de» + datalist, ↑/↓ (alta: reordena filas sin API; edición: `PUT lots-order` con todos los ids), etiquetas En venta/Próximamente/Agotada + tanda. Si un lote está bloqueado y agotado se muestra «Agotada». Los lotes nuevos se agregan al final. Tests: `backend/test/uiTiersAdmin.test.js`.
- **Descripción:** `adminGt/index.html`: campo «Tanda de» (texto con `datalist` de los grupos del evento; vacío = paralelo) en los lotes del formulario de creación y en cada lote de «Editar» (se guarda con el «Guardar» del lote); botones ↑/↓ que llaman a `PUT /events/:id/lots-order` con la lista completa y re-renderizan; etiqueta de estado por lote «En venta» / «Próximamente» / «Agotada»; texto de ayuda de `PLAN.md` T-6. La lista del evento en el panel muestra la etiqueta «Próximamente» en las tandas bloqueadas.
- **Aceptación:** probado en el navegador: crear un evento con 3 tandas del mismo grupo + un VIP sin grupo; reordenar con ↑/↓ cambia el orden y la tanda activa; cambiar/quitar el grupo se refleja al recargar; los errores 400 se muestran con `flash`.

### TT.08 — Verificación funcional y de concurrencia
- **Agente:** tester · **Dependencias:** TT.05, TT.06, TT.07 · **Estado:** pendiente
- **Descripción:** recorrido manual en el navegador de los criterios de TT.06 y TT.07 (incluido un evento existente sin tandas). Opcional pero recomendado: en Postgres local, N compras simultáneas de las últimas entradas de T1 mezcladas con compras de T2: ninguna compra de T2 entra mientras T1 tenga cupo libre al momento de bloquear, sin deadlocks y con el cupo cerrando exacto (asignadas − disponibles = vendidas + reservadas).
- **Aceptación:** resultados anotados aquí (qué se probó, en qué base, qué no se cubrió).
- **Sin probar (no hay navegador ni Postgres en el entorno del tester):** (1) todo lo visual de TT.06/TT.07 (gris, «Próximamente», sin stepper, etiquetas del admin, ↑/↓, `datalist`); solo hay tests de texto/estructura (`uiTiers`, `uiTiersAdmin`); (2) concurrencia real con Postgres (bloqueo `FOR UPDATE` de la cadena, sin deadlocks, cupo exacto); (3) el flujo de recarga tras 409 `LOT_LOCKED` en el navegador.
- **Checklist manual (usuario)** — `cd backend && DATABASE_URL=sqlite::memory: PAYMENT_PROVIDER=mock npm run dev`, abrir `http://localhost:5000/adminGt`:
  - [ ] Crear evento publicado con lotes T1/T2/T3 (tanda «General») + VIP sin tanda. En `/e/<slug>`: T1 y VIP comprables; T2/T3 en gris, «Próximamente», sin selector, precio visible.
  - [ ] En `/`: «Desde $» muestra el precio de T1; un evento viejo sin tandas se ve igual que antes.
  - [ ] Comprar todo T1 (pago mock): al recargar, T1 «Agotada», T2 comprable, T3 en gris.
  - [ ] Admin > editar > «Agotar» en T2: T3 se habilita; el admin muestra En venta / Próximamente / Agotada correcto.
  - [ ] ↑/↓ cambia el orden y la tanda activa; quitar o cambiar «Tanda de» se refleja al recargar; error 400 (grupo de más de 40 caracteres) sale en el aviso.
  - [ ] Con dos pestañas: dejar la página abierta, agotar T1 y volver a otra tanda bloqueada desde la pestaña vieja: al pagar sale el mensaje del 409 y la página se recarga.
  - [ ] Opcional, con Postgres (`DB_SSL=false`): lanzar compras simultáneas (T1 últimas entradas + T2); ninguna de T2 entra mientras T1 tenga cupo; sin deadlocks; asignadas − disponibles = vendidas + reservadas.

### TT.11 — Rediseño: dos modos por lote (`afterPrevious`) en vez de `tierGroup`
- **Agente:** dev-backend · **Dependencias:** TT.01–TT.05 · **Estado:** hecha (2026-11-10; backend y tests; el frontend lo hace `dev-frontend` aparte) — sin commit
- **Descripción:** el usuario pidió simplificar: cada lote es (A) «a la vez» (`afterPrevious=false`) o (B) «se activa después de que se agote la anterior» (`afterPrevious=true`). Se elimina `tierGroup` sin compatibilidad (no estaba en prod). Columna `Lot.afterPrevious` BOOLEAN not null default false. `lockedLotIds` (`utils/tiers.js`): por evento, orden `position, createdAt, id`; cadena = cabeza con `false` + lotes siguientes con `true`; un lote `true` está bloqueado si algún lote anterior de su cadena (cabeza incluida) tiene cupo; el primer lote del evento se trata como cabeza. `parseLotInput`: boolean estricto (400 si no), ausente = false en alta / sin tocar en edición. Checkout: consulta liviana `count(afterPrevious=true)`; si hay, bloquea todos los lotes del evento por id y calcula con filas frescas; mismo 409 `LOT_LOCKED`. Auditoría de `afterPrevious` donde estaba `tierGroup`. `withLots` oculta `afterPrevious` a no-admin y sigue enviando `locked`.
- **Nota de despliegue:** columna nueva → `DB_SYNC_ALTER` sin definir o `true` el día del deploy (con `false` el arranque se rompe).
- **Deuda/decisión:** reordenar con `lots-order` puede cambiar qué lotes forman cadena (calculado en vivo, aceptado). `normalizeTierGroup`, `tierKey` y `TIER_GROUP_MAX` se eliminaron. Frontend (`adminGt/index.html`, `panel.css`, tests `ui*`) pendiente de adaptar al campo `afterPrevious` (otro agente).
- **Tests:** `tiersUnit`, `tiersCheckout`, `tiersAdmin`, `tiersApi`, `tiersFixes` actualizados; casos nuevos: primer lote con `afterPrevious` es cabeza, lote paralelo en medio abre cadena nueva, `afterPrevious` no booleano → 400.
- **Frontend (dev-frontend, 2026-11-10, sin probar en navegador, sin commit):** `adminGt/index.html` y `panel.css`: selector por lote «Se vende a la vez» / «Se activa cuando se agote la anterior» (alta, editor, «Agregar un lote»), primer lote deshabilitado en «a la vez» (el alta lo reevalúa con ↑/↓/✕; el editor al re-renderizar), envía `afterPrevious` boolean; etiquetas En venta/Próximamente/Agotada + «Espera a la anterior»; quitados `tierGroup`, datalist, `tierOptions`, `refreshTierList`. Tests: `uiTiersAdmin.test.js`.

### TT.09 — Documentación y nota de despliegue
- **Agente:** documentador · **Dependencias:** TT.08 · **Estado:** hecha (2026-11-10; TT.08 sigue pendiente. Se documentó el modelo actual, `afterPrevious`, no `tierGroup`)
- **Descripción:** sección en `MEMORIA.md` (qué es una tanda, regla en vivo y reapertura, «Agotar» adelanta, 409 `LOT_LOCKED`, la aprobación tardía no revalida) con la nota: columna nueva `Lot.tierGroup` → `DB_SYNC_ALTER` sin definir o `true` el día del deploy. Una línea en `CLAUDE.md` (modelo de datos) sobre `tierGroup`/`locked`.
- **Aceptación:** `revisor-docs` confirma que coincide con el código.

### TT.10 — Correcciones de la revisión de tandas (dev-backend, 2026-11-10)
- **Hecho:** (1) `reorderLots` bloquea con FOR UPDATE todos los lotes del evento (order id ASC) antes de los UPDATE y valida `order` contra ese resultado. (2) checkout: ya no decide la cadena con la lectura previa; consulta liviana `Lot.count(tierGroup no nulo)` fuera de la transacción, dentro bloquea (un `findAll`, id ASC) todo el evento si hay tandas, o solo los lotes pedidos si no (conjunto idéntico al anterior); si tras bloquear aparece una tanda, bloquea todo el evento. Cadenas y `lockedLotIds` salen de datos frescos. Lote pedido borrado entre la validación y el bloqueo: 404 claro (antes 500). Se mantienen 409 `LOT_LOCKED` y el orden de chequeos. (3) `releaseStock` y `reserveItems` ordenan por `lotId`. Efecto menor: si falla la reserva, el lote informado como agotado es el primero por id, no el primero del carrito. (6) `withLots` ordena por position, createdAt, id. (5) comentario corregido (el setter sí corre en `lot.update` de instancia). (4) PLAN.md: body `{ order }` y archivos de test reales. (9) `LOT_DELETE` audita `tierGroup`.
- **Tests:** `backend/test/tiersFixes.test.js` (orden por id, reorden idempotente, lote inexistente -> 400).
- **Deuda:** SQLite ignora FOR UPDATE, así que no hay prueba de concurrencia/deadlock; queda para TT.08 en Postgres. La rama 404 (lote borrado en carrera) no tiene test automático.

---

## Estadísticas por tanda (ES.xx) — 2026-11-25

Diseño: `PLAN.md` > «PLAN — Estadísticas de ventas por tanda y por paquete» (E-1..E-8, decisiones DE-1..DE-8, dudas EQ-1..EQ-5). Sin cambios de modelo (ninguna es `[MODELO]`). `[SEGURIDAD]` en las que tocan el endpoint de compradores (datos personales, acceso del organizador): el usuario las aprueba antes de cerrarlas.

Orden: ES.01 ‖ ES.02 → ES.03 → ES.04 (ES.03 se puede escribir en paralelo con ES.02, contra el contrato E-4) → ES.05 → ES.06 → ES.07. ES.08 es aparte y espera la respuesta a EQ-4. ES.02 y ES.08 tocan archivos distintos.

### ES.01 — Diseño del bloque «Ventas por tanda»
- **Agente:** disenador-ux · **Dependencias:** — · **Estado:** hecha (2026-11-25)
- **Entregado:** `docs/ux/estadisticas-por-tanda.md` (wireframes de escritorio y celular, textos, HTML de referencia, reglas, estados, clases `.ss-*` y su CSS; validado contra E-4). Ojo para ES.04/ES.05: `showCourtesies` vale `true` por defecto y los paneles llaman `renderSalesStats(stats)` sin pasarlo, porque `ui.test.js` exige que `organizadorGt/index.html` no contenga «Cortesías» ni `courtesies`. Sin verificación visual en navegador.
- **Descripción:** wireframe y estilos para la pantalla Compradores de `/adminGt` y `/organizadorGt` (mismo diseño): tarjetas de totales (E-3) y, debajo, una tabla/lista por tanda con estado, asignadas, vendidas, recaudado, disponibles, ingresaron (y en letra chica en pago/devueltas) y su desglose sueltas/paquetes; grupos «Lote borrado», «Sin lote» y «Ajuste de redondeo». Contemplar celular (el organizador lo usa en la puerta), tandas con 0 ventas, nombres largos o repetidos, «vendida como», «ya no está a la venta». Reutilizar `panel.css`/`styles.css` (etiquetas `.tag`, `.card.stat`).
- **Aceptación:** wireframe y textos finales (en español) entregados en este archivo o en un `.md` indicado aquí; lista de clases CSS nuevas, si hay; validado contra el contrato `stats` de `PLAN.md` E-4 (no pide datos que no estén).

### ES.02 — `utils/salesStats.js` y `stats` en `GET /api/purchases/event/:eventId` [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** — · **Estado:** hecho, pendiente de test ES.03 y de aprobación del usuario [SEGURIDAD]
- **Notas dev-backend (2026-11-25):** `backend/utils/salesStats.js` (nuevo) y `getEventPurchases`, que toma lotes y packs con `withLots(event, { admin: true })`; ruta, middleware y modelos sin cambios. Precisiones sobre E-4: en los grupos `deleted` `position` es `null`, `name` es el `lotName` guardado más reciente (los otros nombres vendidos van en `soldAs`; «Sin nombre» si no hay ninguno) y el grupo aparece si tiene vendidas, en pago o devueltas; las filas de paquete van por tamaño y % ascendente. Deuda: compras, lotes y packs se leen sin transacción (un cambio simultáneo puede descuadrar un instante `quantity − available`). Corrección tras ES.06: si el cálculo falla, la respuesta es 200 con `purchases` y `stats: null` (se registra sin datos personales); `lockedIds` sale de `lot.locked` de `withLots`.
- **Descripción:** función pura `buildSalesStats({ lots, lockedIds, packs, purchases })` según `PLAN.md` E-3 (centavos enteros, agrupar por `lotId`, paquetes por `packSize`+`discountPercent`, compras viejas sin líneas, «Sin lote», lotes borrados, ajuste de redondeo). En `getEventPurchases`: sumar `lotId` a los `attributes` de `items` y `Tickets`; leer lotes del evento con el orden de `withLots` (`position, createdAt, id`), `lockedLotIds(lots)` y los `Pack` del evento; responder `stats` con la forma exacta de E-4. Sin tocar la ruta ni el middleware (`protect, eventManager`), sin agregar otros campos a `purchases`.
- **Aceptación:** la respuesta trae `stats` con la forma de E-4; `purchases` es igual a la anterior salvo `lotId` en `items` y `Tickets`; los invariantes de E-3 se cumplen con los datos de los tests existentes; la suite completa pasa (`PURCHASE_HOLD_MINUTES= npm test`); sin cambios de modelos.

### ES.03 — Tests del cálculo y del endpoint [SEGURIDAD]
- **Agente:** tester · **Dependencias:** ES.02 (se pueden escribir antes contra E-4; deben fallar sin ES.02) · **Estado:** hecha (2026-11-25), sin commit; pendiente de aprobación del usuario [SEGURIDAD]
- **Resultado QA (2026-11-25):** 34 tests nuevos: 22 en `salesStats.test.js` y 12 en `salesStatsApi.test.js` (casos 1 a 11, todos por e2e, más `stats: null` si el cálculo falla). Suite completa 363/363 (`PURCHASE_HOLD_MINUTES= npm test`). En una copia temporal sin `.env`: sin ES.02 fallan los dos archivos y 8 errores introducidos a propósito en `salesStats.js` se detectan. El caso 9 se armó por la API (ES.08 sin hacer: el borrado responde 200 aun con una compra en pago). Sin bugs en el cálculo ni en los permisos. No probado contra Postgres.
- **Descripción:** `backend/test/salesStats.test.js` (unitarios de la función pura) y `backend/test/salesStatsApi.test.js` (SQLite, `PAYMENT_PROVIDER=mock`). Casos mínimos:
  1. Evento con 2 tandas encadenadas + 1 paralela, 0 ventas: todas las tandas aparecen en orden con 0, estados En venta / Próximamente / En venta.
  2. Compra suelta, compra de pack, carrito suelta + pack del mismo lote, carrito de dos lotes: vendidas, paquetes (= entradas / N) y recaudado por fila.
  3. Pack editado (mismo tamaño, otro %) después de vender: dos filas; la del % viejo «ya no está a la venta» (`offered: false`); pack actual sin ventas aparece con 0.
  4. Precio con descuento que redondea (p. ej. $3.333 con 7 %): recaudado por fila en centavos exacto; Σ tandas + extras = Recaudado.
  5. Compra vieja sin `items` con `lotId` (creada directo en la base) suma a su tanda como suelta; compra sin `lotId` ni items va a «Sin lote».
  6. Cortesía: suma a `courtesies` e `admittable`, no a `sold` ni a ninguna tanda.
  7. `pending` suma a «En pago»; `failed` a nada; `refunded` (anular desde el panel) sale de vendidas/recaudado y suma a «Devueltas»; cuadre `quantity − available = sold + pending + refunded` por tanda.
  8. Lote renombrado: nombre actual + `soldAs`; dos lotes con el mismo nombre quedan separados.
  9. Lote borrado con ventas (vía carrito de dos lotes, DE-6): grupo `deleted: true` al final.
  10. `admitted` por tanda tras un check-in; entradas viejas sin `Ticket.lotId` usan el lote de la compra.
  11. Permisos: admin 200, organizador del evento 200 con el mismo `stats`, organizador de otro evento 403, staff 403, sin token 401.
- **Aceptación:** los dos archivos pasan y la suite completa pasa; cantidad de tests anotada aquí; si algún caso no se pudo armar (p. ej. el 9 si ES.08 ya bloquea el borrado), se anota cómo se cubrió (unitario).

### ES.04 — Render compartido y pantallas de Compradores
- **Agente:** dev-frontend · **Dependencias:** ES.01, ES.02 · **Estado:** hecha (2026-11-25), sin commit
- **Entregado:** `renderSalesStats(stats, { showCourtesies = false })` en `common.js`; `viewBuyers` de los dos paneles la llama, sin cálculo propio (solo `adminGt` pasa `{ showCourtesies: true }`) y suma `aria-label` al buscador y al filtro (diseño §7); CSS `.ss-*` del diseño al final de `panel.css`. El organizador sigue usando `eventById` solo para título, fecha, lugar e id.
- **Verificado:** `node --check`; suite completa 325/325 (`PURCHASE_HOLD_MINUTES= npm test`, con el ES.02 sin commitear en el árbol); script temporal (`vm`) con casos borde del diseño, salida de `buildSalesStats` y los dos paneles con y sin `stats`; Chromium headless con servidor propio (SQLite, pago mock), casos 2 y 3, en los dos paneles a 320/375/960, claro y oscuro: sin desborde horizontal en el bloque, mismos textos, teclado en desplegables y «Buscar comprador», 10 tandas y nombre de 60 caracteres. No probado: Firefox, Safari ni un celular real.
- **Corregido (2026-11-25):** los importes grandes ya no se parten, ni en la cifra «recaudado» de cada tanda ni en la tarjeta «Recaudado». CSS cambiado en `panel.css` y en el de `docs/ux/estadisticas-por-tanda.md`: totales en `flex` (cada tarjeta crece según su cifra), columna de recaudado `minmax(12rem,max-content)` (`auto` en celular) y `nowrap`. Medido en Chromium headless de 320 a 1024 px con `$49.999.995`, `$999.999.999` y `$49.999.995,5`: una línea, dentro de la tarjeta y sin desplazamiento horizontal; tests de interfaz 28/28.
- **Corregido tras la revisión ES.06 (2026-11-25):** el organizador no ve cortesías (ni tarjeta ni nota) hasta que el usuario decida (`PLAN.md` EQ-1, abierta); reemplaza lo anotado en ES.01 sobre `showCourtesies = true`. «de 1 vendida» concuerda. Test nuevo `backend/test/uiSalesStatsCourtesy.test.js` (panel del organizador y del admin con `courtesies > 0`, y plural); `ui.test.js` sin cambios. La respuesta de la API sigue trayendo `totals.courtesies` y «Ingresaron» sigue contando esas entradas.
- **Descripción:** en `frontend/common.js`, `renderSalesStats(stats, { showCourtesies })` que devuelve el HTML de tarjetas + bloque por tanda del diseño ES.01, con `esc()` en todo texto y `money()` en importes. En `adminGt/index.html` y `organizadorGt/index.html`, `viewBuyers` deja de calcular las tarjetas a mano y usa `stats` de la respuesta (borrar el cálculo duplicado; el organizador ya no depende de `eventById` para los números). La lista de compras, filtros, CSV y botones no cambian. Estilos nuevos en `panel.css` si hacen falta.
- **Aceptación:** ninguno de los dos HTML calcula «Entradas vendidas»/«Recaudado» por su cuenta (`grep` de `flatMap(p => p.Tickets).length` en `viewBuyers` sin resultados); los dos paneles llaman a `renderSalesStats`; un nombre de lote con `<b>` se ve como texto; `node --check frontend/common.js` sin errores; probado en el navegador con servidor local (SQLite, pago mock) en los dos paneles con el caso 2 y 3 de ES.03, o anotado como pendiente de prueba visual si no hay navegador.

### ES.05 — Test de interfaz
- **Agente:** tester · **Dependencias:** ES.04 · **Estado:** hecha (2026-11-25), sin commit; falta el recorrido manual en navegador (lista abajo)
- **Resultado QA (2026-11-25):** 32 tests nuevos en `backend/test/uiSalesStats.test.js`: `renderSalesStats` según el diseño ES.01 §4-§5 (incluye escape de HTML), los dos paneles (con datos, `stats: null` o ausente con la lista de compradores usable, error del pedido, recarga tras anular, sin cálculo propio) y un recorrido contra el servidor real (SQLite, pago mock) con los mismos números en admin y organizador y totales = suma de tandas. Suite completa 395/395 (`PURCHASE_HOLD_MINUTES= npm test`). En una copia temporal sin `.env`: con el frontend de `HEAD` (sin ES.04) fallan 30 de 32; 17 errores introducidos a propósito en el frontend se detectan (corrida sin el test del servidor real). Sin bugs encontrados. DOM simulado: no prueba aspecto, CSS ni teclado.
- **Lista de prueba manual:** servidor local propio en un puerto libre, con base SQLite nueva y `PAYMENT_PROVIDER=mock`. Datos: evento con organizador, 2 tandas encadenadas y 1 a la vez, un pack, compras pagadas (suelta, pack y carrito de dos tandas), una pendiente, una anulada, una cortesía y un check-in.
  - Cubierto por tests automáticos (DOM simulado; sin mirar en navegador por tester):
    - [x] Mismos totales y detalle por tanda en `/adminGt` y `/organizadorGt`; solo el admin ve cortesías.
    - [x] Totales = suma de tandas; recaudado de cada tanda = suma de su desglose.
    - [x] Sin `stats`: aviso, y la lista y el buscador siguen funcionando.
    - [x] Anular una compra actualiza los números.
  - Probado en Chromium headless por dev-frontend en ES.04 (no repetido en ES.05):
    - [x] 320, 375 y 960 px, claro y oscuro, sin desplazamiento horizontal en el bloque; 10 tandas y nombre de 60 caracteres.
    - [x] Teclado en desplegables y «Buscar comprador».
    - [x] Importes grandes en una sola línea (320 a 1024 px).
  - Pendiente de probar a mano:
    - [ ] Los dos paneles con el mismo evento lado a lado en un navegador real: números, estados y textos.
    - [ ] Check-in con el escáner y recarga: sube «Ingresaron» en el total y en su tanda.
    - [ ] «Buscar comprador» deja el buscador visible bajo la cabecera fija en celular.
    - [ ] Barra de avance y etiquetas legibles en claro y oscuro.
    - [ ] «Exportar CSV», «Copiar link», «Enviar mail» y «Anular» siguen funcionando.
    - [ ] Celular real, Firefox y Safari.
- **Descripción:** `backend/test/uiSalesStats.test.js` (mismo patrón `vm` que `uiTiers.test.js`): `renderSalesStats` con un `stats` de ejemplo muestra cada tanda, sus filas sueltas/paquete, «Lote borrado», «Sin lote», ajuste solo si ≠ 0, cortesías según la opción; escapa HTML; los dos paneles la usan. Recorrido manual (checklist para el usuario si no hay navegador): mismos números en admin y en organizador para el mismo evento; totales = suma de tandas.
- **Aceptación:** test en verde, suite completa en verde, checklist manual anotada aquí con lo probado y lo que no.

### ES.06 — Revisión del diff
- **Agente:** revisor · **Dependencias:** ES.03, ES.05 · **Estado:** hecha (2026-11-25), correcciones aplicadas (la aprobación [SEGURIDAD] de ES.02 y ES.03 sigue pendiente del usuario)
- **Descripción:** revisar ES.02 y ES.04 contra `PLAN.md` E-3/E-4: centavos enteros, agrupación por `lotId`, que no se agreguen datos personales ni se cambie el middleware de la ruta, `esc()` en el render, sin lógica de cálculo duplicada en los HTML.
- **Aceptación:** sin observaciones bloqueantes, o corregidas y re-verificadas por tester.

### ES.07 — Documentación
- **Agente:** documentador · **Dependencias:** ES.06 · **Estado:** hecha (2026-11-25), sin commit; pendiente de revisor-docs
- **Notas documentador (2026-11-25):** `MEMORIA.md` (sección nueva al final, sin tocar lo que ya estaba: definiciones, `stats: null`, EQ-1, DE-6), `CLAUDE.md` (una viñeta en Arquitectura) y `PLAN.md` E-4 (`stats: null`).
- **Descripción:** `MEMORIA.md` (entrada en el historial: qué muestra la pantalla, definición de cada métrica, cambio de «Entradas vendidas» del organizador sin cortesías, «Lote borrado»/«Sin lote»/ajuste) y `CLAUDE.md` (una línea: `GET /api/purchases/event/:id` trae `stats` calculado en `utils/salesStats.js`, render en `common.js`). Luego `revisor-docs` lo contrasta con el código. **No pisar cambios ajenos sin commitear en `MEMORIA.md`.**
- **Aceptación:** `revisor-docs` confirma que coincide con el código.

### ES.08 — No permitir borrar un lote con ventas en carrito (opcional, espera EQ-4)
- **Agente:** dev-backend · **Dependencias:** respuesta del usuario a EQ-4 · **Estado:** pendiente (bloqueada)
- **Descripción:** en `lotController.deleteLot`, además de `Purchase.count({ lotId })`, contar `PurchaseItem` con ese `lotId` (hoy un lote vendido solo en compras de varias líneas se puede borrar y sus ventas quedan huérfanas). Test en `lots.test.js` o nuevo.
- **Aceptación:** borrar un lote con una línea `PurchaseItem` (cualquier estado de compra) responde 400 con el mensaje actual; un lote sin ventas se sigue borrando; suite en verde.

---

## Compradores paginado (PC.xx) — 2026-11-25

Diseño: `PLAN.md` > «PLAN — «Compradores» paginado y totalizadores de ventas guardados (versión 2)» (P-1..P-10, decisiones DP-1..DP-10). **Versión 2 (2026-11-25): el usuario eligió totalizadores guardados**; reemplaza las tareas PC.02-PC.11 de la versión 1 (agregación SQL). PC.01 se conserva. Se construye encima de ES.xx (sin commit en `main`): no pisar ese trabajo. PC.02 es `[MODELO]` (tabla nueva `SalesTotals` + 4 índices; sin columnas nuevas en tablas existentes: `sync` los crea con `DB_SYNC_ALTER=false`). `[SEGURIDAD]` en lo que toca rutas de compradores (datos personales, acceso del organizador) y transacciones de dinero (webhook, anulaciones): el usuario las aprueba antes de cerrarlas.

Orden: (PC.01 ‖ PC.02) → PC.03 → PC.04 → PC.05 → PC.06 → PC.07 → PC.08 → (PC.09 ‖ PC.11) → PC.10 → PC.12 → PC.13 → PC.14. PC.04-PC.07 tocan `purchaseController.js`: mismo agente `dev-backend`, en ese orden. PC.08 se puede escribir en paralelo desde PC.03 (debe fallar antes). PC.09 puede empezar con datos simulados con PC.01 y el contrato P-5.

### PC.01 — Diseño de la paginación, la búsqueda y la exportación
- **Agente:** disenador-ux · **Dependencias:** — · **Estado:** pendiente
- **Descripción:** en Compradores de `/adminGt` y `/organizadorGt` (mismo diseño): paginador (Anterior / «Página X de Y» / Siguiente, o lo que el diseño justifique), texto «N compras · mostrando a–b», ubicación respecto de las tarjetas de `stats` y de la tabla, comportamiento del buscador (búsqueda en el servidor con espera de ~300 ms, indicador de «Buscando…»), cambio de filtro → página 1, estados cargando / sin resultados / error de la lista sin perder las estadísticas, estado del botón «Exportar CSV» mientras baja y si falla, y si hace falta un «Actualizar» de estadísticas con la hora `generatedAt`. Celular (el organizador lo usa en la puerta), teclado y lector de pantalla (`aria-live` para el total).
- **Aceptación:** wireframes y textos finales en español en `docs/ux/compradores-paginado.md`; clases CSS nuevas listadas; validado contra `PLAN.md` P-2 y P-6 (no pide datos que la API no da).
- **Nota (versión 2 del plan):** alcance sin cambios. Las referencias del contrato pasan a `PLAN.md` P-5 (API: la búsqueda va por POST, invisible para el diseño; `/stats` trae `generatedAt`) y P-7 (frontend).

### PC.02 — Tabla `SalesTotals` e índices [MODELO]
- **Agente:** dba · **Dependencias:** — · **Estado:** hecha (2026-11-25), sin commit; Postgres sin probar (PC.12)
- **Descripción:** modelo `backend/models/SalesTotal.js` según `PLAN.md` P-2 (columnas, defaults 0, `bucket` STRING(200), índice único `sales_totals_event_bucket (eventId, bucket)`), registrado donde se cargan los modelos para que `sync` lo cree. Índices con nombre en los modelos existentes: `purchases_event_created_id` (`Purchase`: `eventId, createdAt, id`), `purchase_items_purchase_id`, `tickets_purchase_id`. Sin `concurrently`, sin columnas nuevas en tablas existentes. Nota de despliegue para PC.14 (tabla e índices creados por `sync` con `DB_SYNC_ALTER=false`, bloqueo breve, deploy fuera de pico, consulta de solo lectura previa para descartar índices equivalentes).
- **Aceptación:** `sync({ force: true })` en SQLite crea la tabla y los 4 índices (`showIndex`); un segundo `sync()` sin `alter` sobre esa base no duplica ni falla; en una base SQLite con las tablas viejas ya creadas, `sync()` sin `alter` agrega la tabla y los índices sin tocar columnas; suite en verde (`PURCHASE_HOLD_MINUTES= npm test`); nota entregada aquí.
- **Resultado:** `SalesTotal.js`, 3 índices en `Purchase`/`PurchaseItem`/`Ticket` y registro en `server.js`. En SQLite (memoria y bases temporales) la tabla y los 4 índices se crean con y sin `alter`, en base nueva y sobre tablas viejas (sin `alter`: columnas y filas intactas). 395/395 en una copia del backend sin `.env`. Detalle en `docs/datos.md`.
- **Nota de despliegue (para PC.14):** `sync` crea la tabla y los índices también con `DB_SYNC_ALTER=false` (no tocar la variable). `CREATE INDEX` bloquea un momento las escrituras: desplegar fuera de pico, sin `concurrently`. Antes, consulta de solo lectura para descartar índices equivalentes: `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename IN ('Purchases','PurchaseItems','Tickets','SalesTotals') ORDER BY 1, 2;`. Reversión: volver al código anterior alcanza; los `DROP` están en `docs/datos.md` (en producción, solo con confirmación del usuario).
- **Aviso SQLite:** `SalesTotal` ignora `alter` solo en SQLite (si no, el segundo arranque dejaba `eventId` y `bucket` únicos por separado). Con datos cargados usar `DB_SYNC_ALTER=false`: con `alter` se vacían compras, líneas y entradas (igual que antes de PC.02; relevante para PC.11).

### PC.03 — Módulo `utils/salesTotals.js`: reglas, transiciones, upsert, reconstrucción [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** PC.02 · **Estado:** hecha (2026-11-25), sin commit; faltan tests PC.08 y la aprobación del usuario [SEGURIDAD]
- **Descripción:** según `PLAN.md` P-3: `contributionOf` pura (reglas E-3, centavos enteros, claves `bucket` canónicas); `recordPurchaseTransition(purchase, from, to, transaction)` y `recordTicketUse(ticket, purchase, transaction)` con upsert `ON CONFLICT … DO UPDATE SET x = x + excluded.x` por `bind`, cabecera primero y cubetas ordenadas por `bucket`, `version + 1`, `lastSaleAt` con `GREATEST`/`MAX` según dialecto; `rebuildEvent(eventId, { repair })` (bloquea la cabecera, recorre compras en tandas de 200, devuelve diferencias sin datos personales, repara si se pide, audita `SALES_TOTALS_REPAIR` y loguea `TOTALES_DESCUADRADOS`); `initSalesTotals()` (eventos con compras y sin cabecera). Script `backend/scripts/totalsCheck.js` + `npm run totals:check -- [--event id] [--repair]`. Sin llamadas desde controladores todavía.
- **Aceptación:** unitarios de `contributionOf` para cada estado y tipo de compra (suelta, pack, carrito, vieja sin líneas, sin lote, cortesía, cortesía anulada, fallida); `recordPurchaseTransition` aplicado en cadena `null→pending→completed→refunded` da lo mismo que `rebuildEvent`; `rebuildEvent` dos veces seguidas deja las mismas filas; funciona en SQLite (el código de Postgres queda para PC.12).
- **Notas dev-backend:** `backend/utils/salesTotals.js` (nuevo), `backend/scripts/totalsCheck.js` (nuevo), `npm run totals:check`. `contributionOf` devuelve un `Map` vacío para `failed`; `ticketCounts` = `[{ lotId, total, used }]` por `Ticket.lotId`. La verificación sin reparar toma la cabecera y **revierte** la transacción (así no crea cabeceras que harían saltear la carga inicial). Reparar solo escribe filas distintas: dos reconstrucciones seguidas no cambian nada (ni `version`). Las diferencias comparan contadores (`lastSaleAt` se corrige al reparar pero no se informa) y se informan sin el nombre del lote. `SALES_TOTALS_REPAIR` se audita después del commit, solo al reparar diferencias (no en la carga inicial ni en la migración). `totals:check` sale con 0 (limpio o reparado), 1 (diferencias) o 2 (error). `recordTicketUse` no suma si la compra no está `completed`.
- **Deuda:** la rama Postgres (`GREATEST`, `bind`, bloqueos) no se probó (PC.12). La lectura por keyset supone `createdAt` con precisión de milisegundos (lo que escribe Sequelize). Tras revertir y volver a desplegar sin borrar la tabla hay que correr `totals:check -- --repair` (`docs/datos.md`).

### PC.04 — Llamar al módulo en cada punto de escritura [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** PC.03 · **Estado:** hecha (2026-11-25), sin commit; faltan tests PC.08 y la aprobación del usuario [SEGURIDAD]
- **Descripción:** los 12 puntos de `PLAN.md` P-4, dentro de la transacción existente y como último paso: checkout (`null→pending`); `catch` de la pasarela en el checkout (bloquear la compra, revalidar `pending`, `pending→failed`); webhook (`pending→completed`, `failed→completed` tardío, `pending→failed`); `voidPurchase` (`completed→refunded`, una vez para webhook, panel y cortesía); `releaseExpiredPurchases`; `createCourtesy`; `applyScan` solo si el `UPDATE` condicional afectó 1 fila; `migrateEventsToLots` → `rebuildEvent(repair)` del evento migrado. `server.js`: `initSalesTotals()` antes de `listen` (si falla, no arranca) y rechequeo único a los `SALES_TOTALS_RECHECK_MINUTES` (defecto 10, `.env.example`) con `unref()`. No cambiar respuestas ni auditorías existentes.
- **Aceptación:** la suite completa sigue en verde (los tests que siembran compras a mano llaman al helper de reconstrucción); después de cada operación de P-4 las filas coinciden con `rebuildEvent` (sin diferencias); webhook repetido, doble anulación, escaneo repetido y vencimiento + pago tardío no duplican.
- **Notas dev-backend:** llamadas en `purchaseController.js` (checkout, falla de pasarela, webhook, `voidPurchase`), `courtesyController.js`, `checkinController.js`, `utils/purchases.js`, `utils/migrateLots.js`; `server.js` corre `initSalesTotals()` antes de `listen` y el rechequeo diferido (`SALES_TOTALS_RECHECK_MINUTES` en `.env.example`). Cambio de comportamiento: si falla la pasarela, la compra pasa a `failed` solo si sigue `pending` (antes podía liberar dos veces el cupo). En las anulaciones la auditoría estricta se inserta después de los totalizadores (la transición va dentro de `voidPurchase`, como pide P-4; el insert de auditoría no bloquea filas compartidas). Los tests viejos que siembran compras a mano no necesitaron la reconstrucción salvo los casos 5 y 10 de `salesStatsApi.test.js`.

### PC.05 — `GET /api/purchases/event/:eventId/stats` (lee filas, no calcula) [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** PC.04 (mismo archivo) · **Estado:** hecha (2026-11-25), sin commit; faltan tests PC.08 y la aprobación del usuario [SEGURIDAD]
- **Descripción:** según `PLAN.md` P-5: `{ success, generatedAt, rows, lots, packs }` con `req.managedEvent`; filas del evento por el índice único (BIGINT a número), lotes con `withLots` (sin `afterPrevious`) y packs; `rows: null` con 200 si falla la lectura (log sin datos personales); `Cache-Control: no-store`; ruta con `protect, eventManager`.
- **Aceptación:** 3 consultas por pedido sin importar la cantidad de compras (contadas con `logging` de Sequelize), ninguna sobre `Purchases`, `PurchaseItems` ni `Tickets`; sin `GROUP BY`/`SUM` en SQL; permisos admin 200, organizador propio 200, organizador ajeno 403, evento sin organizador 403, staff 403, sin token 401, evento inexistente 404.
- **Notas dev-backend:** `getEventSalesTotals`. Cada fila trae además `lastSaleAt` (lo necesita P-7 para «Lote borrado»); no viajan `version`, `bucket` ni ids de fila. Contrato en `docs/api.md`. `GET /event/:id` ya no trae `stats`: se adaptaron `salesStatsApi.test.js` (mismos casos 1-11, ahora sobre `/stats`, comparando con `buildSalesStats`; permisos ampliados a las 4 rutas; «stats: null» pasa a «rows: null») y el recorrido real de `uiSalesStats.test.js`, con el puente temporal `backend/testHelpers/salesStatsFromRows.js` (PC.08/PC.10: reemplazarlo por `salesStatsFromTotals` de `common.js` y borrarlo).

### PC.06 — `POST /api/purchases/event/:eventId/list` paginado y alias GET [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** PC.05 (mismo archivo) · **Estado:** hecha (2026-11-25), sin commit; faltan tests PC.08 y la aprobación del usuario [SEGURIDAD]
- **Descripción:** según `PLAN.md` P-5: `utils/buyersQuery.js` (body con tipos estrictos, `pageSize` con tope 20, `status`, `q` ≤ 100, escape de `!`, `%`, `_` con `ESCAPE '!'`, `EXISTS` sobre `Tickets`, todo por `replacements`/`bind`); `count` + ids sin includes (`createdAt DESC, id DESC`, `limit/offset`) + compras con los includes y atributos de hoy sin `limit`; `{ success, purchases, page, pageSize, total, totalPages }`, `no-store`. `GET /event/:eventId` pasa a ser el alias sin body (sin `stats`). Logger de desarrollo con `req.path`.
- **Aceptación:** misma forma de cada compra que hoy; 25 compras → 20 + 5 sin repetidos ni faltantes, orden estable con `createdAt` empatados; `pageSize: 50` → 20; `page: 0`, `page: "2"`, `status: "x"`, `q` de 101 caracteres o no texto → 400; `q` con `%`, `_`, `!`, `'`, `\` busca literal; `q` nunca aparece en el log; ≤ 4 consultas por pedido; permisos como PC.05; `checkin.test.js` y `organizer.test.js` pasan.
- **Notas dev-backend:** `utils/buyersQuery.js`, `listEventPurchases`, alias `GET /event/:id`, `Cache-Control: no-store` en las 4 rutas (también errores), logger con `req.path`. 3 consultas por página (2 si está vacía), además de las de autenticación y evento. `q`: el tope de 100 se cuenta antes de recortar; se rechaza el carácter nulo. Los errores de estas rutas se registran solo con tipo y código (sin SQL ni valores). Deuda anterior, sin tocar: en desarrollo el envío de mail inactivo escribe el email en la consola, y un JSON mal formado se registra con su fragmento en el manejador general.
- **Ojo:** hasta PC.09 los paneles muestran solo las 20 compras más nuevas (de cualquier estado), sin estadísticas, y su CSV sale incompleto: **no desplegar el backend sin PC.09**.

### PC.07 — `GET /api/purchases/event/:eventId/export` CSV auditado [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** PC.06 (mismo archivo) · **Estado:** hecha (2026-11-25), sin commit; faltan tests PC.08 y la aprobación del usuario [SEGURIDAD]
- **Descripción:** según `PLAN.md` P-5: `utils/buyersCsv.js` (celdas seguras contra fórmulas, filas por entrada, fechas `es-AR` / `America/Argentina/Buenos_Aires`, textos de estado); lectura por keyset en tandas de 200 y streaming; cabeceras `text/csv; charset=utf-8`, `Content-Disposition` saneado, `no-store`; error a mitad → `res.destroy()`; auditoría `PURCHASES_EXPORT` (no estricta, `details: { rows }`, sin datos personales).
- **Aceptación:** con 450 compras el CSV trae todas las entradas una sola vez, en orden, con BOM, `;` y CRLF; `=HYPERLINK(...)`, `+1`, `-2`, `@x` y tabulación inicial salen con `'`; comillas duplicadas; hora de Argentina aunque el proceso corra con `TZ=UTC`; un registro `PURCHASES_EXPORT` por descarga sin email ni nombres; permisos como PC.05.
- **Notas dev-backend:** `utils/buyersCsv.js` y `exportEventPurchases`. Fechas con `hourCycle: "h23"`: el `es-AR` de Node escribe las 22:05 como «10:05» sin a. m./p. m. Auditoría con `result: "failure"` y las filas enviadas si la descarga se corta o falla a mitad; un fallo antes de empezar responde 500 y no audita.
- **Verificado (PC.03-PC.07):** script temporal fuera del repo (SQLite en memoria, 10 casos: reglas, cada fila de P-4 contra la reconstrucción y `buildSalesStats`, idempotencia, carga inicial, rechequeo, consultas, búsqueda literal, permisos, CSV de 450 compras igual byte a byte al que armaba el navegador) y arranque real del servidor sobre una base SQLite temporal nueva con `DB_SYNC_ALTER=false`.

### PC.08 — Tests del backend [SEGURIDAD]
- **Agente:** tester · **Dependencias:** PC.03-PC.07 (se pueden escribir antes contra el plan) · **Estado:** hecha (2026-11-25), sin commit; pendiente de aprobación del usuario [SEGURIDAD]
- **Resultado QA (2026-11-25):** 81 tests nuevos: `salesTotals.test.js` 25, `salesTotalsWrites.test.js` 23, `buyersList.test.js` 20, `buyersCsv.test.js` 13; `salesStatsApi.test.js` (12) usa `salesStatsFromTotals` de `common.js`. Helpers en `testHelpers/buyersHarness.js` y `frontendStats.js`. Suite completa 477: 476 pasan, 0 fallan, 1 `todo` (`PURCHASE_HOLD_MINUTES= npm test`; después se sumó una aserción en un caso de `contributionOf`, verificada aparte). En copias temporales, 14 errores introducidos a propósito (cada punto de P-4, revalidación, transacción y dos reglas) hacen fallar los tests. **Bug (marcado `todo`):** en SQLite la búsqueda no encuentra un nombre con mayúscula acentuada ni escribiéndolo igual («Ángel»); `docs/api.md` dice que sí. Falta verlo en Postgres (PC.12). `testHelpers/salesStatsFromRows.js` quedó sin uso y sin borrar (permiso denegado). La suite tarda bastante más: los tests de `totals:check` y de arranque lanzan procesos reales. No probado: Postgres ni concurrencia real.
- **Descripción:** `salesTotals.test.js`, `salesTotalsWrites.test.js`, `buyersList.test.js`, `buyersCsv.test.js`; adaptar `salesStatsApi.test.js` a `/stats` (mismos casos 1-11 de ES.03, comparando `salesStatsFromTotals` de `common.js` cargado con `vm` contra `buildSalesStats`). Casos: (1) **frescura** tras cada fila de P-4 (el 2 con la pasarela mock fallando; el 11 online y por sync offline); (2) **idempotencia**: webhook aprobado dos veces, devolución dos veces, doble anulación por panel y de cortesía, mismo código escaneado dos veces y desde dos dispositivos, vencimiento seguido de pago tardío (con y sin cupo); (3) **oráculo**: datos variados → `salesStatsFromTotals(/stats)` `deepStrictEqual` `buildSalesStats(todas las compras)`, e incremental = `rebuildEvent`; (4) **detección**: modificar una fila a mano → `totals:check` informa la cubeta y `--repair` la corrige; (5) `initSalesTotals` dos veces no cambia nada; evento con compras sembradas antes de la tabla queda bien; (6) consultas contadas de `/stats` y `/list` con 5 y 200 compras; (7) lista, búsqueda, CSV y permisos de las tres rutas + alias, con `no-store`.
- **Aceptación:** todo en verde y suite completa en verde; cantidad de tests anotada aquí; en una copia temporal, introducir a propósito un punto de escritura sin llamar al módulo hace fallar (1) o (3).

### PC.09 — Paneles: `salesStatsFromTotals`, lista paginada, búsqueda y CSV
- **Agente:** dev-frontend · **Dependencias:** PC.01, PC.05-PC.07 · **Estado:** hecha (2026-11-25), sin commit
- **Entregado:** `common.js`: `salesStatsFromTotals` y la pantalla «Compradores» compartida (`showBuyers`: estadísticas y lista con pedidos separados, búsqueda, filtro, paginador, estados, «Actualizar», anular y CSV por `/export` con `fetch` autenticado); cada panel aporta encabezado, pie, `renderSalesStats` y la etiqueta «Cortesía» (solo admin); `go()` llama `closeBuyers()`. `panel.css`: estilos `.bl-*` del diseño. Se borraron el filtrado, la búsqueda y el CSV del navegador.
- **Decisiones y desvíos:** regla CSS agregada (también en `docs/ux/compradores-paginado.md`): `.bl-results .table-wrap { position:relative }`, sin ella los textos `.ss-sr` de la tabla ensanchaban la página entre 561 px y ~900 px. Al usar «Reintentar estadísticas» (el diseño no fija destino) el foco pasa al bloque de estadísticas. El CSS va tal cual el diseño.
- **Verificado:** `node --check`; suite completa 444/444 (con los tests de PC.08 que había en ese momento en el árbol); tests de interfaz 65/65 (adaptados lo mínimo `uiSalesStats.test.js` y `uiSalesStatsCourtesy.test.js`; los casos nuevos quedan para PC.10); `salesStatsApi.test.js` 12/12 reemplazando en memoria el puente `testHelpers/salesStatsFromRows.js` por `salesStatsFromTotals` (coincide con `buildSalesStats`). Chromium headless con servidor propio en puerto libre (SQLite en memoria, pago mock, datos propios, no los de PC.11): los dos paneles, paginado, búsqueda, respuesta vieja, errores, `rows: null`, anular la última fila de la última página, CSV igual byte a byte, descarga cortada, 401, salir con un pedido en vuelo, teclado, y 320/375/560/561/960 px en claro y oscuro. No probado: Firefox, Safari ni un celular real.
- **Pendiente:** PC.08/PC.10: usar `salesStatsFromTotals` en `salesStatsApi.test.js` y borrar el puente (no lo toqué). Ya estaban antes: a 960 px, con emails largos, la tabla se desplaza y «Anular» queda cortado; en oscuro «Ver entradas» usa el azul por defecto del navegador, con poco contraste.
- **Corregido tras PC.10 (2026-11-25):** si un cambio de página falla o llega sin compras, el foco va a «Reintentar» o a `#bStatus` (diseño §9) y se quitó el `todo` del test; en el organizador, abrir «Compradores» de un evento no cargado muestra «No se encontró el evento. Entrá de nuevo desde «Mis eventos».». Probado en DOM simulado, no en navegador.
- **Descripción:** según `PLAN.md` P-7 y el diseño de PC.01: `salesStatsFromTotals({ rows, lots, packs })` en `common.js` → objeto E-4 para el `renderSalesStats` actual (solo sumas de presentación); `viewBuyers` pide `/stats` y `POST /list` (`status: "completed"`) en paralelo; `loadBuyersPage` solo pide `/list` (espera ~300 ms, página 1 al filtrar/buscar, descarta respuestas viejas); paginador; descarga autenticada para `/export`; «Anular» recarga `/stats` y la página actual; borrar filtrado, búsqueda y CSV del navegador. El organizador sigue sin ver «Cortesías». `esc()` en todo texto.
- **Aceptación:** `node --check` de los JS tocados; ningún HTML filtra ni busca compras ni arma CSV; paginar no vuelve a pedir `/stats`; `rows: null` muestra el aviso y la lista funciona; probado en el navegador con el servidor local de PC.11 (o anotado como pendiente de prueba visual).

### PC.10 — Tests de interfaz
- **Agente:** tester · **Dependencias:** PC.09 · **Estado:** hecha (2026-11-25), sin commit; 1 bug de accesibilidad abierto (marcado `todo`) y falta el recorrido manual (lista abajo)
- **Resultado QA (2026-11-25):** 75 tests nuevos en `backend/test/uiBuyersPage.test.js` (DOM simulado en `testHelpers/buyersDom.js`): apertura, paginador, búsqueda y filtro, respuestas viejas, salir de la pantalla, errores y reintentos, «Actualizar», anular, CSV, filas, `salesStatsFromTotals` y un recorrido contra el servidor real (21 compras pagas y 1 pendiente) en los dos paneles. `uiSalesStats.test.js` y `uiSalesStatsCourtesy.test.js` ya venían adaptados de PC.09 y no se tocaron; en `ui.test.js` se quitó la ruta simulada vieja, que no se usaba. Suite completa 556: 555 pasan, 0 fallan, 1 `todo` (`PURCHASE_HOLD_MINUTES= npm test`). Una corrida anterior tuvo 1 fallo en «arranque real: si la carga inicial falla» mientras se editaban `utils/salesTotals.js` y su test; la repetición, sin cambios durante la corrida, pasó. En copias temporales sin `.env`, 25 errores introducidos a propósito en el frontend se detectan (sin el recorrido con servidor real).
- **Bug (marcado `todo`, para dev-frontend):** si falla un cambio de página, o la respuesta llega sin compras, el paginador se oculta con el botón enfocado y el foco del teclado se pierde (diseño §9: nunca al inicio del documento). Pasos: «Compradores» con más de 20 compras, cortar la red, activar «Siguiente» con el teclado. Esperado: foco en `#bStatus` o «Reintentar». En `common.js` > `loadBuyersPage`, el foco se mueve solo cuando llegan filas. Visto en el DOM simulado; sin confirmar en un navegador.
- **Lista de prueba manual:** servidor local con la demo (`docs/demo-local.md`), en `/adminGt` y `/organizadorGt`.
  - Cubierto por tests automáticos (DOM simulado, sin mirar en navegador por tester):
    - [x] Páginas de hasta 20, textos «mostrando a–b», botones deshabilitados en los extremos; paginar no vuelve a pedir estadísticas.
    - [x] Búsqueda (1-2 letras no buscan solas, 3 esperan 300 ms, Enter busca ya), filtro, vacíos y sus botones.
    - [x] Errores de lista y de estadísticas por separado, reintentos, sesión vencida.
    - [x] «Actualizar», anular la última fila de la última página, estados de «Exportar CSV».
    - [x] El organizador no ve cortesías en las estadísticas.
  - Anotado por dev-frontend en PC.09 con Chromium headless (no repetido en PC.10):
    - [x] Los dos paneles a 320, 375, 560, 561 y 960 px, claro y oscuro; teclado; CSV igual byte a byte y descarga cortada.
  - Pendiente de probar a mano:
    - [ ] 48 compras pagas en 3 páginas; al cambiar de página la pantalla vuelve al título «Compras» sin que lo tape la cabecera.
    - [ ] Buscar por nombre, email, lote y código; tecla «Buscar» del teclado del celular y cruz para limpiar el campo.
    - [ ] Con la red cortada desde el navegador: avisos, «Reintentar» y recuperación.
    - [ ] Anular una compra y escanear una entrada, y «Actualizar»: cambian la lista y los totales.
    - [ ] «Exportar CSV» y abrirlo en Excel (acentos, columnas, hora de Argentina); descargarlo también desde un celular.
    - [ ] «Ver entradas», «Copiar link» y «Enviar mail».
    - [ ] Recorrido solo con teclado y con lector de pantalla.
    - [ ] Celular real, Firefox y Safari.
  - Ya conocidos (PC.09): a 960 px con emails largos la tabla se desplaza y «Anular» queda cortado; en oscuro «Ver entradas» tiene poco contraste. Búsqueda de mayúsculas acentuadas en SQLite: ver PC.08.
- **Descripción:** adaptar `uiSalesStats.test.js`, `uiSalesStatsCourtesy.test.js` y el mock de `ui.test.js` a `/stats` + `POST /list`; nuevo `uiBuyersPage.test.js` (`vm`): paginador (primera, intermedia, última, única, vacía), body de búsqueda y filtro, respuesta vieja descartada, `/stats` una vez por apertura y otra tras «Anular», `/export` con `Authorization`, organizador sin cortesías; unitarios de `salesStatsFromTotals` (filas en 0 ignoradas, lote borrado, nombres distintos, pack con % viejo, packs = entradas / tamaño). Checklist manual para el usuario.
- **Aceptación:** tests y suite completa en verde; checklist anotada aquí con lo probado y lo que no.

### PC.11 — Entorno local para probar y guion de Postgres [SEGURIDAD]
- **Agente:** devops · **Dependencias:** PC.07 · **Estado:** hecha (2026-11-25), sin commit; guion sin probar en Postgres ni Windows (PC.12); falta la prueba visual de los paneles y la aprobación del usuario [SEGURIDAD] (los scripts crean usuarios de prueba y firman en memoria una sesión de admin, solo contra bases locales de prueba)
- **Entregado (devops):** `npm run seed:demo -- --db <base de prueba>` (`scripts/seedDemo.js`, protecciones en `scripts/lib/localTestEnv.js`: solo `.sqlite` o Postgres en localhost con «demo/prueba/test» en el nombre, nunca producción ni datos de pasarela real, sin `.env`, sin `alter`; límites por IP en 0 solo dentro del proceso del script); `docs/demo-local.md`; `docs/postgres-totalizadores.md` con `scripts/volumeData.js`, `explainCompradores.sql`, `concurrencyCheck.js` y `deployWriter.js`. Además del plan: tercera tanda (General 3, cerrada) y segundo pack. En PG 16+ no existe `SHOW lc_ctype`: el guion consulta `pg_database.datctype`.
- **Verificado (devops, SQLite en `/tmp`):** demo en base nueva y en una creada con `origin/prod` (60 compras, 48 pagas en 3 páginas, `totals:check` sin diferencias, repetir no duplica); rechazos de las protecciones; servidor real en otro puerto con admin y organizador por API (`/stats`, `/list`, `/export`); volumen (3.000), concurrencia en modo secuencial y ventana de deploy completa (rechequeo a 2 min: reparó). `explainCompradores.sql` y la rama Postgres de `concurrencyCheck.js` no se ejecutaron.
- **Observación para dev-backend/documentador:** en SQLite un nombre guardado con mayúscula acentuada («Álvarez») no se encuentra ni escribiendo `Álvarez` (el texto buscado se pasa a minúscula en JS y `lower` de SQLite no); `docs/api.md` dice que «solo coinciden si se escriben igual».
- **Corrección PC.13, hallazgo 4 (devops):** `deployWriter.js` exige `--db` (mismas protecciones) y, antes del login y de cualquier escritura, inserta en esa base un evento marcador al azar que el servidor tiene que devolver por `GET`; si no, se corta. Sin endpoints nuevos; las redirecciones se rechazan.
- **Descripción:** `backend/scripts/seedDemo.js` + `npm run seed:demo` (solo con `NODE_ENV` distinto de `production`; datos ficticios): un organizador, un evento con 2 tandas encadenadas + 1 a la vez, un pack, ~45 compras por la API con pago mock (sueltas, pack, carrito, pendiente, vencida, anulada), una cortesía y check-ins, para tener 3 páginas. Instrucciones para levantarlo en el contenedor con SQLite en archivo nuevo (no `datos-local/`) y `PAYMENT_PROVIDER=mock` en un puerto libre. `docs/postgres-totalizadores.md`: guion para la PC del usuario (base nueva, `DB_SSL=false`, `DB_SYNC_ALTER=false`): arranque con carga inicial, `totals:check`, `EXPLAIN` de `/list` y búsqueda, `SHOW lc_ctype`, script de concurrencia (escaneos + compras + webhooks + anulaciones simultáneos del mismo evento) que verifica ausencia de deadlocks y `totals:check` sin diferencias, y ensayo de la ventana de deploy (dos procesos: uno con el código viejo escribiendo mientras arranca el nuevo, rechequeo a los 10 min corrige).
- **Aceptación:** con la base nueva, `npm run seed:demo` y el servidor local muestran los dos paneles con datos y `totals:check` sin diferencias; el guion es ejecutable paso a paso; no usa datos reales ni `.env` de prod.

### PC.12 — Ensayo en Postgres (lo corre el usuario con el guion)
- **Agente:** tester (prepara y analiza) · **Dependencias:** PC.08, PC.11 · **Estado:** ensayo local hecho el 2026-11-30 en Postgres 17 y 18 (ver `MEMORIA.md`); no se probó con una copia de la base real ni en Render
- **Descripción:** revisar el guion de PC.11 contra el plan y, cuando el usuario lo corra, analizar resultados: sin deadlocks, `totals:check` limpio después de la carga concurrente y de la ventana de deploy, tiempos de espera en la cabecera, acentos/mayúsculas en la búsqueda.
- **Aceptación:** resultados anotados aquí, o «pendiente del usuario» con el guion revisado.

### PC.13 — Revisión del diff
- **Agente:** revisor · **Dependencias:** PC.08, PC.10 · **Estado:** revisión hecha y correcciones aplicadas (2026-11-25); [SEGURIDAD] sigue pendiente del usuario
- **Descripción:** contra `PLAN.md` P-2..P-9: todas las escrituras de P-4 pasan por el módulo y dentro de su transacción; orden de bloqueos (cabecera primero, totalizadores al final); upserts atómicos y por `bind`; transiciones solo con compra bloqueada y estado revalidado; ninguna regla de negocio en el front ni cálculo en SQL al leer; SQL de búsqueda parametrizado con `ESCAPE '!'`; tope 20; `protect, eventManager` en `/stats`, `/list`, `/export` y alias; sin datos nuevos en `purchases`; `no-store`; CSV seguro y auditado; logs sin datos personales; fines de línea conservados.
- **Aceptación:** sin observaciones bloqueantes, o corregidas y re-verificadas por tester.
- **Correcciones de backend (dev-backend, 2026-11-25), sin commit, falta re-verificar [SEGURIDAD]:** (1) arranque y rechequeo reconstruyen también los eventos con `Purchases`/`Tickets` más nuevos que la cabecera (`outdatedEvents`, agregado solo ahí; la ventana de 30 min del rechequeo se conserva). La cabecera usa `GREATEST`/`MAX` en `updatedAt` y la reparación la pone al día; el guardado del id de pasarela y la edición de cortesía van con `silent: true`. Consulta sin probar en Postgres (PC.12). (2) búsqueda: `replace()` para las mayúsculas acentuadas y `q` en NFC. (3) `docs/datos.md` (bloqueo de escrituras) y `docs/api.md` (`no-store`). Pendiente de devops: `docs/postgres-totalizadores.md` §9 dice que lo escrito tras el rechequeo no se corrige solo; ahora lo toma el arranque siguiente (salvo que lo tape una escritura posterior), y el paso 3 puede mostrar `TOTALES_DESCUADRADOS` al arrancar.

### PC.14 — Documentación y nota de despliegue
- **Agente:** documentador · **Dependencias:** PC.13 · **Estado:** hecha (2026-11-25), sin commit; pendiente de revisor-docs. `MEMORIA.md` (sección «Totalizadores guardados y «Compradores» paginado» y viñetas reescritas) y `CLAUDE.md` (viñeta Compradores, regla de totalizadores, comandos `seed:demo` y `totals:check`). Correcciones de revisor-docs aplicadas en `docs/demo-local.md`, `docs/api.md`, `docs/postgres-totalizadores.md` (§7 y §9) y en `MEMORIA.md`/`CLAUDE.md`.
- **Descripción:** `MEMORIA.md` (sección nueva: totalizadores, puntos de escritura, reconstrucción, `totals:check`, rechequeo post-deploy, API nueva, nota de despliegue de PC.02, prueba local de PC.11) y `CLAUDE.md` (viñetas de Organizador y Estadísticas de Compradores; comandos `seed:demo` y `totals:check`). No pisar cambios ajenos sin commitear. Luego `revisor-docs`.
- **Aceptación:** `revisor-docs` confirma que coincide con el código.

---

## Estacionamiento (EC.xx) — 2026-11-30

Plan: `PLAN.md` > «Estacionamiento». Rama nueva, sin merge ni PR; push solo cuando el usuario lo pida.
Antes de cerrar cada tarea `[SEGURIDAD]`, avisar al usuario y esperar su aprobación.
Orden: EC.00 → EC.01 → EC.02 → EC.03 → EC.04 → (EC.05 ‖ EC.06 ‖ EC.07) → EC.08 → EC.09 → (EC.10 ‖ EC.11) → EC.12 → EC.13 → EC.14.

### EC.00 — Cerrar el trabajo previo
- **Agente:** usuario / devops · **Dependencias:** — · **Estado:** hecha (2026-11-30): PC.xx commiteado en `compradores-paginado` (e5a48a8, local, 556 tests); rama `estacionamiento` creada desde ahí
- **Descripción:** decidir cómo se commitea ES.xx y PC.xx (commiteada en `estacionamiento` y en los mismos archivos) y crear la rama de estacionamiento desde ese punto.
- **Aceptación:** rama creada con PC.xx incluido y suite en verde.

### EC.01 — Diseño de interfaz
- **Agente:** disenador-ux · **Dependencias:** EC.00 · **Estado:** hecha sin wireframes previos: diseño anotado en `docs/ux/estacionamiento.md`
- **Descripción:** wireframes y estilos de EC-5 en `docs/ux/`: compra con datos por vehículo, tarjeta de mis entradas y email, alta de lote y permiso de staff, escáner en dos modos con todos sus resultados, sección de Compradores. Celular primero.
- **Aceptación:** cubre errores de patente y nombre, agotado, compra solo de estacionamiento, y modos distinguibles sin depender solo del color.

### EC.02 — Modelos y esquema [MODELO] [SEGURIDAD]
- **Agente:** dba · **Dependencias:** EC.00 · **Estado:** hecha, commiteada en `estacionamiento`; arranque sobre base anterior en Postgres queda para EC.12 [SEGURIDAD: falta aprobación]
- **Descripción:** columnas y tablas de EC-2; `Purchase.quantity` con `min: 0`; borrado de evento limpia lo nuevo.
- **Aceptación:** base nueva en SQLite arranca; base creada con el código anterior arranca con `alter` en Postgres o queda anotado para EC.12; filas existentes quedan `ticket` / `door`.

### EC.03 — Lotes de estacionamiento y precio en puerta [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** EC.02 · **Estado:** hecha, con tests, commiteada en `estacionamiento` [SEGURIDAD: falta aprobación]
- **Descripción:** `kind` en alta de evento y lote (inmutable), `parkingDoorPrice`, `tiers.js` sin estacionamiento, `withLots` (cupo del evento sin estacionamiento), packs que lo rechazan, borrado de lotes mirando `PurchaseItem`, al menos un lote de entradas, ruta `PUT /api/organizer/events/:eventId/parking-price`.
- **Aceptación:** tests: un estacionamiento entre dos entradas encadenadas no cambia su bloqueo; nunca sale `locked`; evento con entradas agotadas y estacionamiento libre figura agotado; el organizador cambia el precio en puerta solo en sus eventos (ajeno y staff 403), valores inválidos 400, cambio auditado.

### EC.04 — Compra, emisión y anulación [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** EC.03 · **Estado:** hecha, con tests, commiteada en `estacionamiento` [SEGURIDAD: falta aprobación]. El email con QR no tiene test ni envío real
- **Descripción:** `parking` en el checkout con validación y normalización, tope propio (`MAX_PARKING_PER_PURCHASE` en `.env.example`), pases `pending`, activación en el webhook (**sin crear `Ticket`**), pago tardío, anulación, «mis entradas» y email. Totalizadores según EC-3, incluida reconstrucción, rechequeo y `ParkingPass` en la detección de desactualizados.
- **Aceptación:** tests: compra solo estacionamiento, mixta y por encima de cada tope; no crea `Ticket`; webhook repetido no duplica; vencida libera cupo; tardía activa o avisa sin cupo; anulación; `totals:check` sin diferencias.

### EC.05 — Permisos y escáner (API) [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** EC.04 · **Estado:** hecha, con tests, commiteada en `estacionamiento` [SEGURIDAD: falta aprobación]. Doble escaneo simultáneo solo probado en secuencia (EC.12)
- **Descripción:** `access` en el alta y edición de staff (admin y organizador; el organizador solo en sus eventos), `scanAccess` por acceso, rutas `parking/sync|stats|search`, `reason` en modo equivocado, `recordParkingUse`.
- **Aceptación:** tests: cada permiso contra cada ruta (403 donde corresponde), staff existente sigue en puerta, doble escaneo simultáneo admite una vez, `pending` y `void` rechazados, modo equivocado no consume, la puerta no recibe datos de estacionamiento.

### EC.06 — Compradores, CSV y corrección de datos (API) [SEGURIDAD]
- **Agente:** dev-backend · **Dependencias:** EC.04 · **Estado:** hecha, con tests, commiteada en `estacionamiento` [SEGURIDAD: falta aprobación]
- **Descripción:** pases en la lista, búsqueda por patente, nombre y código, columnas del CSV, `kind` en los lotes de `/stats`, `PUT .../parking/:passId` auditado.
- **Aceptación:** tests de permisos (organizador ajeno 403), búsqueda parametrizada, CSV seguro ante fórmulas, auditoría sin datos personales.

### EC.07 — Compra pública y mis entradas
- **Agente:** dev-frontend · **Dependencias:** EC.01, EC.04 · **Estado:** hecha; recorrida en Chromium headless a 360 px
- **Descripción:** EC-5 en `index.html`: selección, datos por vehículo, leyenda, mis entradas, «Desde $» y «Agotado» sin estacionamiento, textos de cantidad que no cuenten estacionamientos como entradas.
- **Aceptación:** comprar los tres casos en el navegador a 360 px; una compra solo de estacionamiento muestra su QR.

### EC.08 — Paneles y escáner
- **Agente:** dev-frontend · **Dependencias:** EC.05, EC.06, EC.07 · **Estado:** hecha; recorrida en Chromium headless (admin, organizador y staff de cada acceso)
- **Descripción:** alta de lote, precio en puerta (admin y organizador), permiso de staff, Compradores con sección propia (sin sumar a vendidas ni ingresaron), corrección de datos, escáner en dos modos.
- **Aceptación:** recorrido en navegador con admin, organizador y staff de cada permiso.

### EC.09 — Demo local
- **Agente:** devops · **Dependencias:** EC.08 · **Estado:** hecha: demo cargada en base nueva, `totals:check` sin diferencias dentro del script
- **Descripción:** sumar a `seed:demo` un lote de estacionamiento, compras y staff de cada permiso; `docs/demo-local.md`; indicar la base nueva para `levantar.sh`.
- **Aceptación:** la demo carga en base nueva y `totals:check` no informa diferencias.

### EC.10 — Verificación [SEGURIDAD]
- **Agente:** tester · **Dependencias:** EC.09 · **Estado:** en curso: suite completa y recorrido headless; falta cámara en celular real
- **Descripción:** suite completa, tests de interfaz y recorrido de punta a punta contra EC-3 y EC-4; cámara en celular real si hay https.
- **Aceptación:** suite en verde y checklist anotada con lo probado y lo que no.

### EC.11 — Revisión del diff [SEGURIDAD]
- **Agente:** revisor · **Dependencias:** EC.09 · **Estado:** pendiente: solo autorrevisión de quien programó; falta el revisor [SEGURIDAD]
- **Descripción:** ningún camino crea un `Ticket` de estacionamiento; permisos en el backend; transacciones y orden de bloqueos; datos personales fuera de logs, auditoría y respuestas de la puerta.
- **Aceptación:** sin observaciones bloqueantes.

### EC.12 — Ensayo en Postgres (lo corre el usuario)
- **Agente:** tester / devops · **Dependencias:** EC.10, EC.11 · **Estado:** ensayo local hecho el 2026-11-30 en Postgres 17 y 18 (ver `MEMORIA.md`); no se probó con una copia de la base real ni en Render
- **Descripción:** arranque con `alter` sobre una base de la versión anterior, compras y escaneos simultáneos, `totals:check`, y ensayo de la reversión de EC-7.
- **Aceptación:** resultados anotados, o «pendiente del usuario» con el guion.

### EC.13 — Documentación y nota de despliegue
- **Agente:** documentador, luego revisor-docs · **Dependencias:** EC.11 · **Estado:** hecha sin revisor-docs: `docs/estacionamiento.md`, `CLAUDE.md`, `MEMORIA.md`
- **Descripción:** `CLAUDE.md`, `MEMORIA.md`, `docs/api.md`, `docs/datos.md`, despliegue y reversión.
- **Aceptación:** `revisor-docs` confirma que coincide con el código.

### EC.14 — Aprobación y despliegue
- **Agente:** usuario · **Dependencias:** EC.12, EC.13 · **Estado:** pendiente
- **Descripción:** aprobar las tareas `[SEGURIDAD]` y decidir cuándo desplegar (EC-7).
- **Aceptación:** aprobación anotada.

---

## Vencimiento de tokens de cobro (TV.xx) — 2026-11-30

### TV.01 — Contador de vencimiento de los tokens de Mercado Pago [SEGURIDAD] [MODELO]
- **Agente:** dev-backend / dev-frontend · **Dependencias:** rama `estacionamiento` (mismos archivos de paneles y organizador) · **Estado:** hecha, con tests, commiteada en `estacionamiento` [SEGURIDAD: falta aprobación y revisión independiente]
- **Descripción:** `PaymentAccount.expiresOn`, `tokenExpiry`, ruta `PUT .../accounts/:id/expiry` y contador en los paneles. Pedido del usuario el 2026-11-30.
- **Aceptación:** el contador distingue fecha cargada de estimación; solo admin u organizador del evento cambian la fecha; el token nunca sale del servidor. Despliegue: necesita `DB_SYNC_ALTER=true`.

---

## Aprobaciones [SEGURIDAD] — 2026-11-30

El usuario dio por aprobadas las que estaban pendientes de: Compradores (ES.02, ES.03, PC.03 a PC.08, PC.11, PC.13),
estacionamiento (EC.02 a EC.06), contador de vencimiento de tokens (TV.01) y la exportación de compradores por filtro.

La aprobación no reemplaza las verificaciones que siguen pendientes: revisión independiente (EC.11), ensayo en
Postgres (PC.12, EC.12) y pruebas manuales. Las tareas `[SEGURIDAD]` anteriores del plan de endurecimiento no se
tocaron.
