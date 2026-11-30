# PLAN — Endurecimiento alineado a SOC 2 (TSC) e ISO/IEC 27001:2022 Anexo A

Proyecto: Kaiser Tikets (`/workspace/proyectos/tiketeraNew/TIKETERA`). Fecha del plan: 2026-11-04.
Origen: dos auditorías de solo lectura (código: H-01..H-18; infraestructura: I-01..I-16).
Tablero de ejecución: `TAREAS.md`. Registro vivo del proyecto: `MEMORIA.md`.

## 1. Objetivo y alcance

**Objetivo:** cerrar los hallazgos de las dos auditorías y dejar los controles técnicos y la
documentación mínima para que una revisión SOC 2 (Seguridad, Disponibilidad, Integridad del
procesamiento, Confidencialidad, Privacidad) o una certificación ISO 27001:2022 encuentre controles
diseñados, implementados y con evidencia.

**Dentro del alcance**
- Backend Express/Sequelize (`backend/`), los cuatro sitios del frontend (`frontend/`), `render.yaml`,
  la configuración del repositorio en GitHub y del servicio en Render.
- Corrección de los hallazgos H-01..H-18 e I-01..I-16.
- Políticas, procedimientos, runbooks, inventario de activos, registro de proveedores y catálogo de
  evidencias (en `docs/`).

**Fuera del alcance** (se registra, no se hace en este plan)
- Auditoría formal, contratación de auditor, pentest externo.
- Rediseño de la arquitectura (sigue siendo un solo servicio Express + Postgres en Render).
- Marketplace de Mercado Pago, Nave, MODO.
- Fallos funcionales conocidos de `MEMORIA.md` que el usuario decidió posponer (borrador visible por su
  slug público, `createEvent` ignora `status`). **Recomendación:** el primero es una fuga de
  información (C1.1 / A.8.3) y conviene sumarlo a la Ola 3 si el usuario lo aprueba.

**Lo que ya está bien y no se rehace:** helmet/HSTS, rate limit por IP, `tokenVersion`, bcrypt, webhook
idempotente con validación de monto, AES-GCM de los tokens de pago, `eventManager`/`scanAccess`,
historial de git sin secretos, `mock` bloqueado en producción.

## 2. Principios de trabajo

1. **Rama:** todo se hace en `hardening-soc2-iso27001`, creada desde `main` (antes, `git fetch` y
   `git log`: hay otras sesiones trabajando sobre el repo). Una ola = un conjunto de commits revisados.
2. **Sin push ni cambios en `prod`** salvo que el usuario lo pida explícitamente. Render despliega `prod`:
   cada despliegue es una acción del usuario o se hace con su orden explícita.
3. **Cambios de esquema con orden de despliegue:** mientras exista `sequelize.sync({ alter })`, una
   columna nueva con `DB_SYNC_ALTER=false` rompe el arranque. Desde la Ola 1 el esquema pasa a
   **migraciones versionadas** y en producción el servidor ya no llama a `sync`. Hasta entonces rige la
   regla de `CLAUDE.md`. Cada despliegue con cambios de esquema va precedido de una copia de la base.
4. **Simplicidad:** sin servicios nuevos salvo los imprescindibles (destino de logs y monitor de uptime,
   que elige el usuario). Se prefiere `node:crypto` y código propio corto y testeado a dependencias
   nuevas; las únicas dependencias nuevas previstas son `umzug` (migraciones) y `eslint` (dev).
5. **Toda tarea que toque autenticación, permisos, secretos o datos personales lleva `[SEGURIDAD]`** y
   el usuario la aprueba antes de cerrarla.
6. **Tests primero en lo crítico:** H-01, H-03, H-04 y H-08 se cierran solo con tests que fallan con el
   código actual y pasan con el arreglo.
7. **Cada ola cierra con:** `tester` (regresión completa + criterios) → `revisor` (diff) →
   `documentador` (README, `CLAUDE.md`, `MEMORIA.md`, docs) → `revisor-docs`.
8. Conservar fines de línea (`core.autocrlf=true`).

## 3. Decisiones de arquitectura (resumen y justificación)

| # | Decisión | Por qué |
|---|----------|---------|
| D1 | H-01: el webhook toma la cuenta de la **compra** y exige `acc == purchase.paymentAccountId` dentro de la transacción; además se guarda `PaymentAccount.collectorId` (de `GET /users/me` al cargar la cuenta) y se exige `payment.collector_id == collectorId`. | La URL no es confiable. La comparación con la compra cierra el ataque sin cambiar el modelo (puede salir como hotfix); el `collectorId` agrega una segunda verificación independiente. |
| D2 | Migraciones con **Umzug** (`backend/migrations/`, `npm run migrate`), ejecutadas como `preDeployCommand` de Render. En producción no se llama a `sync`; en tests y desarrollo con SQLite se sigue usando `sync({ force: true })` y CI verifica que modelos y migraciones no diverjan. | Umzug es una librería chica que ya usa Sequelize; sin CLI ni configuración extra. Elimina `alter` (I-01/H-10) y los índices duplicados. |
| D3 | Línea base de migraciones = esquema de `prod` **después** del despliegue D0 (ver §5). | `main` tiene cambios de modelo sin desplegar; tomar la base después de D0 evita que la migración inicial tenga que adivinar el estado de prod. |
| D4 | `AuditLog` en la misma base, append-only (la app solo inserta; en Postgres un trigger bloquea UPDATE/DELETE) y emisión simultánea como línea JSON a stdout → log stream de Render → proveedor externo con retención ≥ 1 año. | Evidencia de CC6/CC7 y A.8.15 con lo que ya existe; el almacenamiento externo da inmutabilidad práctica y retención sin otro servicio propio. |
| D5 | Logger propio mínimo (`utils/logger.js`): JSON por línea, niveles, `code` estable para alertas y redacción obligatoria (emails enmascarados, tokens nunca). | Resuelve H-04 e I-05 a la vez sin dependencias; los códigos (`PAYMENT_NO_STOCK`, etc.) permiten alertas en el proveedor de logs. |
| D6 | MFA **TOTP** (RFC 6238) con `node:crypto`, obligatorio para `admin` y `organizer`; códigos de recuperación hasheados; secreto cifrado con `utils/secrets.js`; anti-replay por paso. QR con `qrcode` (ya instalado). | Sin dependencias ni proveedores nuevos. El staff (escáner de puerta) queda opcional para no frenar la operación del día del evento. |
| D7 | Contraseñas: mínimo 12, máximo 72 bytes (límite de bcrypt), lista local de contraseñas comunes, bcrypt coste 12 con rehash al iniciar sesión, hash ficticio si el usuario no existe y **401 genérico** para todo fallo. Bloqueo progresivo por cuenta (5 fallos → 15 min, se duplica hasta 24 h). | Más simple que argon2id (dependencia nativa) y suficiente; la lista local evita llamar a un servicio externo de claves filtradas. |
| D8 | Sesión: se mantiene el JWT Bearer, pero con **CSP sin `'unsafe-inline'` para scripts**, `algorithms: ["HS256"]`, `iss`/`aud`, duración corta por rol (admin/organizador 8 h, staff 12 h), logout y «cerrar todas las sesiones» (`tokenVersion++`). | Mover a cookie HttpOnly obliga a rehacer los cuatro sitios y a agregar CSRF; quitar el JS en línea ataca la causa (XSS) y es requisito de todos modos. Se revisa si un auditor lo exige. |
| D9 | `secrets.js` v2: formato `v2:<kid>:<iv>:<tag>:<ct>`, clave de 32 bytes en base64 o derivada con scrypt (sal fija de la app) si es frase, AAD = `paymentAccount:<id>` / `user:<id>:mfa`, `PAYMENT_ACCOUNTS_KEY_PREVIOUS` para rotar, lectura de v1 y re-cifrado perezoso + script. | KDF real, integridad ligada al registro y rotación sin perder cuentas. |
| D10 | Sin `RESEND_API_KEY` en producción: **alerta** (log `EMAIL_DISABLED` al arrancar y en cada envío omitido), no caída. | Hoy producción opera a propósito sin email (recuperación por «Copiar link», `MEMORIA.md`); fallar dejaría el servicio caído. |
| D11 | CI en GitHub Actions; Render con `autoDeployTrigger: checksPass` y `branch: prod`; protección de `prod` en GitHub. | Ningún cambio llega a producción sin tests, revisión y aprobación (CC8.1 / A.8.32). |
| D12 | Backups: PITR/backups gestionados de Render + export manual (`pg_dump`) antes de cada despliegue con cambios de esquema + simulacro de restauración trimestral con registro. Objetivos propuestos: **RPO ≤ 24 h** (≤ minutos si el plan tiene PITR), **RTO ≤ 4 h**. | No agrega almacenamiento externo con credenciales de la base; el simulacro es la evidencia que pide A1.3 / A.8.13. |
| D13 | Node fijado en **24 LTS** (`engines`, `.node-version`, `NODE_VERSION` en Render, CI). Si `sqlite3` no compila, se usa 22 LTS. | Reproducibilidad (A.8.9 / CC8.1). |

## 4. Estructura de carpetas (nuevo o modificado)

```
TIKETERA/
├── PLAN.md, TAREAS.md
├── .github/
│   ├── workflows/ci.yml          # tests, migraciones en Postgres, lint, npm audit
│   ├── workflows/codeql.yml
│   ├── workflows/gitleaks.yml
│   ├── dependabot.yml
│   └── CODEOWNERS
├── .gitignore (+ *.sqlite, datos-local/, *.log), .mailmap, .node-version
├── render.yaml                    # region, branch, autoDeployTrigger, preDeployCommand, NODE_VERSION
├── backend/
│   ├── migrations/                # Umzug: 0001-baseline, 0002-dedupe-indices, 0003-auditlog, ...
│   ├── scripts/                   # migrate.js, rotate-secrets.js, db-export.sh, load-test.js
│   ├── data/common-passwords.txt
│   ├── models/AuditLog.js
│   ├── utils/logger.js, utils/audit.js, utils/totp.js, utils/passwordPolicy.js
│   └── test/ (nuevos: webhookAccount, logging, audit, auth-mfa, secrets-v2, ...)
├── frontend/**/                   # JS en línea movido a archivos .js por sitio
└── docs/
    ├── seguridad/                 # políticas, SoA, inventario, proveedores, plan de incidentes
    ├── runbooks/                  # pagos, restauración, rotación, credencial comprometida
    ├── operacion/                 # monitoreo, despliegue y migraciones, continuidad
    └── evidencias/README.md       # catálogo de evidencias por control y frecuencia
```

## 5. Fases, orden y dependencias

### Ola 0 — Preparación
Crear la rama, línea base de tests y `npm audit`. Sin cambios de comportamiento.

### Ola 1 — Crítico / alto
Orden interno:
1. **H-01** (T1.01–T1.03) primero. **Bloqueante para desplegar el rol organizador a prod**: hoy las cuentas
   por evento (`PaymentAccount.eventId`) están en `main` sin desplegar; no deben llegar a prod sin este
   arreglo. Sin cambio de modelo.
2. **H-04 + logger** (T1.04–T1.05) en paralelo con 1 (archivos distintos salvo `purchaseController.js`:
   T1.04 se aplica después de T1.01 en ese archivo).
3. **Checkpoint D0** (despliegue, lo ordena el usuario): `main` + H-01 + H-04 a `prod` con el flujo actual
   (copia de la base → `DB_SYNC_ALTER` en true → verificar → `DB_SYNC_ALTER=false`). Ensayado antes en
   un Postgres local con la forma de prod (T1.07), incluido el enum `organizer`.
