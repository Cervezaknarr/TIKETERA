-- Planes de las consultas de «Compradores» en una base Postgres LOCAL DE PRUEBA, sobre el evento
-- «Prueba de volumen» (scripts/volumeData.js). Solo lee. Guía: docs/postgres-totalizadores.md
--   psql -h localhost -U postgres -d tiketera_prueba -f scripts/explainCompradores.sql
-- Las consultas reflejan utils/buyersQuery.js, utils/salesTotals.js y purchaseController.js
\encoding UTF8
\set ON_ERROR_STOP on
\pset pager off

\echo '=== Version, configuracion regional y minusculas con acentos'
SELECT version();
SELECT datname, pg_encoding_to_char(encoding) AS encoding, datcollate, datctype
  FROM pg_database WHERE datname = current_database();
-- Esperado: áéíóúñ. Si lower() no las cambia, la búsqueda igual convierte ÁÉÍÓÚÜÑÀÈÌÒÙÇ con replace()
SELECT lower('ÁÉÍÓÚÑ') AS minusculas, lower('JOSÉ MUÑOZ') LIKE '%josé muñoz%' AS coincide;

\echo '=== Indices'
SELECT tablename, indexname, indexdef FROM pg_indexes
 WHERE schemaname = current_schema()
   AND tablename IN ('Purchases', 'PurchaseItems', 'Tickets', 'SalesTotals')
 ORDER BY tablename, indexname;

-- Si corta acá con «no rows returned for \gset», falta correr antes scripts/volumeData.js
SELECT id AS evento FROM "Events" WHERE title = 'Prueba de volumen' ORDER BY "createdAt" DESC LIMIT 1 \gset

\echo '=== /stats: filas de totalizadores (esperado: indice sales_totals_event_bucket o seq scan si son pocas filas)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM "SalesTotals" WHERE "eventId" = :'evento' ORDER BY "bucket";

\echo '=== /list: total de pagas'
EXPLAIN (ANALYZE, BUFFERS)
SELECT COUNT(*) FROM "Purchases" AS "Purchase"
 WHERE "Purchase"."eventId" = :'evento' AND "Purchase"."status" = 'completed';

\echo '=== /list: pagina 1 (esperado: purchases_event_created_id recorrido hacia atras)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT "Purchase"."id" FROM "Purchases" AS "Purchase"
 WHERE "Purchase"."eventId" = :'evento' AND "Purchase"."status" = 'completed'
 ORDER BY "Purchase"."createdAt" DESC, "Purchase"."id" DESC LIMIT 20 OFFSET 0;

\echo '=== /list: pagina 500'
EXPLAIN (ANALYZE, BUFFERS)
SELECT "Purchase"."id" FROM "Purchases" AS "Purchase"
 WHERE "Purchase"."eventId" = :'evento' AND "Purchase"."status" = 'completed'
 ORDER BY "Purchase"."createdAt" DESC, "Purchase"."id" DESC LIMIT 20 OFFSET 9980;

\echo '=== /list: compras de la pagina con entradas y lineas (esperado: tickets_purchase_id y purchase_items_purchase_id)'
SELECT string_agg(quote_literal(id), ',') AS ids FROM (
  SELECT id FROM "Purchases" WHERE "eventId" = :'evento' ORDER BY "createdAt" DESC, id DESC LIMIT 20
) AS pagina \gset
EXPLAIN (ANALYZE, BUFFERS)
SELECT p.*, t."code", t."status", i."quantity"
  FROM "Purchases" p
  LEFT JOIN "Tickets" t ON t."purchaseId" = p.id
  LEFT JOIN "PurchaseItems" i ON i."purchaseId" = p.id
 WHERE p.id IN (:ids) AND p."eventId" = :'evento'
 ORDER BY p."createdAt" DESC, p.id DESC, t."code";

-- Misma condicion que genera buyersWhere: lower() mas replace() de las mayusculas acentuadas.
-- El texto buscado llega ya en minusculas y en NFC
\echo '=== Busqueda por nombre con acentos'
EXPLAIN (ANALYZE, BUFFERS)
SELECT "Purchase"."id" FROM "Purchases" AS "Purchase"
 WHERE "Purchase"."eventId" = :'evento' AND (
       replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("Purchase"."buyerName"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE '%josé muñoz%' ESCAPE '!'
    OR replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("Purchase"."buyerEmail"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE '%josé muñoz%' ESCAPE '!'
    OR replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("Purchase"."lotName"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE '%josé muñoz%' ESCAPE '!'
    OR EXISTS (SELECT 1 FROM "Tickets" AS "t"
                WHERE "t"."purchaseId" = "Purchase"."id"
                  AND replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("t"."code"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE '%josé muñoz%' ESCAPE '!'))
 ORDER BY "Purchase"."createdAt" DESC, "Purchase"."id" DESC LIMIT 20;

\echo '=== Busqueda por codigo de entrada (la mas pesada: recorre las compras del evento)'
SELECT '%' || lower(code) || '%' AS patron FROM "Tickets" WHERE "eventId" = :'evento' ORDER BY code LIMIT 1 \gset
EXPLAIN (ANALYZE, BUFFERS)
SELECT COUNT(*) FROM "Purchases" AS "Purchase"
 WHERE "Purchase"."eventId" = :'evento' AND (
       replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("Purchase"."buyerName"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE :'patron' ESCAPE '!'
    OR replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("Purchase"."buyerEmail"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE :'patron' ESCAPE '!'
    OR replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("Purchase"."lotName"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE :'patron' ESCAPE '!'
    OR EXISTS (SELECT 1 FROM "Tickets" AS "t"
                WHERE "t"."purchaseId" = "Purchase"."id"
                  AND replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower("t"."code"), 'Á', 'á'), 'É', 'é'), 'Í', 'í'), 'Ó', 'ó'), 'Ú', 'ú'), 'Ü', 'ü'), 'Ñ', 'ñ'), 'À', 'à'), 'È', 'è'), 'Ì', 'ì'), 'Ò', 'ò'), 'Ù', 'ù'), 'Ç', 'ç') LIKE :'patron' ESCAPE '!'));

\echo '=== Tanda de la exportacion CSV y de la reconstruccion (keyset)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, "createdAt" FROM "Purchases" WHERE "eventId" = :'evento'
 ORDER BY "createdAt" DESC, id DESC LIMIT 200;
