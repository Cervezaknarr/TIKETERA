/**
 * Lista paginada de compradores (PLAN.md > P-5): validación del pedido y condición SQL de la
 * búsqueda. Los valores van siempre por `bind`; al SQL solo entran textos fijos.
 */
const STATUSES = ["all", "completed", "pending", "failed", "refunded"];
const MAX_PAGE_SIZE = 20;
const MAX_PAGE = 10000;
const MAX_QUERY_LENGTH = 100;

/**
 * @param {*} body cuerpo JSON: { page?, pageSize?, status?, q? }, con tipos estrictos
 * @returns {{ error: string } | { page: number, pageSize: number, status: string, q: string }}
 */
const parseListBody = (body = {}) => {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { error: "El pedido tiene que ser un objeto JSON" };
  }
  const { page = 1, pageSize = MAX_PAGE_SIZE, status = "all", q = "" } = body;
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    return { error: `La página tiene que ser un número entero entre 1 y ${MAX_PAGE}` };
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    return { error: "La cantidad por página tiene que ser un número entero mayor a 0" };
  }
  if (!STATUSES.includes(status)) {
    return { error: "El estado no es válido" };
  }
  // El carácter nulo no es texto válido para la base
  if (typeof q !== "string" || q.length > MAX_QUERY_LENGTH || q.includes("\0")) {
    return { error: `La búsqueda tiene que ser un texto de hasta ${MAX_QUERY_LENGTH} caracteres` };
  }
  return { page, pageSize: Math.min(pageSize, MAX_PAGE_SIZE), status, q: q.trim() };
};

// Para buscar literal con LIKE ... ESCAPE '!'
const escapeLike = (text) => text.replace(/[!%_]/g, "!$&");

// lower() de SQLite solo convierte ASCII (y el de Postgres depende de lc_ctype): estas
// mayúsculas se pasan a minúscula a mano, sin quitarles el acento
const UPPERCASE_ACCENTED = [..."ÁÉÍÓÚÜÑÀÈÌÒÙÇ"];

// Expresión SQL de una columna en minúsculas. Solo entran textos fijos del código
const lowered = (column) =>
  UPPERCASE_ACCENTED.reduce(
    (sql, letter) => `replace(${sql}, '${letter}', '${letter.toLowerCase()}')`,
    `lower(${column})`
  );

/**
 * Condición sobre "Purchases" AS "Purchase". Busca en nombre, email, lote y códigos de las
 * entradas, sin distinguir mayúsculas (fuera de ASCII, en SQLite solo las de
 * UPPERCASE_ACCENTED) y sí acentos
 * @returns {{ where: string, bind: Array }}
 */
const buyersWhere = ({ eventId, status, q }) => {
  const bind = [eventId];
  const conditions = ['"Purchase"."eventId" = $1'];
  if (status !== "all") {
    bind.push(status);
    conditions.push(`"Purchase"."status" = $${bind.length}`);
  }
  if (q) {
    // NFC: un acento tipeado como letra + marca combinada vale igual que la letra acentuada
    bind.push(`%${escapeLike(q.normalize("NFC").toLowerCase())}%`);
    const like = (column) => `${lowered(column)} LIKE $${bind.length} ESCAPE '!'`;
    conditions.push(
      `(${like('"Purchase"."buyerName"')} OR ${like('"Purchase"."buyerEmail"')} ` +
        `OR ${like('"Purchase"."lotName"')} OR EXISTS (SELECT 1 FROM "Tickets" AS "t" ` +
        `WHERE "t"."purchaseId" = "Purchase"."id" AND ${like('"t"."code"')}))`
    );
  }
  return { where: conditions.join(" AND "), bind };
};

module.exports = { parseListBody, buyersWhere, escapeLike, MAX_PAGE_SIZE };