4. **Migraciones** (T1.08–T1.10): Umzug, línea base = esquema de prod post-D0, eliminación de índices
   duplicados, `preDeployCommand`.
5. **Cambios de modelo de la ola, en una sola tanda de migraciones** (dependen de 4):
   `AuditLog` (T1.11), columnas de `User` para MFA/bloqueo (T1.14), `PaymentAccount.collectorId` (T1.03).
6. **AuditLog** (T1.12–T1.13) y **autenticación** (T1.15–T1.19) en paralelo entre sí, coordinando
   `authController.js` (T1.12 instrumenta el login después de T1.15).
7. **CI + protección de rama** (T1.21–T1.22), **backups** (T1.23–T1.24), **monitoreo** (T1.25–T1.26) e
   **incidentes** (T1.27): en paralelo desde el inicio de la ola (no tocan código de negocio).
8. Cierre (T1.90–T1.93) y **despliegue D1** (lo ordena el usuario).

### Ola 2 — Media
- CSP/JS en línea (T2.01 → T2.02) es la tarea más grande; arranca primero.
- JWT y logout (T2.03 → T2.04), TLS Postgres (T2.05 → T2.06), PII del sync (T2.07 → T2.08),
  secrets v2 (T2.09 → T2.10), firma y límite del webhook (T2.11 → T2.12 → T2.13): en paralelo entre sí.
  T2.09 antes de T2.11 (el secreto del webhook se cifra con v2).
- Infra y operación (T2.14–T2.22) en paralelo con todo lo anterior; T2.23 y el cierre al final.
- **Cambio de modelo:** `PaymentAccount.webhookSecretEnc` (T2.11, migración).
- **Despliegue D2:** invalida todas las sesiones (cambian `iss`/`aud`): avisar a admin, organizadores y
  staff; no hacerlo con ventas o puerta en curso.

### Ola 3 — Baja
Tareas chicas e independientes (T3.01–T3.14), casi todas paralelizables. T3.03 (H-12) habilita que el
usuario borre `ADMIN_EMAIL`/`ADMIN_PASSWORD` de Render. T3.08 (H-17) requiere revisar si hay portadas con
URL `https` en la base antes de restringir.

### Ola 4 — Documental
Políticas, SoA, inventario, proveedores, evidencias (T4.01–T4.12). Puede empezar en paralelo desde la
Ola 2 (los documentos describen controles ya decididos), pero se cierra después de la Ola 3 para
reflejar el estado final.

### Orden de despliegue y modelo de datos

| Despliegue | Contenido | Cambios de esquema | Condiciones |
|---|---|---|---|
| D0 | `main` + H-01 + H-04 | Solo la tabla `AuditLog` y su trigger de Postgres: `prod` ya incluye el resto de los modelos (slug, packs, StaffEvent, organizer). Con `DB_SYNC_ALTER=false` el arranque crea las tablas que faltan, así que no hace falta activar `alter`. | Copia de la base; momento tranquilo (sin ingreso en puerta ni evento por abrir; no hace falta pausar las ventas, solo evitar compras `pending` recientes); ensayo en Postgres local (T1.07, hecho el 2026-11-04, ver `MEMORIA.md`). Aviso previo por las URLs `/adminGt`, `/staffGt`, `/organizadorGt`. Opcional: H-01 como hotfix desde `prod` si el usuario lo pide. |
| D1 | Resto de la Ola 1 | Migraciones: baseline (se marca aplicada), dedupe de índices, `AuditLog`, `User` (MFA/bloqueo), `PaymentAccount.collectorId` | Copia de la base; `preDeployCommand: npm run migrate` configurado; el admin tiene una app TOTP a mano (MFA obligatorio al primer login); luego borrar `DB_SYNC_ALTER` de Render. |
| D2 | Ola 2 | `PaymentAccount.webhookSecretEnc` | Copia de la base; aviso de cierre de sesiones; `PAYMENT_ACCOUNTS_KEY_PREVIOUS` si se rota la clave. |
| D3 | Ola 3 | Ninguno previsto (si H-17 limpia portadas, migración de datos) | Después: borrar `ADMIN_EMAIL`/`ADMIN_PASSWORD`. |

Toda migración tiene `down` y se prueba ida y vuelta en Postgres local antes del despliegue.

## 6. Matriz de trazabilidad

Referencias SOC 2 = Trust Services Criteria 2017 (rev. 2022). ISO = ISO/IEC 27001:2022 Anexo A.

| Hallazgo | Sev. | Tareas | SOC 2 | ISO 27001:2022 Anexo A |
|---|---|---|---|---|
| H-01 webhook `acc` sin verificar | Crítica | T1.01, T1.02, T1.03 | CC6.1, CC6.3, PI1.2, PI1.3 | 8.3, 8.26, 8.28, 8.29 |
| H-02 sin AuditLog | Alta | T1.11, T1.12, T1.13, T1.25, T1.26, T3.13 | CC4.1, CC7.2, CC7.3 | 8.15, 8.16, 5.28 |
| H-03 sin MFA, claves débiles, enumeración | Alta | T1.14–T1.19 | CC6.1, CC6.2, CC6.6 | 5.17, 8.5, 8.2 |
| H-04 PII/accessToken en logs | Alta | T1.04, T1.05, T0.03 | CC6.1, C1.1, P4.2 | 5.34, 8.11, 8.12, 8.15 |
| H-05 JWT en localStorage, CSP, sin logout, `algorithms` | Media | T2.01–T2.04 | CC6.1, CC6.6, CC6.8 | 8.5, 8.26, 8.28 |
| H-06 / I-09 TLS Postgres sin verificar | Media | T2.05, T2.06 | CC6.7 | 8.20, 8.21, 8.24 |
| H-07 PII en sync del staff | Media | T2.07, T2.08 | CC6.3, C1.1, P4.1 | 5.15, 5.34, 8.3, 8.11 |
| H-08 KDF/AAD/rotación de `secrets.js` | Media | T2.09, T2.10 | CC6.1 | 8.24 |
| H-09 webhook sin firma ni límite | Media | T1.01, T2.11–T2.13 | CC6.6, PI1.2 | 8.20, 8.26 |
| H-10 / I-01 `alter` sin migraciones, índices duplicados | Media/Alta | T1.06–T1.10, T1.21, T2.15 | CC8.1, CC7.1 | 8.32, 8.9, 8.31 |
| H-11 accessToken e ids de pasarela en listado | Baja | T3.01, T3.02 | CC6.3, C1.1 | 8.3, 5.34 |
| H-12 promoción a admin por `ADMIN_EMAIL` | Baja | T3.03 | CC6.2, CC6.3 | 8.2, 5.18 |
| H-13 API pública expone userId/nombre | Baja | T3.04 | C1.1, P4.1 | 8.3, 5.34 |
| H-14 Scan por id sin `eventId` | Baja | T3.05 | CC6.3 | 8.3 |
| H-15 validación incompleta | Baja | T3.06 | PI1.2, CC6.6 | 8.26, 8.28 |
| H-16 `esc()` en onclick, `ticketera_api` | Baja | T2.01, T3.07 | CC6.8 | 8.28 |
| H-17 portada https externa | Baja | T3.08, T3.09 | CC6.6 | 8.26, 8.23 |
| H-18 `lastResend` sin limpieza | Baja | T3.10 | A1.1 | 8.6 |
| I-02 sin CI, sin protección de prod, sin CODEOWNERS | Alta | T1.21, T1.22, M-01 | CC8.1, CC5.2 | 8.32, 8.4, 8.25, 8.29 |
| I-03 sin backups probados, RPO/RTO | Alta | T1.06, T1.23, T1.24, M-04 | A1.2, A1.3, CC7.5 | 8.13, 5.30 |
| I-04 sin plan de incidentes ni runbooks | Alta | T1.27, T4.08 | CC7.3, CC7.4, CC7.5 | 5.24–5.27, 5.37 |
| I-05 sin monitoreo ni alertas | Alta | T1.04, T1.25, T1.26, M-06, M-07 | CC4.1, CC7.2, A1.1 | 8.15, 8.16, 8.17 |
| I-06 Node sin fijar | Media | T2.14 | CC8.1 | 8.9 |
| I-07 dependencias vulnerables, sin Dependabot | Media | T2.15 | CC7.1 | 8.8 |
| I-08 sin SAST/gitleaks/ESLint/CodeQL | Media | T2.16 | CC7.1, CC8.1 | 8.25, 8.28, 8.29 |
| I-10 `render.yaml` incompleto, `ADMIN_PASSWORD`, CSP | Media | T2.17, T2.02, M-05 | CC8.1, CC6.1 | 8.9, 5.23 |
| I-11 instancia única, continuidad, carga | Media | T2.18, T2.19, M-09 | A1.1, A1.2, CC9.1 | 5.29, 5.30, 8.6, 8.14 |
| I-12 rotación de secretos, MEMORIA desactualizada | Media | T2.09, T2.20, T2.21, M-10 | CC6.1 | 5.17, 8.24 |
| I-13 `.gitignore` | Baja | T3.11, T0.03 | C1.1 | 8.12 |
| I-14 `/health` | Baja | T2.22, T2.23 | A1.1, CC7.2 | 8.16 |
| I-15 higiene de ramas | Baja | T3.12, M-11 | CC8.1 | 8.32, 8.4 |
| I-16 políticas documentales | Baja | T4.01–T4.12 | CC1.4, CC2.2, CC5.3, CC9.2, P4.2, P4.3 | 5.1, 5.9, 5.10, 5.12, 5.19–5.23, 5.31, 5.37, 8.10, 8.25 |
| Datos locales (`../datos-local/server.log`) | Alta | T0.03 | C1.2, P4.3 | 8.10 |

## 7. Criterios de aceptación por fase

**Ola 0:** rama creada desde `main` actualizado, sin push; `npm test` (con `PURCHASE_HOLD_MINUTES=`)
pasa y se registra la cantidad; `npm audit` registrado; `server.log` local borrado con confirmación.

**Ola 1:**
- Un webhook con `acc` distinto del `paymentAccountId` de la compra (o inexistente, o presente cuando la
  compra no tiene cuenta) no emite ni anula entradas, deja log `WEBHOOK_ACC_MISMATCH` y tiene test.
- Ningún log contiene `accessToken` ni emails completos (test que captura stdout/stderr).
- En producción el servidor no ejecuta `sync`; `npm run migrate` crea el esquema completo en un Postgres
  vacío, se aplica sin cambios sobre una copia de prod post-D0 y elimina los índices duplicados; CI
  falla si modelos y migraciones divergen.
- `AuditLog` registra las acciones listadas en T1.12 con autor, IP y fecha; UPDATE/DELETE fallan en
  Postgres; cada evento sale también como JSON en stdout.
- Admin y organizador no pueden entrar sin TOTP; bloqueo por cuenta; 401 genérico idéntico para usuario
  inexistente, clave errónea, rol sin acceso y cuenta bloqueada; política de 12+ y lista de comunes.
- CI corre en cada PR y push a `main`/`prod`; `render.yaml` despliega solo con checks en verde.
- Backups verificados, restauración ensayada con registro, RPO/RTO documentados.
- Alertas definidas por código de log; plan de incidentes y 4 runbooks escritos.

**Ola 2:** CSP sin `'unsafe-inline'` en `script-src` y sin atributos `on*` en los HTML; JWT con
`algorithms`, `iss`, `aud` y duración por rol; logout y «cerrar todas las sesiones»; conexión a Postgres
verificada o por red privada documentada; sync del staff sin nombre ni email; `secrets.js` v2 con
rotación probada; webhook con firma verificada y límite; Node fijado; Dependabot, CodeQL, gitleaks y
ESLint en CI; `npm audit --omit=dev` sin moderadas; `/health` comprueba la base y no expone entorno;
validación de secretos al arrancar; procedimiento de rotación escrito.

**Ola 3:** cada hallazgo H-11..H-18, I-13, I-15 con su criterio de `TAREAS.md` cumplido y test cuando
aplica.

**Ola 4:** las 8 políticas, SoA, inventario de activos, registro de proveedores y catálogo de evidencias
existen, están aprobadas por el usuario (fecha y versión en el encabezado) y `revisor-docs` confirmó que
describen el comportamiento real del código y la configuración.

**Todas las olas:** `npm test` en verde, `revisor` sin observaciones bloqueantes, `MEMORIA.md` y
`CLAUDE.md` actualizados, tareas `[SEGURIDAD]` aprobadas por el usuario.

## 8. Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| D0 lleva a prod `AuditLog` y su trigger, y el reinicio del servicio puede cortar un pago o el ingreso en puerta. El ensayo en Postgres local (2026-11-04) cubrió la tabla, el trigger y el rollback de la auditoría estricta, pero no Mercado Pago real ni una copia de la base de prod | Arranque roto, compra en vuelo con error o staff sin acceso en la puerta | Copia previa; desplegar en un momento tranquilo y sin evento con ingreso abierto; compra de prueba real tras el deploy; rollback = redeploy del commit anterior de `prod` (la tabla y el trigger quedan, son inofensivos); restaurar la copia solo si hubo daño en datos. |
| Línea base de migraciones distinta del esquema real de prod | `migrate` falla en el despliegue | La baseline verifica tablas/columnas esperadas y aborta con mensaje claro; se prueba contra un dump de prod post-D0. |
| El staff general existente queda sin eventos tras D0 (`MEMORIA.md`) | No pueden escanear | Checklist de D0: el admin asigna eventos al staff inmediatamente después. |
| MFA obligatorio bloquea al admin (pierde el teléfono) | Sin acceso de administración | Códigos de recuperación + procedimiento «break-glass» documentado (script con acceso a la base de Render). |
| D2 corta todas las sesiones | Staff desconectado en puerta | No desplegar en día de evento ni con ventas activas. |
| Quitar `'unsafe-inline'` rompe pantallas | Funciones del panel o escáner caídas | Recorrido manual de los 4 sitios por `tester` con la consola sin violaciones CSP. |
| Firma `x-signature` exige el secreto de cada aplicación de MP | Webhooks rechazados → pagos sin entradas | Transición: verificar si hay secreto, alertar si falta; `MP_WEBHOOK_SIGNATURE_REQUIRED=true` solo cuando todas las cuentas lo tengan. |
| Rotar `PAYMENT_ACCOUNTS_KEY` mal | Tokens ilegibles, webhooks sin confirmar | Clave anterior en `_PREVIOUS` durante la ventana; script de re-cifrado con modo `--dry-run`. |
| Instancia única de Render | Caída durante la venta | Monitor externo, plan de continuidad, prueba de carga; escalar plan es decisión del usuario. |
| Varias sesiones de Claude sobre el repo | Conflictos | `git fetch`/`git log` antes de cada tarea; tareas que tocan el mismo archivo no van en paralelo. |

## 9. Acciones manuales del usuario

Los agentes no tienen acceso a estos paneles ni deben ejecutar acciones irreversibles. Cada una deja
evidencia (captura o export con fecha) en el lugar que indica `docs/evidencias/README.md`.

**GitHub (`Cervezaknarr/TIKETERA`)**
- **M-01** Protección de `prod` (y de `main`): PR obligatorio, 1 aprobación, checks de CI requeridos
  (`ci`, `codeql`, `gitleaks`), sin force-push ni borrado, incluir administradores. Después de T1.21.
- **M-02** 2FA obligatorio en la cuenta (y en la organización si se crea); revisar colaboradores
  (AlvaGoncalves y otros) y sus permisos; dar de baja accesos innecesarios.
- **M-03** Activar secret scanning y push protection, Dependabot alerts y security updates, y habilitar
  code scanning (para CodeQL).

**Render**
- **M-04** Confirmar el tipo de backup del plan de Postgres (PITR / diarios) y su retención; ampliarla si
  hace falta para el RPO; hacer el export manual antes de D0, D1, D2; ejecutar con el `devops` el
  simulacro de restauración (T1.24) en una base nueva.
- **M-05** Borrar `ADMIN_PASSWORD` ya; borrar `ADMIN_EMAIL` después de D3 (T3.03); borrar
  `DB_SYNC_ALTER` después de D1; no aprobar cambios de variables que proponga el Blueprint sin mirarlos.
- **M-06** Configurar un **log stream** a un proveedor con retención ≥ 1 año y crear las alertas por
  código definidas en `docs/operacion/monitoreo.md` (T1.26).
- **M-07** Crear el monitor de uptime externo sobre `/health` con aviso por email/teléfono.
- **M-08** Confirmar la **región** del servicio y la base (debe ser la misma; anotarla para `render.yaml`;
  cambiarla exige crear servicios nuevos) y configurar `preDeployCommand`/`NODE_VERSION` si el Blueprint
  no los sincroniza.
- **M-09** Reactivar la tarjeta (estaba pausada) y decidir si se escala el plan o se agrega una segunda
  instancia para el día del evento.
- **M-10 Rotación de claves** (después de D2, con `docs/runbooks/rotacion-secretos.md`): `JWT_SECRET`
  (corta todas las sesiones), `PAYMENT_ACCOUNTS_KEY` (con `_PREVIOUS` y script de re-cifrado),
  `MERCADOPAGO_ACCESS_TOKEN` y secretos de webhook de MP, `RESEND_API_KEY`; contraseñas de los
  organizadores y staff existentes que no cumplan la política nueva. Guardar las claves en un gestor de
  contraseñas con acceso solo del responsable (custodia).
- **M-11** Decidir qué ramas viejas se borran (la lista la arma T3.12; `integracionPagos` se conserva).
- **M-12** Aprobar cada despliegue D0–D3 y cada tarea `[SEGURIDAD]`; aprobar las políticas de la Ola 4
  (incluidos los plazos de retención de datos de compradores).
- **M-13** Mercado Pago: cargar el secreto de firma de webhooks de cada aplicación (T2.11) y verificar que
  el `collector_id` mostrado en el panel coincide con la cuenta esperada.

---

# PLAN — Tandas de entradas secuenciales (2026-11-10)

Tareas: `TAREAS.md` > «Tandas de entradas (TT.xx)». Independiente del plan de endurecimiento de arriba.

## T-1. Objetivo
El admin carga por adelantado las tandas siguientes de un tipo de entrada (p. ej. «General 1.ª tanda»
$10.000, «2.ª tanda» $13.000, «3.ª tanda» $16.000). En `/` y `/e/<slug>` se **ven** todas, pero solo la
tanda actual es comprable; las siguientes aparecen en gris, sin selector de cantidad, con la etiqueta
«Próximamente». Cuando la tanda actual se agota, la siguiente se habilita sola, sin intervención del admin.
Los eventos existentes y los tipos de entrada paralelos (VIP / General) no cambian.

## T-2. Modelo de datos
> **REDISEÑO (TT.11, 2026-11-10):** `Lot.tierGroup` (texto libre) fue **reemplazado** por `Lot.afterPrevious`.
> La funcionalidad no estaba en producción: sin compatibilidad hacia atrás. Lo que sigue describe el modelo vigente.

- **Una columna nueva: `Lot.afterPrevious`** (`BOOLEAN`, `allowNull: false`, `defaultValue: false`). Cada lote
  tiene solo DOS modos:
  - `false` = **a la vez** (en paralelo): se vende normalmente junto a los demás (comportamiento actual).
  - `true` = **se activa después de que se agote el anterior** (el lote inmediatamente anterior por `position`).
- **Cadena:** empieza en un lote con `afterPrevious = false` (la «cabeza») y la forman los lotes consecutivos
  siguientes con `afterPrevious = true`, hasta el siguiente lote con `false` o el final. Un lote paralelo en
  medio abre una cadena nueva. Puede haber varias cadenas por evento. El primer lote del evento con `true` se
  trata como cabeza (no puede esperar a nada).
- **El orden es `Lot.position`, que ya existe** (`withLots` ordena por `position, createdAt`). Desempate:
  `createdAt`, `id`. Reordenar con `lots-order` puede cambiar qué lotes forman cadena (se calcula en vivo).
- **Sin estado almacenado** («activa/bloqueada»): se calcula en vivo (ver T-3). Los lotes existentes quedan con
  `afterPrevious = false`. `migrateLots` no cambia. Sin índice nuevo.
- **Despliegue:** columna nueva → el deploy necesita `DB_SYNC_ALTER` sin definir o en `true` (con `false`
  el arranque se rompe); después se vuelve a `false`.

## T-3. Regla de activación (única fuente: `utils/tiers.js`, función pura)
`lockedLotIds(lots)` → `Set` de ids bloqueados. Dentro de cada evento se ordenan los lotes por
`position, createdAt, id`; **un lote con `afterPrevious = true` está bloqueado si algún lote ANTERIOR de su
misma cadena (cabeza incluida) tiene `ticketsAvailable > 0`.** Los lotes con `afterPrevious = false` nunca
están bloqueados; el primer lote del evento se trata siempre como cabeza.

Consecuencias (todas deseadas y a testear):
- En cada cadena hay como mucho **una** tanda comprable: la primera con cupo. Si todas están en 0, la
  cadena está agotada.
- **Calculada en vivo, sin estado:** si una tanda agotada recupera cupo (el barrido libera una compra
  vencida, el admin sube la cantidad), esa tanda vuelve a ser la actual y **la siguiente se vuelve a
  bloquear** hasta que la anterior se agote otra vez. Se vende siempre la tanda más barata/antigua que
  tenga cupo; no queda cupo anterior «huérfano». Las compras pendientes o pagas de la tanda siguiente
  hechas mientras estuvo activa no se tocan.
- «Agotar» del panel (`soldOut: true`) pone `ticketsAvailable = 0` → es la forma manual de **adelantar**
  a la tanda siguiente. Poner `quantity` igual a lo vendido tiene el mismo efecto.
- Una tanda con `quantity = 0` cuenta como agotada (se saltea).
- Borrar una tanda (solo posible sin compras) acorta la cadena; reordenar cambia cuál es la actual en el
  momento.
- Compras `pending` retienen cupo: con la tanda 1 en 0 por pendientes, se habilita la tanda 2; si las
  pendientes vencen, la 1 vuelve a ser la actual. Es el mismo criterio que «Agotada» hoy.

## T-4. Validación en el servidor (checkout)
En `purchaseController.createCheckoutSession`, **dentro de la transacción** de reserva:
1. **Qué se bloquea:** una consulta liviana cuenta los lotes del evento con `afterPrevious = true`. Si no hay
   ninguno, se bloquean solo los lotes pedidos (como siempre). Si hay, se bloquean **TODOS los lotes del
   evento**, en un único conjunto ordenado por id (anti-deadlock). Las filas se re-verifican dentro de la
   transacción (si aparece un lote encadenado entre la consulta y el bloqueo, se bloquea todo el evento).
2. Con las filas bloqueadas (valores frescos) se calcula `lockedLotIds`. Si algún lote pedido (suelto o por
   pack) está bloqueado → la transacción termina sin reservar y responde
   **409** `{ success: false, code: "LOT_LOCKED", message: "La tanda «<nombre>» todavía no está a la venta. Actualizá la página y elegí de nuevo" }`.
   Es lo primero que se chequea tras bloquear, antes de los topes por email/lote y de `reserveItems`.
3. **Se evalúa contra el estado anterior a la compra** (no hay desborde automático): si a la tanda 1 le
   quedan 2 y el carrito pide 2 de la tanda 1 + 3 de la 2, se rechaza la 2 con 409. Si pide 5 de la 1,
   responde el «Solo quedan 2…» de siempre. El comprador compra las 2 y luego la siguiente.
4. Carritos con lotes de cadenas distintas o con lotes paralelos: cada lote se evalúa en su cadena; basta
   uno bloqueado para rechazar todo (la reserva ya es todo o nada).
5. **No se aplica a la aprobación tardía** (webhook de un pago aprobado tras vencer, `reserveItems` en
   ~l. 604): el comprador ya pagó el precio de esa tanda cuando estaba activa; solo se exige cupo, como hoy.
   Tampoco cambian `releaseStock`, el barrido, las cortesías (no usan lotes) ni las devoluciones.
6. Nunca se confía en el cliente: el flag `locked` que expone la API es solo para pintar; el servidor
   recalcula siempre.

## T-5. API
- **Pública (`withLots`, `GET /api/events` y `/api/events/:id`):** cada lote suma `locked: boolean`
  calculado con `lockedLotIds`. `afterPrevious` se **quita** para no-admin (público, staff, organizador).
  `ticketsAvailable` y `price` de una tanda bloqueada se siguen enviando. `Event.ticketsAvailable` no cambia.
- **Admin:** recibe `afterPrevious` y `locked` en cada lote.
- **Escritura (solo admin, rutas actuales `protect, admin`; sin cambios de permisos):**
  - `parseLotInput` acepta `afterPrevious`: debe ser **boolean** (si viene y no lo es → 400
    «afterPrevious tiene que ser verdadero o falso»; `null` también es 400). Ausente en el alta = `false`;
    ausente en la edición = no se toca. Lo usan `POST /api/events` (cada elemento de `lots`),
    `POST /api/events/:eventId/lots` y `PUT /api/events/:eventId/lots/:lotId`. La respuesta de esas rutas
    (lote / evento admin) incluye `afterPrevious`.
  - **`PUT /api/events/:eventId/lots-order`** `{ order: [...] }`: reordena en una transacción
    (`position` = índice). Exige exactamente todos los lotes del evento, sin repetidos; si no → 400.
    Auditoría `LOT_REORDER` (no estricta). `LOT_CREATE`/`LOT_DELETE` incluyen `afterPrevious` y
    `LOT_UPDATE` registra el cambio como `afterPrevious: { from, to }`.
  - Checkout: sin cambios de contrato; 409 `{ success:false, code:"LOT_LOCKED", message }` como antes.
- El organizador no edita lotes (hoy tampoco): sin cambios en `/api/organizer/*` ni en `/organizadorGt`.

## T-6. Interfaz
**Pública (`frontend/index.html`, `event.css`, `common.js`):**
- Tanda bloqueada: tarjeta `.ev-lot.locked` en gris (misma base visual que `.sold`), nombre y precio
  atenuados, etiqueta «Próximamente» y línea chica «Se habilita al agotarse la tanda anterior». Sin
  stepper; en el carrito se fuerza a 0 (igual que hoy con el cupo).
- Packs de un lote bloqueado: misma tarjeta gris con «Próximamente», sin stepper.
- Tanda agotada: «Agotada» como hoy. Orden: el de la API (`position`).
- Listado `/`: «Desde $…» y «Agotado» solo consideran lotes con cupo **y** `locked = false`.
- Ante un 409 `LOT_LOCKED` en el checkout: mensaje del servidor y recarga del evento (`viewBuy`), así se
  ve la tanda que quedó activa.
- Helper compartido `lotBuyable(l) = l.ticketsAvailable > 0 && !l.locked` en `common.js` para no repetir
  la condición en los ~6 lugares que hoy miran `ticketsAvailable`.

**Admin (`frontend/adminGt/index.html`):**
- En cada lote (crear evento y editar): selector de dos modos, «A la vez» / «Se activa después de que se agote la anterior» (`afterPrevious`), y botones ↑/↓ que llaman a `lots-order` con la lista completa.
- Etiqueta de estado por lote: «En venta» / «Próximamente» / «Agotada» (desde `locked` y el cupo).
- Ayuda corta bajo la lista: «Un lote que se activa después de la anterior se habilita cuando se agota el lote de arriba. "Agotar" adelanta al siguiente.»
- Sin cambios en `/organizadorGt` (solo muestra totales).

## T-7. Estructura (nuevo o modificado)
```
backend/models/Lot.js                 + afterPrevious
backend/utils/tiers.js                NUEVO: lockedLotIds(lots)
backend/utils/lots.js                 parseLotInput (afterPrevious) y withLots (locked, ocultar afterPrevious)
backend/controllers/lotController.js  afterPrevious en alta/edición, reorderLots
backend/controllers/eventController.js afterPrevious en los lotes iniciales
backend/controllers/purchaseController.js  bloqueo de lotes del evento + 409 LOT_LOCKED en el checkout
backend/routes/eventRoutes.js         PUT /:eventId/lots-order (protect, admin)
backend/test/tiersUnit, tiersCheckout, tiersAdmin, tiersApi, uiTiers, uiTiersAdmin .test.js   NUEVOS (+ tiersFixes.test.js)
frontend/common.js, index.html, event.css, adminGt/index.html
```

## T-8. Decisiones
- **DT-1** Opt-in por lote con `afterPrevious` (boolean; antes `tierGroup`, reemplazado en TT.11); false = como hoy. Ningún evento existente cambia.
- **DT-2** Orden = `position` existente + endpoint de reorden atómico.
- **DT-3** Activación calculada en vivo, sin estado: una tanda que recupera cupo vuelve a ser la actual y
  bloquea a las siguientes (pendiente de confirmar por el usuario, ver P-1).
- **DT-4** Validación dentro de la transacción, con las cadenas bloqueadas en orden por id; 409
  `LOT_LOCKED`. Sin desborde automático a la tanda siguiente (P-2).
- **DT-5** La aprobación tardía no revalida tandas.
- **DT-6** No es `[SEGURIDAD]`: no toca auth, permisos, secretos ni datos personales (las rutas de
  escritura siguen `protect, admin`). Sí toca qué se puede vender: se cubre con tests del servidor.

## T-9. Riesgos
| Riesgo | Mitigación |
|---|---|
| Concurrencia en el cambio de tanda (SQLite no bloquea filas) | Bloqueo de todos los lotes del evento en la transacción; prueba manual opcional en Postgres local (TT.08). |
| Admin se confunde con los nombres de grupo | Eliminado en TT.11: solo hay dos modos por lote. |
| La tanda 2 se vende y después la 1 recupera cupo (la 2 se vuelve a bloquear) | Comportamiento documentado (DT-3); se ve en el panel con la etiqueta de estado. |
| Columna nueva con `DB_SYNC_ALTER=false` | Nota de despliegue en `MEMORIA.md` (TT.09). |

---

# PLAN — Estadísticas de ventas por tanda y por paquete en «Compradores» (2026-11-25)

Tareas: `TAREAS.md` > «Estadísticas por tanda (ES.xx)». Independiente de los planes de arriba.
Pedido del usuario: «cambiar las estadísticas que se ven en la pantalla de compradores, para poder ver las
ventas por tanda, y por paquete, según esa tanda».

## E-1. Objetivo
En la pantalla «Compradores» de `/adminGt` y `/organizadorGt`, además de los totales del evento, ver **por
cada tanda (lote)** cuántas entradas se vendieron y cuánto se recaudó, y **dentro de cada tanda** el desglose
entre entradas sueltas y cada paquete. Los dos paneles muestran los mismos números con la misma lógica.
Sin cambios en el modelo de datos, en el checkout ni en los permisos.

## E-2. Vocabulario (tal como está en el código)
- **Tanda** = un `Lot` del evento (orden `position, createdAt, id`, como `withLots`). No se agrupan las cadenas
  de `afterPrevious` en esta versión (ver duda abierta EQ-3).
- **Paquete** = línea `PurchaseItem` con `packSize` no nulo. `PurchaseItem` **no guarda `packId`**: un paquete
  se identifica por **(lotId, packSize, discountPercent)**. Si el admin editó el % de un pack, las ventas con el
  % viejo y con el nuevo salen en filas separadas (es información real: se vendieron a precios distintos).
- **Entradas sueltas** = línea con `packSize` nulo, y también las compras viejas sin líneas (lote en la compra).

## E-3. Definición de cada métrica
Fuente: las compras del evento (`Purchase` + `items` + `Tickets`) y los lotes y packs actuales del evento.
Todos los importes se calculan en **centavos enteros** y se devuelven en pesos con 2 decimales.

**Conjuntos base**
- *Compra vendida* = `status = "completed"` y `courtesy = false`.
- *Compra cortesía* = `status = "completed"` y `courtesy = true` (sin lote, total 0, no usa cupo).
- *Compra en pago* = `status = "pending"` (retiene cupo).
- *Compra devuelta* = `status = "refunded"` (entradas `void` o ya usadas; **el cupo NO se devuelve**, ver
  `voidPurchase`). `failed` no cuenta para nada (su cupo ya se liberó).
- *Líneas de una compra* = sus `items`; si no tiene, la compra misma (`lotId`, `lotName`, `unitPrice`,
  `quantity`) como una línea suelta; si tampoco tiene `lotId` (muy vieja), va al grupo «Sin lote».
- Una compra `completed` solo tiene entradas `valid`/`used` (anular siempre pasa la compra a `refunded`), así
  que para compras vendidas «entradas» = suma de `quantity` de sus líneas = cantidad de `Tickets`.

**Totales del evento (tarjetas de arriba; iguales en admin y organizador salvo «Cortesías», ver EQ-1)**
| Tarjeta | Definición |
|---|---|
| Entradas vendidas | Σ `quantity` de las líneas de compras vendidas. **Excluye cortesías** (hoy el organizador las incluye: se unifica al criterio del admin, ver DE-4). |
| Recaudado | Σ `totalPrice` de compras vendidas (las cortesías suman 0 igual). |
| Cortesías | Cantidad de entradas de compras cortesía. Se muestra solo si es > 0 y solo al admin: oculto al organizador hasta que el usuario decida (EQ-1). |
| Ingresaron | `used` / total de `Tickets` de compras `completed` (vendidas + cortesías): como hoy. |
| Disponibles | Σ `ticketsAvailable` de los lotes actuales (= `event.ticketsAvailable`), incluye tandas «Próximamente». |
| En pago (nueva, chica) | Σ `quantity` de las líneas de compras en pago. Solo si es > 0. |

**Por tanda (una fila por lote actual del evento, en su orden, aunque tenga 0 ventas)**
| Campo | Definición |
|---|---|
| Nombre | Nombre actual del lote. Si las ventas se hicieron con otro nombre (`lotName` guardado distinto), se aclara «vendida como «X»». Dos lotes con el mismo nombre se distinguen por `lotId` y en pantalla con su número de orden. |
| Estado | «Agotada» si `ticketsAvailable = 0`; si no, «Próximamente» si `locked`; si no, «En venta» (misma regla que TT.07). |
| Asignadas | `Lot.quantity` actual. |
| Vendidas | Σ `quantity` de líneas de compras vendidas con ese `lotId`. |
| Recaudado | Σ (`unitPrice` en centavos × `quantity`) de esas líneas. |
| En pago | Σ `quantity` de líneas de compras en pago de ese lote. |
| Devueltas | Σ `quantity` de líneas de compras devueltas de ese lote (siguen ocupando cupo). |
| Disponibles | `Lot.ticketsAvailable`. |
| Ingresaron | `Tickets` `used` de compras `completed` no cortesía con ese lote (`Ticket.lotId`; si es nulo, el `lotId` de la compra). Solo por tanda: un `Ticket` no sabe de qué línea/paquete salió. |

Control de cuadre por tanda (lo verifica el tester con datos nuevos, no se muestra): `Asignadas − Disponibles
= Vendidas + En pago + Devueltas`. Puede no cumplirse con datos migrados de antes de los lotes; la pantalla no
depende de eso.

**Dentro de cada tanda (desglose)**
- Fila «Entradas sueltas» (siempre, aunque sea 0): entradas y recaudado de las líneas sin `packSize`.
- Una fila por cada paquete **vendido** (clave `packSize` + `discountPercent` normalizado a 2 decimales) y por
  cada `Pack` **actual** de ese lote aunque tenga 0 ventas: etiqueta «Pack ×N (−D %)», paquetes vendidos
  (= entradas / N), entradas y recaudado. Si un paquete vendido no coincide con ningún `Pack` actual del lote,
  se marca «ya no está a la venta».
- Σ de las filas del desglose = Vendidas y Recaudado de la tanda (siempre, por construcción).

**Grupos extra (solo si tienen datos), al final de la lista**
- «Lote borrado: «lotName»» — ventas cuyo `lotId` ya no existe en el evento (posible hoy: ver DE-6), con su
  desglose. Sin asignadas/disponibles/estado.
- «Sin lote» — compras vendidas muy viejas sin líneas ni `lotId`: entradas = `Purchase.quantity`, recaudado =
  `totalPrice`.
- «Ajuste de redondeo» — por compra vendida, `totalPrice` en centavos − Σ líneas en centavos; se acumula y se
  muestra solo si ≠ 0. Con el checkout actual da 0 (el total se redondea una sola vez sobre líneas que ya están
  en centavos); existe para que **Σ tandas + extras = Recaudado** siempre, también con datos viejos.

**Invariantes (los testea `tester`)**
- Σ Vendidas de tandas + lotes borrados + «Sin lote» = Entradas vendidas.
- Σ Recaudado de tandas + lotes borrados + «Sin lote» + ajuste = Recaudado (en centavos, exacto).
- Las cortesías, las compras `failed` y las `pending` no suman a Vendidas ni a Recaudado.

## E-4. Contrato de datos
**Se calcula en el backend** y viaja en la respuesta que la pantalla ya pide:
`GET /api/purchases/event/:eventId` (`protect, eventManager`, sin cambios de permisos) devuelve, además de
`purchases`, un objeto `stats`:

```jsonc
{
  "success": true,
  "purchases": [ /* igual que hoy, + lotId en items y en Tickets */ ],
  "stats": {
    "totals": { "sold": 0, "revenue": 0, "courtesies": 0, "admitted": 0, "admittable": 0,
                "available": 0, "pending": 0 },
    "lots": [{
      "lotId": "uuid", "name": "General 1", "position": 0, // null si deleted
      "soldAs": ["General"],            // lotName guardados distintos del nombre actual ([] si no hay)
      "deleted": false,                 // true = el lote ya no existe (grupo «Lote borrado»)
      "status": "on_sale",              // "on_sale" | "locked" | "sold_out" | null si deleted
      "quantity": 100, "available": 40, // null si deleted
      "sold": 55, "revenue": 550000, "pending": 3, "refunded": 2, "admitted": 10,
      "breakdown": [
        { "kind": "single", "tickets": 35, "revenue": 350000 },
        { "kind": "pack", "packSize": 4, "discountPercent": 10, "packs": 5, "tickets": 20,
          "revenue": 180000, "offered": true }
      ]
    }],
    "noLot": { "sold": 0, "revenue": 0 },  // null si no hay
    "roundingAdjustment": 0                 // pesos; 0 casi siempre
  }
}
```
- Importes en **número** (pesos, 2 decimales, calculados desde centavos enteros). `discountPercent` en número.
- `lots` en el orden del evento; los grupos `deleted: true` van al final, ordenados por nombre.
- Se agrega `lotId` a los `attributes` de `items` (`PurchaseItem`) y de `Tickets` en el `include`. No es dato
  personal. `Purchase.lotId` ya viaja. No se agrega nada más a `purchases` (el `accessToken` que ya viaja es
  H-11 / T3.01, fuera de este plan).
- Los paneles dejan de calcular las tarjetas en el navegador: leen `stats`.
- Si el cálculo falla, la respuesta sigue siendo 200 con `purchases` y **`stats: null`** (el error se registra sin datos personales). El panel muestra un aviso y la lista de compras se muestra igual.

## E-5. Archivos a tocar
```
backend/utils/salesStats.js               NUEVO: buildSalesStats({ lots, lockedIds, packs, purchases }) pura
backend/controllers/purchaseController.js getEventPurchases: lotId en attributes, lee lotes y packs del evento
                                          (orden de withLots + lockedLotIds), agrega stats
backend/test/salesStats.test.js           NUEVO: unitarios de la función pura
backend/test/salesStatsApi.test.js        NUEVO: e2e con SQLite + pasarela mock + permisos
backend/test/uiSalesStats.test.js         NUEVO: render compartido (vm, como uiTiers) y uso en los dos paneles
frontend/common.js                        renderSalesStats(stats, { showCourtesies }) -> HTML (con esc())
frontend/adminGt/index.html               viewBuyers usa stats y renderSalesStats
frontend/organizadorGt/index.html         viewBuyers usa stats y renderSalesStats
frontend/panel.css                        estilos de la tabla por tanda (si el diseño lo pide)
MEMORIA.md, CLAUDE.md                     definición de métricas y del campo stats (documentador)
```

## E-6. Decisiones
- **DE-1 Cálculo en el backend, función pura.** Una sola fuente para los dos paneles, testeable con
  `node:test` sin navegador, y con acceso a los lotes y packs actuales y a `lotId`. Evita además que el
  organizador dependa de `myEvents` cargado en otra vista (hoy `eventById` puede estar viejo o vacío si se
  entra directo por la URL). Sin endpoint nuevo: el dato viaja con la lista que ya se pide.
- **DE-2 Render compartido en `common.js`.** Admin y organizador llaman a la misma función; cada panel solo
  decide dónde ponerla. Nada de lógica de cálculo en el frontend.
- **DE-3 Agrupar por `lotId`, no por nombre.** Resuelve lotes renombrados, dos lotes con el mismo nombre y lotes
  borrados. El nombre que se muestra es el actual; el guardado se muestra como «vendida como».
- **DE-4 «Entradas vendidas» sin cortesías en los dos paneles.** Hoy el admin excluye cortesías y el
  organizador no (cuenta todos los `Tickets` pagos): el organizador está sobrecontando. Se unifica.
- **DE-5 Paquete = (packSize, discountPercent)** porque la compra no guarda `packId` (no se cambia el modelo).
- **DE-6 No se corrige aquí, se registra:** `deleteLot` comprueba solo `Purchase.count({ lotId })`, que es nulo
  en compras de varios lotes o con suelta + pack del mismo lote; un lote vendido solo así se puede borrar. Las
  estadísticas lo cubren con «Lote borrado». Arreglo propuesto como tarea aparte (ES.08), a confirmar.
- **DE-7 Sin cambios de modelo ni de despliegue** (`DB_SYNC_ALTER` no importa). Sin cambios en el CSV.
- **DE-8 Seguridad:** no cambia quién accede (sigue `protect, eventManager`) ni agrega datos personales; solo
  agrega agregados y `lotId`. Igual se marca `[SEGURIDAD]` porque toca la respuesta de un endpoint con datos de
  compradores al que entra el organizador; el tester verifica que el organizador de otro evento recibe 403.
  El render usa `esc()` en todo texto (nombres de lote los escribe el admin).

## E-7. Supuestos
- Las compras `refunded` no devuelven cupo (comportamiento actual de `voidPurchase`); por eso «Devueltas» se
  muestra por tanda, para que asignadas − disponibles se entienda.
- Un evento tiene a lo sumo unos miles de compras: calcular en memoria en cada pedido alcanza.
- «Ingresaron» por paquete no es posible sin cambiar el modelo (el `Ticket` no guarda su línea); queda por tanda.

## E-8. Dudas abiertas para el usuario
- **EQ-1** (abierta) ¿El organizador ve la tarjeta «Cortesías» (cantidad)? Hoy no la ve pero sí ve esas compras en
  la lista. Estado: oculto al organizador hasta que el usuario decida.
- **EQ-2** ¿Mostrar «En pago» y «Devueltas» por tanda, o solo vendidas/recaudado/disponibles? Propuesta: sí,
  en letra chica.
- **EQ-3** ¿«Tanda» es cada lote (lo planificado) o quiere además un subtotal por cadena (p. ej. «General» =
  General 1 + 2 + 3)? Si quiere subtotal, se agrega después sin rehacer nada (el organizador hoy no recibe
  `afterPrevious`).
- **EQ-4** ¿Arreglar ya el borrado de lotes con ventas en carrito (DE-6, tarea ES.08)?
- **EQ-5** ¿Sumar el paquete al CSV de compradores? Fuera de alcance por ahora.

---

# PLAN — «Compradores» paginado y totalizadores de ventas guardados (2026-11-25, versión 2)

Tareas: `TAREAS.md` > «Compradores paginado (PC.xx)». Se construye **encima de ES.xx** (sin commit en `main`).
Reemplaza la versión 1 de este plan (agregación SQL en cada lectura): el usuario eligió **totalizadores guardados**.
Pedido original: «necesitaria evitar que el se lea y se calcule cada ves que se abre el panel de compradores, para
hacerlo mas eficiente a nivel proceso. tambien deberia limitar mas los datos mostrados en el panel, haciendo varias
paginas de estos. para que no se haga siempre un select grande de toda la base. trayendo de hasta 20 compradores en
cada pagina». Segundo pedido: «implementa los totalizadores guardados y dejalo andando local para probar».

## P-1. Objetivo y decisiones del usuario
Hoy `GET /api/purchases/event/:eventId` lee **todas** las compras con sus `Tickets` e `items`, calcula `stats` en
memoria (`buildSalesStats`) y el navegador filtra, busca y arma el CSV. `Purchase.eventId`, `PurchaseItem.purchaseId`
y `Ticket.purchaseId` no tienen índice.

Decidido por el usuario:
- Las ventas por tanda y tipo de venta (suelta / cada pack), y los totales del evento, quedan **guardados** en una
  tabla nueva de totalizadores. Sin columnas nuevas en tablas existentes.
- **Un solo módulo** del backend (`utils/salesTotals.js`) los actualiza, **en la misma transacción** de cada operación,
  con **incrementos atómicos**. Las reglas de negocio (qué cuenta como vendida, en pago, devuelta, cortesía, sin lote,
  ajuste, ingreso) viven solo ahí, en una función pura testeable.
- Al leer, la base **no agrupa ni calcula**: el back devuelve las filas tal cual y el **frontend** hace las cuentas de
  presentación (sumas por tanda y del evento, paquetes = entradas / tamaño, pesos desde centavos).
- Reconstrucción/verificación contra las compras e inicialización de las ventas existentes (idempotente).
- Ingresos en puerta (online y sync offline) incluidos.
- Lista paginada en el servidor, **hasta 20 compras** por página; búsqueda por **POST** (el email no va en la URL);
  los 3 índices aprobados; CSV en endpoint aparte bajo demanda, **auditado** sin datos personales, horas de
  Argentina; búsqueda que distingue acentos (como hoy). El organizador sigue sin ver la tarjeta «Cortesías».
- Prueba local con SQLite y pasarela mock en el contenedor; para Postgres, un guion que corre el usuario en su PC.

## P-2. Modelo de datos (tarea PC.02, `dba`) [MODELO: tabla nueva]
Modelo `SalesTotal`, tabla **`SalesTotals`**. Una fila por **(evento, cubeta)**. Tres clases de cubeta (`kind`):

| `kind` | Una fila por | Qué cuenta |
|---|---|---|
| `event` (cabecera, siempre existe si el evento tuvo alguna compra) | evento | Totales que no pertenecen a una tanda + `version` |
| `line` | evento × lote × tipo de venta (suelta / pack tamaño+%) × nombre vendido | Entradas e importes de las líneas |
| `admit` | evento × lote | Entradas `used` de compras vendidas (no cortesía) de ese lote |

Columnas (todas `NOT NULL DEFAULT 0` salvo que se indique):
```
id                 UUID PK
eventId            UUID NOT NULL (sin FK con borrado en cascada; el evento con compras no se borra)
bucket             STRING(200) NOT NULL   clave canónica que arma SOLO el módulo:
                                          "event" | "admit:<lotId>" | "line:<lotId>:<packSize|0>:<descuento×100>:<lotName>"
kind               STRING(10) NOT NULL    event | line | admit
lotId              UUID NULL              (line, admit)
lotName            STRING(60) NULL        (line) nombre guardado en la línea, para «vendida como» y «Lote borrado»
packSize           INTEGER NULL           (line) null = entradas sueltas
discountPercent    DECIMAL(5,2) NULL      (line) normalizado a 2 decimales
soldTickets        INTEGER                (line) entradas de compras completed no cortesía
soldCents          BIGINT                 (line) Σ round(unitPrice×100) × quantity de esas líneas
pendingTickets     INTEGER                (line) líneas de compras pending
refundedTickets    INTEGER                (line) líneas de compras refunded
admittedTickets    INTEGER                (admit) used del lote; (event) used de TODAS las completed, cortesías incluidas
admittableTickets  INTEGER                (event) Tickets de compras completed (vendidas + cortesías)
revenueCents       BIGINT                 (event) Σ round(totalPrice×100) de compras vendidas
courtesyTickets    INTEGER                (event) entradas de cortesías completed
noLotTickets       INTEGER                (event) «Sin lote»: compras vendidas viejas sin líneas ni lotId (quantity)
noLotCents         BIGINT                 (event) ídem, por totalPrice
pendingNoLotTickets INTEGER               (event) pending sin líneas ni lotId (suman al «En pago» total)
roundingCents      BIGINT                 (event) Σ (totalCents − Σ líneas) de compras vendidas con lote (puede ser < 0)
lastSaleAt         DATE NULL              (line) createdAt más reciente de una compra registrada en la cubeta
version            BIGINT                 (event) +1 en cada escritura del evento (diagnóstico / detección)
createdAt, updatedAt
```
- Índice **único** `sales_totals_event_bucket (eventId, bucket)`: es la clave de los upserts y el único índice que
  usa la lectura (`WHERE eventId = ?`). Las claves van en `bucket` (no se arma un único con columnas nulas: en
  Postgres dos `NULL` no chocan y se duplicarían filas).
- Lo que **no** se guarda (se lee en vivo, son pocas filas): lotes actuales (nombre, cantidad, disponibles, orden,
  `locked`) y packs actuales (`offered`). Por eso editar/borrar/reordenar lotes y packs **no escribe** totalizadores;
  las filas de un lote borrado siguen ahí y el front las muestra como «Lote borrado».
- Las filas no se borran cuando quedan en 0 (el front ignora las que tienen todos los contadores en 0; la verificación
  trata «fila ausente» = «todo 0»).
- Más los 3 índices aprobados: `purchases_event_created_id` `Purchases(eventId, createdAt, id)`,
  `purchase_items_purchase_id` `PurchaseItems(purchaseId)`, `tickets_purchase_id` `Tickets(purchaseId)`.
- **Despliegue:** con `DB_SYNC_ALTER=false`, `sequelize.sync()` **crea las tablas que faltan y los índices que faltan
  por nombre** (`node_modules/sequelize/lib/model.js`, `Model.sync`, ~l. 988-1000): no hay que tocar la variable.
  `CREATE INDEX` sin `CONCURRENTLY` bloquea un momento las escrituras de cada tabla: desplegar fuera de un pico de
  ventas. No usar `concurrently: true` (si falla queda un índice inválido con ese nombre y `sync` no lo reintenta).

## P-3. El módulo `utils/salesTotals.js` (única fuente de reglas)
**Función pura de contribución** — `contributionOf({ purchase, lines, ticketCounts }, status) → Map<bucket, deltas>`:
lo que una compra aporta a los totalizadores **si estuviera en ese estado** (E-3 sin cambios):
- `completed` y no cortesía: por línea con lote → `line` (`soldTickets`, `soldCents`); cabecera `revenueCents +=
  totalCents`; si no tiene líneas ni `lotId` → `noLotTickets/noLotCents`; si no → `roundingCents += totalCents −
  Σ líneas`; `admittableTickets += tickets`, `admittedTickets += used` en cabecera y `admit:<lote>` (por
  `ticket.lotId ?? purchase.lotId`).
- `completed` y cortesía: `courtesyTickets += quantity`, `admittableTickets`, `admittedTickets` (solo cabecera).
- `pending`: `line.pendingTickets` por línea con lote; sin lote → `pendingNoLotTickets`.
- `refunded`: `line.refundedTickets` por línea con lote (sin lote: nada, como hoy).
- `failed` (y cortesía anulada `refunded`, que no tiene lote): nada.
- «Líneas» = `items` o, si no hay, la compra misma (`itemsOf`). Centavos con `Math.round(Number(x) * 100)`.

**Escritura** — `recordPurchaseTransition(purchase, from, to, transaction)` aplica `contribution(to) −
contribution(from)` (`from = null` al crear). Lee las líneas y el conteo de entradas (`total`, `used` por lote)
dentro de la misma transacción, con la compra ya bloqueada. `recordTicketUse(ticket, purchase, transaction)` para un
ingreso: `+1 admittedTickets` en cabecera y, si no es cortesía, en `admit:<lote>`.
- Upsert atómico portable (Postgres y SQLite ≥ 3.24):
  `INSERT … ON CONFLICT ("eventId","bucket") DO UPDATE SET "soldTickets" = "SalesTotals"."soldTickets" +
  excluded."soldTickets", …`, con valores por `bind`. `lastSaleAt` = el mayor (`GREATEST` en Postgres, `MAX(a,b)` en
  SQLite, con `COALESCE` por los nulos). Nunca leer-sumar-guardar en JS.
- **Orden de bloqueo fijo:** en cada transacción las cubetas se escriben **ordenadas por `bucket`** y la cabecera
  `event` **siempre primero** (se escribe aunque su delta sea 0; también suma `version`). Los totalizadores son
  **siempre lo último** que toca la transacción antes del commit, así el bloqueo de la cabecera dura lo mínimo.
- Delta todo en 0 en una cubeta `line`/`admit` → no se escribe esa cubeta (la cabecera sí).
- Si el upsert falla, falla la transacción entera (no hay escritura «a medias» ni compra sin totalizar).

**Reconstrucción / verificación** — `rebuildEvent(eventId, { repair })`:
1. En una transacción, upsert de la cabecera (toma su bloqueo de fila: los escritores del evento esperan).
2. Recorre las compras del evento en tandas de 200 (keyset `createdAt, id`) y suma `contribution(estado actual)`.
3. Compara con las filas guardadas (ausente = 0). Devuelve las diferencias por cubeta (solo números y ids, sin datos
   personales). Con `repair: true`, reescribe las filas del evento con lo calculado.
- Correcta frente a escritores concurrentes: todo escritor toma primero la cabecera, así que la reconstrucción ve todo
  lo ya confirmado y lo que todavía no confirmó se suma después, encima del resultado.
- `lastSaleAt` se reconstruye con las compras de **todos** los estados (incluidas `failed`), igual que el incremental
  (que nunca lo baja). Diferencia con hoy, solo en el título de un «Lote borrado»: puede tomar el nombre de una compra
  ya fallida.

## P-4. Puntos de escritura (cada uno llama al módulo dentro de su transacción)
| # | Operación | Dónde | Transición |
|---|---|---|---|
| 1 | Checkout: crea la compra y sus líneas | `createCheckoutSession`, transacción de la reserva, después de `PurchaseItem.bulkCreate` | `null → pending` |
| 2 | Falla la pasarela al crear el pago | `createCheckoutSession` (`catch`): hoy guarda `failed` sin bloquear; pasa a bloquear la compra y revalidar `pending` | `pending → failed` |
| 3 | Webhook aprobado | `handlePaymentWebhook`, después de `Ticket.bulkCreate` | `pending → completed` |
| 4 | Webhook aprobado tras vencer (vuelve a reservar) | ídem, rama `lateApproval` | `failed → completed` |
| 5 | Webhook rechazado / devuelto sobre `pending` | ídem | `pending → failed` |
| 6 | Webhook devolución o contracargo sobre `completed` | `voidPurchase` | `completed → refunded` |
| 7 | Vencimiento (barrido cada 5 min) | `releaseExpiredPurchases`, por compra bloqueada | `pending → failed` |
| 8 | Anulación desde el panel | `voidPurchaseFromPanel` → `voidPurchase` | `completed → refunded` |
| 9 | Cortesía: alta | `createCourtesy`, después de `Ticket.bulkCreate` | `null → completed` (cortesía) |
| 10 | Cortesía: anulación | `voidCourtesy` → `voidPurchase` | `completed → refunded` |
| 11 | Ingreso en puerta, online y sync offline (mismo camino) | `checkinController.applyScan`, solo si el `Ticket.update` condicional afectó 1 fila | `recordTicketUse` |
| 12 | Migración vieja al arrancar (asigna `lotId` a compras viejas) | `migrateEventsToLots`: si migra un evento, `rebuildEvent(repair)` de ese evento | reconstrucción |

`voidPurchase` es compartida (6, 8, 10): la transición se registra **dentro** de `voidPurchase`, una sola vez.
No escriben totalizadores (se leen en vivo o no cambian números): alta/edición/«Agotar»/borrado/reorden de lotes,
packs, cambios de tanda (se derivan de `ticketsAvailable`/`afterPrevious`/`position`), editar nombre/email de una
cortesía, reenvíos, edición del evento, cancelar/borrar evento. Cambios a mano en la base: se detectan con la
verificación (P-6).

**Idempotencia** (la da el estado de la compra, no el módulo): cada transición ocurre con la compra **bloqueada**
(`FOR UPDATE`) y con su estado **revalidado**; si el estado ya no es el esperado no hay transición ni escritura.
- Webhook repetido → `already_processed`, nada. Doble anulación → la segunda ve `refunded` (400/409), nada.
- Vencimiento + pago tardío → son dos transiciones distintas (`pending → failed`, después `failed → completed`),
  serializadas por el bloqueo de la compra; cada una revalida.
- Escaneo repetido o el mismo código desde dos dispositivos → solo el `UPDATE … WHERE status = 'valid'` que afectó
  1 fila suma.
- Escaneo concurrente con una anulación: si el escaneo confirma primero, `voidPurchase` cuenta ese `used` y lo resta
  al pasar a `refunded`; si la anulación confirma primero, el `UPDATE` del escaneo afecta 0 filas y no suma.

**Contención y deadlocks (Postgres):** orden global de bloqueos `Purchase` → `Lot` (por id, como hoy) → `Ticket` →
`SalesTotals` (cabecera, luego cubetas por `bucket`). Nadie bloquea otra cosa después de los totalizadores, y la
reconstrucción solo toma la cabecera y lee: no hay ciclos. La cabecera es una fila caliente por evento (cada compra,
pago y escaneo pasa por ella): se mantiene breve por ir al final de transacciones cortas; los escaneos ya son una
transacción por escaneo. Con decenas de escrituras por segundo alcanza; si en el ensayo de Postgres (PC.12) aparece
espera alta, la alternativa es sacar `admittedTickets` de la cabecera (sumar las `admit` en el front) — sin hacer ahora.

## P-5. API [SEGURIDAD]
Todas con `protect, eventManager` (admin u organizador de ese evento; staff 403, sin token 401, evento inexistente
404), evento desde `req.managedEvent`, `Cache-Control: no-store`.

**`GET /api/purchases/event/:eventId/stats`** — lee, no calcula:
```jsonc
{
  "success": true,
  "generatedAt": "ISO",
  "rows": [ /* filas de SalesTotals del evento: kind, lotId, lotName, packSize, discountPercent y contadores
               (los BIGINT como número entero) */ ],
  "lots": [ { "id", "name", "position", "quantity", "ticketsAvailable", "locked" } ],  // withLots, en su orden
  "packs": [ { "lotId", "quantity", "discountPercent" } ]
}
```
Consultas: filas del evento (por el índice único) + lotes + packs. Si falla la lectura de totalizadores: 200 con
`rows: null` y el panel muestra el aviso de hoy. No viaja `afterPrevious`.

**`POST /api/purchases/event/:eventId/list`** — página de compras. Body JSON:
`{ page?: 1..10000, pageSize?: 1..∞ (se usa como máximo 20), status?: "all"|"completed"|"pending"|"failed"|"refunded",
q?: string ≤ 100 }`. Tipos estrictos (`page` "2" como texto → 400); `q` se recorta y `""` = sin búsqueda.
Respuesta `{ success, purchases, page, pageSize, total, totalPages }`; cada compra con la **misma forma que hoy**.
- Unidad = **compra**. Orden `createdAt DESC, id DESC`, `offset`. Página pasada del final → `purchases: []`.
- Búsqueda (igual que hoy: nombre, email, `Purchase.lotName`, código de sus entradas), sin distinguir mayúsculas y
  **sí acentos**: `lower(col) LIKE :p ESCAPE '!'`, con `!`, `%` y `_` escapados con `!`, y para el código
  `EXISTS (SELECT 1 FROM "Tickets" t WHERE t."purchaseId" = "Purchase"."id" AND lower(t."code") LIKE :p ESCAPE '!')`.
  Valores solo por `replacements`/`bind`. (SQLite: `lower` solo ASCII; Postgres: depende de `lc_ctype`.)
- Consultas: `count`; ids de la página sin includes con `limit/offset`; las compras de esos ids con sus includes y
  sin `limit` (≤ 4 por pedido, sin N+1, sin la subconsulta de Sequelize con `limit` + `hasMany`).
- **`GET /api/purchases/event/:eventId`** queda como alias del POST sin body (página 1, `status: all`, 20 por página,
  sin `q`, ignora la query): compatibilidad para tests y consumidores viejos. Ya no trae `stats`.

**`GET /api/purchases/event/:eventId/export`** — CSV completo bajo demanda. Igual que el CSV de hoy (BOM, `;`, CRLF,
una fila por entrada, mismas columnas y textos, orden de la lista y entradas por código), con la protección contra
fórmulas en el servidor (`'` delante de `= + - @ \t \r`, comillas duplicadas), fechas en `es-AR` /
`America/Argentina/Buenos_Aires`, `Content-Disposition: attachment; filename="compradores-<título saneado>.csv"`,
lectura por tandas de 200 y escritura en streaming (error a mitad → `res.destroy()`). Auditoría
**`PURCHASES_EXPORT`** (no estricta; `details: { rows }`, sin datos personales). El navegador lo baja con `fetch`
+ `Authorization` → `Blob`.

El logger de desarrollo de `server.js` pasa a registrar `req.path` (no la query).

## P-6. Inicialización, despliegue y detección de diferencias
- **Al arrancar** (`server.js`, después de `sync`, `migrateEventsToLots` y `migrateStaffEvents`, **antes de
  `listen`**): `initSalesTotals()` construye (`rebuildEvent(repair)`) cada evento que tiene compras y no tiene
  cabecera. Idempotente: el segundo arranque no hace nada. Si falla, el servicio no arranca (como si fallara `sync`):
  Render mantiene la versión anterior.
- **Instancia vieja escribiendo mientras arranca la nueva:** la vieja no conoce la tabla, así que sus ventas,
  vencimientos y escaneos de esa ventana (segundos a pocos minutos) no se suman. Por eso, **una vez**, a los
  `SALES_TOTALS_RECHECK_MINUTES` (por defecto 10) de arrancar, se corre `rebuildEvent(repair)` de los eventos con
  compras o entradas cambiadas desde 30 min antes del arranque (`updatedAt`). Hasta entonces los números de esos
  eventos pueden estar cortos: aceptado y documentado.
- **Detección:** cada diferencia que encuentra la verificación se registra como
  `TOTALES_DESCUADRADOS evento=<id> cubetas=<n>` (sin datos personales) y se audita `SALES_TOTALS_REPAIR`.
  Script `npm run totals:check -- [--event <id>] [--repair]` (solo lee si no se pasa `--repair`) para correr a mano,
  en local o en el shell de Render. Verificación periódica: no por ahora (leería todas las compras, justo lo que se
  quiere evitar); se puede sumar después si el chequeo posterior al deploy encuentra diferencias seguido.
- Primer deploy: tabla e índices los crea `sync` sin `alter`; la carga inicial lee una vez todas las compras (por
  evento, en tandas). Correr antes `npm run totals:check` en la copia local de Postgres del usuario (PC.12).

## P-7. Frontend
- `common.js`: `salesStatsFromTotals({ rows, lots, packs })` → el objeto `stats` del contrato E-4 (**sin cambiar**
  `renderSalesStats`). Solo sumas de presentación: por tanda, Σ de sus filas `line` (vendidas, recaudado, en pago,
  devueltas) y `admit`; desglose por (packSize, %) uniendo nombres; `packs = tickets / packSize`; `soldAs` = nombres
  con ventas distintos del actual; lotes de filas sin lote actual → «Lote borrado» (nombre = el de `lastSaleAt` más
  reciente); estado desde `ticketsAvailable`/`locked`; totales del evento = Σ tandas + cabecera; centavos → pesos.
  Ninguna regla de negocio (qué cuenta como vendida) está en el front.
- Los paneles: al abrir, piden `/stats` y la página 1 (`status: "completed"`) en paralelo; paginar, filtrar o buscar
  solo pide `POST /list` (espera ~300 ms al tipear, filtro/búsqueda → página 1, descarta respuestas viejas);
  paginador según PC.01; «Anular» recarga `/stats` y la página actual; «Exportar CSV» usa `/export`; se borra el
  filtrado, la búsqueda y el armado del CSV en el navegador. El organizador no ve «Cortesías» (como hoy).

## P-8. Archivos
```
backend/models/SalesTotal.js            NUEVO (PC.02)       backend/models/{Purchase,PurchaseItem,Ticket}.js  índices
backend/utils/salesTotals.js            NUEVO: contribución, transiciones, upsert, rebuild/verify, init
backend/scripts/totalsCheck.js          NUEVO + "totals:check" en package.json
backend/utils/buyersQuery.js            NUEVO: validación del body, escape LIKE, where
backend/utils/buyersCsv.js              NUEVO: celdas seguras, filas, fechas
backend/controllers/purchaseController.js, courtesyController.js, checkinController.js, utils/purchases.js,
  utils/migrateLots.js                  llamadas al módulo (P-4)
backend/controllers/purchaseController.js + routes/purchaseRoutes.js   /stats, /list, /export, alias GET
backend/server.js                       initSalesTotals antes de listen, rechequeo diferido, logger con req.path
backend/scripts/seedDemo.js             NUEVO (PC.11): datos de prueba local
frontend/common.js, adminGt/index.html, organizadorGt/index.html, panel.css
docs/postgres-totalizadores.md          NUEVO (PC.11): guion para Postgres en la PC del usuario
```
`utils/salesStats.js` (`buildSalesStats`) queda **solo como oráculo de tests** (deja de usarse en producción).

## P-9. Decisiones
- **DP-1** Página = compra, hasta 20 (decidido). **DP-2** Totalizadores guardados en `SalesTotals`, un módulo único,
  misma transacción, upsert atómico (decidido). **DP-3** Lotes y packs no se guardan: se leen en vivo, así sus ediciones
  no escriben totalizadores. **DP-4** Claves en `bucket` canónico para un único que funcione con nulos. **DP-5** La
  cabecera siempre primero y los totalizadores al final de la transacción (orden de bloqueo). **DP-6** Idempotencia por
  estado de la compra bloqueada y por `UPDATE` condicional del ticket. **DP-7** Carga inicial antes de `listen` +
  rechequeo único a los 10 min + script manual; sin chequeo periódico. **DP-8** Búsqueda por POST, sensible a acentos.
  **DP-9** CSV en el servidor, auditado, hora de Argentina. **DP-10** `GET /event/:id` como alias sin `stats`.

## P-10. Riesgos
| Riesgo | Mitigación |
|---|---|
| Un punto de escritura olvidado (hoy o en el futuro) desvía los números | Todo pasa por `recordPurchaseTransition` / `recordTicketUse`; test de frescura por cada fila de P-4; test oráculo (incremental = reconstrucción = `buildSalesStats`); `totals:check` y rechequeo post-deploy |
| Ventana de la instancia vieja en el deploy | Rechequeo con reparación a los 10 min (P-6) |
| Fila caliente (cabecera) en un evento grande | Transacciones cortas, totalizadores al final; ensayo de carga en Postgres (PC.12); alternativa documentada |
| Deadlocks | Orden global fijo de bloqueos (P-4); ensayo con escaneos + compras + anulaciones simultáneas en Postgres |
| Diferencias SQLite / Postgres (`ON CONFLICT`, `GREATEST`/`MAX`, `BIGINT` como texto en `pg`) | Módulo con rama por dialecto mínima y probada en los dos; `Number()` al leer |
| Tests que crean compras directo con `Purchase.create` quedan sin totalizar | Helper de test `rebuildEvent(repair)` después de sembrar datos a mano |
| Falla de la carga inicial impide arrancar | Ensayo con copia local antes del deploy; mensaje claro en el log |
| `SQLite` en memoria no admite transacciones simultáneas | La concurrencia real solo se prueba en Postgres (PC.12) |
| ES.xx sin commit | Conviene aprobarlo y commitearlo (o trabajar en rama) antes de PC.xx |

---

# PLAN — Estacionamiento (2026-11-30)

Tareas: `TAREAS.md` > «Estacionamiento (EC.xx)». Depende de los totalizadores (PC.xx), commit `e5a48a8`.
**Estado (2026-11-30):** programado en la rama `estacionamiento` (con commit y push); faltan revisión independiente, ensayo en
Postgres y aprobación del usuario. Ver `TAREAS.md`.

## EC-1. Objetivo y decisiones del usuario
Vender estacionamiento por evento, con su precio y cupo, y controlarlo en el ingreso.

- Los $20.000 son el **precio del estacionamiento en puerta**, para quien llega sin reserva previa y solo si queda
  lugar. Lo **define el organizador** en cada evento. Es **solo un aviso**: el sistema no cobra ni vende en puerta, ni
  controla el lugar físico disponible.
- Se puede comprar estacionamiento **sin** comprar entrada. Siempre se avisa que **no incluye la entrada al evento**.
- Tope propio por compra: no cuenta para el tope de entradas.
- **Sin tandas:** todos los lotes de estacionamiento se venden a la vez. No esperan a nadie ni hacen esperar a nadie.
- Cada estacionamiento lleva **nombre y apellido** y **patente obligatoria**.
- Se guarda en una **tabla nueva**.

Aceptado como propuesta (el usuario puede cambiarlo): QR validado contra el nombre, patente como referencia que no
bloquea; mismo staff con permiso por evento; un solo ingreso por QR.

**Fuera de alcance:** venta o cobro en puerta, cortesías y packs de estacionamiento, modo sin conexión, lectura
automática de patentes, que el comprador edite sus datos, borrado automático de datos.

## EC-2. Modelo de datos [MODELO] [SEGURIDAD]

| Cambio | Detalle |
|---|---|
| `Lot.kind` | `"ticket"` (por defecto) o `"parking"`. No se puede cambiar después de crear el lote |
| `PurchaseItem.kind` | Igual, copiado al comprar. Decide qué se emite aunque el lote cambie o se borre |
| `Event.parkingDoorPrice` | Decimal mayor que 0, nulo = no se muestra. Lo define el organizador o el admin. Solo texto informativo: no se cobra |
| `StaffEvent.access` | `"door"` (por defecto), `"parking"` o `"both"` |
| Tabla `ParkingPass` | `id`, `eventId`, `purchaseId`, `lotId`, `lotName`, `code` (único), `holderName`, `plate`, `status`, `usedAt`, `usedByDevice`, fechas. Índices: `(eventId, plate)`, `purchaseId` |
| Tabla `ParkingScan` | `id` (lo genera el dispositivo), `eventId`, `passId` (nulo), `code`, `deviceId`, `staffUserId`, `scannedAt`, `result` |

- Columnas nuevas de tipo como `STRING` con `isIn`, no `ENUM` (alterar un `ENUM` en Postgres es frágil).
- **`ParkingPass.status`:** `pending` → `valid` → `used` / `void`. La fila se crea **en el checkout** (ahí se capturan
  nombre y patente) y pasa a `valid` solo cuando se aprueba el pago. Una compra vencida la deja en `pending`, así un
  pago aprobado tarde la puede activar. `pending` nunca se muestra como comprobante ni se admite.
- `ParkingScan` es aparte de `Scan` para no mezclar las estadísticas de la puerta ni tocar su `ENUM`.
- `Purchase.quantity` sigue contando **solo entradas** (0 si la compra es solo estacionamiento; bajar la validación
  `min` del modelo a 0). Los estacionamientos se cuentan por sus líneas y pases.
- **Patente:** mayúsculas, sin espacios, guiones ni puntos; de 5 a 10 letras o números. Sin formato por país.
  Se permiten repetidas.
- **Nombre y apellido:** dos palabras como mínimo, hasta 100 caracteres.

## EC-3. Reglas

**Regla principal: un estacionamiento nunca genera un `Ticket`.** Si algo se olvida, el escáner de la puerta no lo
encuentra y lo rechaza.

- **Lotes:** `lockedLotIds` descarta los lotes `parking` antes de calcular: nunca quedan `locked` y no cortan ni
  encabezan las cadenas de entradas. `afterPrevious` se guarda siempre `false` en ellos.
- El evento conserva al menos un lote de entradas. `ticketsAvailable` del evento, «Agotado», «Desde $» y el lote
  elegido por defecto cuando hay uno solo ignoran el estacionamiento.
- Los packs no admiten lotes de estacionamiento.
- No se borra un lote de estacionamiento que figure en algún `PurchaseItem`. Para los lotes de entradas sigue igual
  (solo `Purchase.lotId`): ES.08 continúa pendiente de decisión.
- **Cupo y reserva:** igual que las entradas (`reserveStock`, vencimiento, agotar, tope de pendientes por lote y por
  email). Tope por compra: `MAX_PARKING_PER_PURCHASE`, 10 por defecto.
- **Anulación y devolución:** `voidPurchase` anula los pases `valid` y `pending`; los usados no se tocan.
- **Bloqueos:** `Purchase` → `Lot` → `Ticket` → `ParkingPass` → `SalesTotals`.
- **Totalizadores:** las líneas de estacionamiento usan las cubetas `line` y suman a la recaudación. El ingreso suma
  solo la cubeta `admit:<lotId>`, **no** `admittedTickets` de la cabecera. La reconstrucción, la detección de
  desactualizados y el rechequeo incluyen `ParkingPass`. `SalesTotals` no cambia de columnas.

## EC-4. API [SEGURIDAD]

- **Checkout:** campo nuevo `parking: [{ lotId, holderName, plate }]`, un elemento por vehículo. Un lote de
  estacionamiento en `items` o en `packs`, o uno de entradas en `parking`, responde 400.
- **Lotes y evento:** alta de lote con `kind`; evento con `parkingDoorPrice`. La API pública expone ambos.
- **Precio en puerta:** el admin lo carga al crear o editar el evento. El organizador no edita eventos, así que tiene
  ruta propia: `PUT /api/organizer/events/:eventId/parking-price` (`protect, eventManager`), body
  `{ parkingDoorPrice }` (número o `null`), auditada. Crear los lotes de estacionamiento sigue siendo del admin.
- **Mis entradas** (`/api/purchases/tickets/:accessToken`): suma `parking` con nombre, patente, estado y QR, solo si
  el pase no está `pending`.
- **Escáner**, rutas nuevas bajo `/api/checkin/events/:eventId/parking/`: `sync` (validar un código), `stats` y
  `search` (POST, por apellido o patente, mínimo 3 caracteres, hasta 20 resultados, sin email ni datos de la compra).
  La marca manual usa `sync` con el código del resultado. El dispositivo **no** descarga la lista completa.
- **Permisos:** `scanAccess` exige el acceso que corresponde (`door` o `parking`). Admin y organizador del evento
  tienen los dos. `my-events` devuelve el acceso de cada evento. El sync de la puerta no incluye estacionamientos.
- **Modo equivocado:** no consume nada. El resultado guardado es `invalid` y la respuesta agrega
  `reason: "parking_pass"` o `"ticket"`, calculada también en los reenvíos.
- **Panel:** la lista de compradores incluye los pases y busca por patente, nombre y código. El CSV suma columnas
  `Tipo`, `Titular` y `Patente`. `PUT /api/purchases/event/:eventId/parking/:passId` (`protect, eventManager`)
  corrige nombre y patente de un pase no usado ni anulado.
- Auditoría sin nombre ni patente. Logs sin datos personales. Respuestas con datos personales con `no-store`.

## EC-5. Interfaz

- **Compra:** bloque «Estacionamiento» separado, con el aviso. En el resumen, un par de campos (nombre y apellido,
  patente) por cada uno; el primero precargado con el comprador.
- **Leyenda**, en compra, resumen, mis entradas y email: «**No incluye la entrada al evento.**» y, si hay precio,
  «Sin reserva previa, el estacionamiento en puerta sale $20.000, sujeto a disponibilidad de lugar.» (el importe es el
  del evento).
- **Mis entradas y email:** tarjeta distinta de la de una entrada, con título «ESTACIONAMIENTO», QR, código, nombre y
  patente. Una compra solo de estacionamiento no puede quedar en «Estamos confirmando tu pago».
- **Admin:** tipo al crear un lote; sin selector de tandas en estacionamiento; precio en puerta del evento; permiso al
  asignar staff (admin y organizador).
- **Organizador:** campo «Precio del estacionamiento en puerta» en su evento.
- **Escáner:** modo Puerta o Estacionamiento según el permiso, con título y color propios. Con `both`, selector. En
  estacionamiento: resultado con nombre y patente, búsqueda y «Marcar ingreso» con confirmación.
- **Compradores:** sección aparte de estacionamiento (vendidos, disponibles, ingresaron, recaudado).

## EC-6. Archivos principales
`models/` (`Lot`, `PurchaseItem`, `Event`, `StaffEvent`, nuevos `ParkingPass` y `ParkingScan`) · `utils/` (`tiers`,
`lots`, `purchases`, `salesTotals`, `salesStats`, `staffEvents`, `mailer`, `buyersQuery`, `buyersCsv`, nuevo
`parking`) · `controllers/` (`purchase`, `checkin`, `lot`, `pack`, `event`, `user`, `organizer`) ·
`middleware/authMiddleware.js` · `routes/` · `server.js` · `frontend/` (`index.html`, `common.js`, estilos,
`adminGt`, `organizadorGt`, `staffGt`) · `scripts/seedDemo.js` · `docs/`.

## EC-7. Despliegue y riesgos

**Despliegue** (lo ordena el usuario): copia de la base, sin ventas ni puerta en curso, `DB_SYNC_ALTER=true` para ese
deploy (cuatro columnas en tablas existentes), verificar el arranque y volver a `false`. En local, `datos-local/` usa
`alter=false`: **hace falta una base nueva** (con `alter` sobre datos, SQLite borra compras).

| Riesgo | Mitigación |
|---|---|
| Un estacionamiento termina como `Ticket` y deja entrar a una persona | Emisión filtrada por `PurchaseItem.kind`; tests en webhook, pago tardío y escáner |
| **Volver a la versión anterior con lotes de estacionamiento creados:** el código viejo los vende como entradas | Antes de revertir, agotar esos lotes y resolver las compras pendientes que los incluyan |
| Staff existente cambia de permisos | `door` por defecto: conservan lo que hacían |
| Sin señal en el estacionamiento | Es solo en línea; CSV como respaldo. Probar la señal antes del evento |
| Códigos buscables por el staff de estacionamiento | Mínimo 3 caracteres, 20 resultados, permiso por evento, ingreso auditado |
| Nombre y patente de compras abandonadas quedan guardados | Retención a definir (D-3) |

## EC-8. Dudas abiertas
- **D-1 (resuelta, 2026-11-30):** los $20.000 son el estacionamiento en puerta sin reserva previa, si hay lugar; lo
  define el organizador.
- **D-2:** ¿un solo ingreso por QR está bien, o el auto puede salir y volver? (supuesto: uno)
- **D-3:** ¿cuánto tiempo se guardan nombres y patentes? (supuesto v1: igual que los datos de compradores)
