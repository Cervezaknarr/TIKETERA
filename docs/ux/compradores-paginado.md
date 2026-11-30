# Diseño PC.01: «Compradores» paginado, búsqueda en servidor y exportación CSV

Para `dev-frontend` y `tester`. Igual en `/adminGt` y `/organizadorGt`, salvo las cortesías (sección 2).
Las rutas y la forma de los pedidos las define `PLAN.md` (sección PC); la sección 10 dice qué necesita la interfaz.

## 1. Flujo y pedidos

| Acción | Lista | Estadísticas | Página que se pide |
|---|---|---|---|
| Abrir «Compradores» | sí | sí | 1, «Pagadas», sin búsqueda |
| «Anterior» / «Siguiente» | sí | **no** | la vecina, con el filtro y la búsqueda aplicados |
| Cambiar «Estado» | sí | **no** | 1 |
| Buscar o limpiar la búsqueda | sí | **no** | 1 |
| «Reintentar» (lista) | sí | **no** | la que falló |
| «Reintentar estadísticas» | no | sí | no cambia |
| «Actualizar» | sí | sí | la actual |
| Anular una compra (con éxito) | sí | sí | la actual (ver 6.4) |
| Reenviar mail, copiar link | no | **no** | no cambia |
| Exportar CSV | no | **no** | no cambia |

- «Búsqueda aplicada» es la del último pedido; puede diferir de lo que hay escrito en el campo.
- Página, filtro y búsqueda viven en memoria. Salir y volver a entrar arranca de cero.
- La lista y las estadísticas cargan y fallan por separado.

## 2. Estadísticas: mismo aspecto

- Se calculan en el navegador a partir de los totalizadores guardados y producen el mismo objeto `stats`
  (`PLAN.md` E-4). Se siguen dibujando con `renderSalesStats`, sin cambios de textos, clases ni orden.
- Nunca se calculan a partir de las compras de la página.
- `adminGt` llama con `{ showCourtesies: true }`. `organizadorGt` no pasa la opción: sin tarjeta ni nota de
  cortesías, y su HTML no contiene «Cortesías» ni `courtesies`. La etiqueta «Cortesía» en la fila sigue solo
  en el admin.
- Esto reemplaza dos puntos de `estadisticas-por-tanda.md`: «sin cálculos en el navegador» y el valor por
  defecto de `showCourtesies` (es `false`).

## 3. Wireframes

### 3.1 Escritorio

```
Fiesta de Primavera
📅 12/12/2026, 23:00 · 📍 Club Central
[Actualizar]  Actualizado a las 23:14

[ tarjetas de totales y «Ventas por tanda», como hoy ]

┌────────────────────────────────────────────────────────────────────────────┐
│ Compras                                                                    │
│ Buscar por nombre, email, lote o código           Estado                   │
│ [ana                              ] [Buscar]      [Pagadas ▾] [Exportar CSV]│
│ El CSV incluye todas las compras del evento, sin importar el filtro ni la  │
│ búsqueda.                                                                  │
│                                                                            │
│ 137 compras · mostrando 21–40 · resultados para «ana»                      │
│ Comprador      Entradas        Total     Estado    Fecha                   │
│ Ana Pérez      2 · General 1   $20.000   [Pagada]  25/11/26 21:03  Ver ... │
│ ana@mail.com   [AB12] [CD34 ✓]                                             │
│ ... (hasta 20 filas)                                                       │
│                                                                            │
│                [Anterior]     Página 2 de 7     [Siguiente]                │
└────────────────────────────────────────────────────────────────────────────┘
```

### 3.2 Celular (hasta 560 px)

```
┌─────────────────────────────┐
│ Compras                     │
│ Buscar por nombre, email,   │
│ lote o código               │
│ [ana              ][Buscar] │
│ Estado                      │
│ [Pagadas                 ▾] │
│ [      Exportar CSV       ] │
│ El CSV incluye todas las... │
│ 137 compras · mostrando     │
│ 21–40 · resultados para     │
│ «ana»                       │
│ ┌─────────────────────────┐ │
│ │ Ana Pérez               │ │
│ │ ana@mail.com            │ │
│ │ 2 · General 1           │ │
│ │ [AB12] [CD34 ✓]         │ │
│ │ Total: $20.000          │ │
│ │ [Pagada]                │ │
│ │ Fecha: 25/11/26 21:03   │ │
│ │ Ver entradas            │ │
│ │ [Copiar link]           │ │
│ │ [Enviar mail] [Anular]  │ │
│ └─────────────────────────┘ │
│ [Anterior]      [Siguiente] │
│        Página 2 de 7        │
└─────────────────────────────┘
```

### 3.3 Sin resultados y error

```
No hay compras que coincidan con «zzz» en «Pagadas».
[Buscar en todas]  [Limpiar búsqueda]

┌ error ──────────────────────────────────────────────┐
│ No se pudieron cargar las compras. {mensaje}        │
└─────────────────────────────────────────────────────┘
[Reintentar]
```

## 4. Estructura de referencia

```html
<p class="bl-update">
  <button type="button" class="ghost" id="bRefresh">Actualizar</button>
  <span class="muted" id="bUpdated">Actualizado a las 23:14</span>
</p>
<p class="msg err hidden" id="bStatsWarn" role="alert"></p>
<div id="bStats"><!-- renderSalesStats --></div>

<section class="card" aria-labelledby="bTitle">
  <h3 id="bTitle">Compras</h3>
  <div class="toolbar bl-toolbar">
    <form class="bl-search" id="bForm" role="search" method="post" novalidate>
      <div class="bl-field">
        <label for="bSearch">Buscar por nombre, email, lote o código</label>
        <input id="bSearch" type="search" maxlength="100" autocomplete="off" autocapitalize="none"
               spellcheck="false" enterkeyhint="search" aria-describedby="bHint">
      </div>
      <button type="submit">Buscar</button>
    </form>
    <div class="bl-filter">
      <label for="bFilter">Estado</label>
      <select id="bFilter"><!-- Pagadas, Todas, Pendientes, Rechazadas, Devueltas --></select>
    </div>
    <button type="button" class="ghost" id="bExport" aria-describedby="bExportHelp">Exportar CSV</button>
  </div>
  <p class="bl-hint" id="bHint"></p>
  <p class="bl-hint" id="bExportHelp">El CSV incluye todas las compras del evento, sin importar el filtro ni la búsqueda.</p>
  <p class="msg err hidden" id="bExportError" role="alert"></p>
  <p class="ss-sr" id="bExportStatus" role="status"></p>

  <p class="bl-status" id="bStatus" role="status" tabindex="-1"></p>
  <div class="bl-results" id="bList" aria-busy="false"><!-- tabla, botones de vacío o error --></div>
  <nav class="bl-pager" id="bPager" aria-label="Páginas de compras">
    <button type="button" class="ghost" id="bPrev">Anterior</button>
    <span class="bl-page">Página 2 de 7</span>
    <button type="button" class="ghost" id="bNext">Siguiente</button>
  </nav>
</section>
```

- `#bStatus`, `#bExportStatus` y `#bList` se crean una vez por apertura; solo cambia su contenido.
- El campo no lleva `name`, y el envío del formulario siempre se cancela (`preventDefault`).
- Los controles nuevos se enlazan con `addEventListener`, sin atributos `on*` (T2.01).
- Se conservan los ids `bSearch`, `bFilter` y `bList` y el enlace «Buscar comprador».
- Recomendación: la lógica común (estado, pedidos, paginador, estados) en `common.js`; cada panel aporta sus filas.

## 5. Búsqueda, filtro y paginador

### 5.1 Cuándo se busca

El texto se recorta (`trim`) antes de aplicar cualquier regla.

| Situación | Comportamiento |
|---|---|
| 3 o más caracteres | Busca 300 ms después de la última tecla |
| Campo vacío y había búsqueda aplicada | Busca sin texto, 300 ms después (incluye la cruz nativa del campo) |
| 1 o 2 caracteres | No busca solo. `#bHint`: «Seguí escribiendo o tocá «Buscar».» |
| Enter, tecla «Buscar» del teclado o botón «Buscar» | Busca ya, con cualquier largo; anula la espera |
| Mismo texto, filtro y página que el último pedido sin error | No repite el pedido |
| Cambio de «Estado» | Pide ya la página 1 con lo escrito en el campo; anula la espera |
| «Anterior» / «Siguiente» | Usa la búsqueda aplicada; anula la espera y deja el campo como está |

- `#bHint` queda vacío fuera del caso de 1 o 2 caracteres.
- El foco permanece en el campo mientras se busca; el campo nunca se deshabilita ni se vuelve a crear.
- El texto buscado va solo en el cuerpo de un POST. No se guarda en la URL, el hash, `localStorage` ni la consola.

### 5.2 Respuestas fuera de orden

Cada pedido lleva un número creciente. Solo se aplica la respuesta (o el error) del último, y solo si la pantalla
sigue siendo la de ese evento. Si el usuario salió o la sesión venció (401), no se toca el DOM. Las estadísticas
usan su propio contador.

### 5.3 Paginador

- Hasta 20 compras por página; sin selector de tamaño, primera/última ni números sueltos.
- `#bPager` se oculta (`.hidden`) si `totalPages <= 1`, sin resultados, con error o en la primera carga.
- «Anterior» deshabilitado en la página 1 y «Siguiente» en la última (`disabled`).
- Mientras carga, los dos botones llevan `aria-disabled="true"` e ignoran el clic (así no se pierde el foco).
- Al terminar un cambio de página: `#bStatus.focus({ preventScroll: true })` y `scrollIntoView` del título
  «Compras» (`scroll-margin-top:140px`). Al buscar o filtrar no se mueve el foco ni la pantalla.

## 6. Estados y textos

### 6.1 Texto de `#bStatus` con resultados

- Una sola página: «1 compra» o «N compras».
- Varias: «N compras · mostrando a–b», con `a = (page − 1) × pageSize + 1` y `b = a + filas − 1`.
- Con búsqueda aplicada se agrega « · resultados para «q»».

### 6.2 Cargando

| Momento | Texto | Además |
|---|---|---|
| Antes de tener el evento | «Cargando…» (como hoy) | |
| Estadísticas, primera vez | «Cargando estadísticas…» en `#bStats` | |
| Lista, primera vez | «Cargando compras…» en `#bStatus` | `#bList` vacío |
| Búsqueda o filtro | «Buscando…» | filas anteriores atenuadas |
| Cambio de página | «Cargando página N…» | filas anteriores atenuadas |
| Recarga (Actualizar o anular) | «Actualizando compras…» | filas anteriores atenuadas |

Con filas atenuadas, `#bList` lleva `aria-busy="true"` e `inert` (no se puede anular una fila vieja). Ambos se
quitan al terminar, con éxito o error.

### 6.3 Sin resultados (`total = 0`)

El mensaje va en `#bStatus`; los botones, en `#bList`.

| Caso | Mensaje | Botones |
|---|---|---|
| Sin búsqueda, «Todas» | «Todavía no hay compras en este evento.» | ninguno |
| Sin búsqueda, «Pagadas» | «Todavía no hay compras pagadas.» | ninguno |
| Sin búsqueda, «Pendientes» | «No hay compras pendientes.» | ninguno |
| Sin búsqueda, «Rechazadas» | «No hay compras rechazadas.» | ninguno |
| Sin búsqueda, «Devueltas» | «No hay compras devueltas.» | ninguno |
| Búsqueda, «Todas» | «No hay compras que coincidan con «q».» | «Limpiar búsqueda» |
| Búsqueda, otro filtro | «No hay compras que coincidan con «q» en «{filtro}».» | «Buscar en todas», «Limpiar búsqueda» |

«Buscar en todas» pone «Todas», conserva el texto y enfoca `#bFilter`. «Limpiar búsqueda» vacía el campo, pide
la página 1 y enfoca `#bSearch`.

### 6.4 Página vacía (tras anular o por cambios en los datos)

1. Si llegan 0 filas, `total > 0` y `page > 1`, se pide sola la página `min(page − 1, totalPages)`, sin mostrar
   el vacío. Un solo reintento; si vuelve vacía, se muestra «Esta página ya no tiene compras.» con el botón
   «Ir a la primera página».
2. Si `total = 0`, se muestra 6.3.
3. Anular: se muestra el mensaje del servidor con `flash` (como hoy) y se recargan lista y estadísticas, sin
   volver a llamar a `viewBuyers`. Filtro, búsqueda y página se conservan. Foco en `#bStatus`, sin desplazar
   (`preventScroll`).
4. Si la anulación salió bien y la recarga falla, no se informa como anulación fallida: queda el mensaje de
   éxito y cada parte muestra su propio error.
5. Si la anulación falla: como hoy (`flash` con error y botón habilitado); no se recarga nada.

### 6.5 Errores

| Qué falla | Qué se ve |
|---|---|
| Evento | Como hoy: vista vacía y `flash` |
| Lista | En `#bList`: `<p class="msg err" role="alert">No se pudieron cargar las compras. {mensaje}</p>` y «Reintentar». Se quitan las filas y el paginador; `#bStatus` vacío. Campo, filtro y estadísticas intactos. «Reintentar» enfoca `#bStatus` |
| Estadísticas, primera vez | Mensaje actual de `renderSalesStats(null)` y debajo el botón «Reintentar estadísticas» |
| Estadísticas, recarga | Se conservan las anteriores; `#bStatsWarn`: «No se pudieron actualizar las estadísticas. Se muestran las de las HH:MM.» Se oculta al cargar bien |

`{mensaje}` es `err.message` escapado (incluye «No se pudo conectar con el servidor»).

### 6.6 «Actualizar»

- Mientras carga: «Actualizando…», `aria-disabled="true"`, ignora clics.
- «Actualizado a las HH:MM» usa la hora del navegador de la última carga en que lista y estadísticas salieron
  bien. Antes de la primera queda vacío. No hay actualización automática.

## 7. Exportar CSV

| Estado | Botón | Mensajes |
|---|---|---|
| Normal | «Exportar CSV» | ninguno |
| Preparando | «Preparando CSV…», `aria-disabled="true"`, ignora clics | `#bExportStatus`: «Preparando CSV…»; se oculta el error anterior |
| Éxito | «Exportar CSV» | `#bExportStatus`: «CSV descargado.» |
| Error o descarga cortada | «Exportar CSV» | `#bExportError`: «No se pudo exportar el CSV. Probá de nuevo.» seguido de `err.message` si viene del servidor |

- Exporta todo el evento. No manda filtro, búsqueda ni página, y no usa las filas en pantalla.
- Se baja con `fetch` autenticado y `Blob` (nunca con el token en un enlace); ante 401 actúa como `api()`.
- Nombre: `compradores-<título saneado>.csv`, como hoy. La URL del `Blob` se libera después de iniciar la
  descarga (con una espera breve), por los navegadores de celular.
- El resto de la pantalla sigue usable. Si el usuario sale, la descarga puede terminar, sin tocar el DOM.

## 8. Estilos

Sin colores ni tipografías nuevos: variables de `body.panel`; texto chico de .8rem como mínimo.
Se reutilizan `.card`, `.toolbar`, `.ghost`, `.tag`, `.msg.err`, `.table-wrap`, `.muted`, `.hidden`, `.ss-sr`.

Clases nuevas: `.bl-update`, `.bl-toolbar`, `.bl-search`, `.bl-field`, `.bl-filter`, `.bl-hint`, `.bl-status`,
`.bl-results`, `.bl-table` (en la `<table>`), `.bl-pager`, `.bl-page`.

**Cambio del 2026-11-30:** el CSV de los paneles ahora respeta el estado, el tipo y la búsqueda aplicados (ver
`docs/api.md`), y con estacionamiento la lista tiene su propia columna y un filtro «Mostrar».

```css
/* Compradores: búsqueda, lista paginada y exportación */
body.panel .bl-update { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
body.panel .bl-toolbar { align-items:flex-end; margin-bottom:6px; }
body.panel .bl-toolbar label { margin-top:0; }
body.panel .bl-search { display:flex; flex:1 1 320px; align-items:flex-end; gap:8px; min-width:0; }
body.panel .bl-field { flex:1; min-width:0; }
body.panel .bl-toolbar .bl-field input { width:100%; }
body.panel .bl-hint { margin:4px 0; font-size:.8rem; color:var(--muted); }
body.panel .bl-hint:empty { display:none; }
body.panel .bl-status { margin:12px 0 8px; font-size:.9rem; overflow-wrap:anywhere; }
body.panel .bl-results[aria-busy="true"] { opacity:.55; }
/* Contiene los textos .ss-sr de la tabla: sin esto ensanchan la página cuando la tabla se desplaza */
body.panel .bl-results .table-wrap { position:relative; }
body.panel #bTitle { scroll-margin-top:140px; }
body.panel .bl-pager { display:flex; justify-content:center; align-items:center; gap:16px; margin-top:12px; }
body.panel .bl-pager button { min-height:44px; min-width:110px; }
body.panel .bl-page { font-size:.9rem; font-variant-numeric:tabular-nums; }
body.panel .bl-toolbar [aria-disabled="true"], body.panel .bl-pager [aria-disabled="true"],
body.panel .bl-update [aria-disabled="true"] { opacity:.5; cursor:default; }
body.panel .bl-table .tag.void { text-decoration:line-through; }
body.panel .bl-status:focus-visible, body.panel .bl-toolbar :focus-visible, body.panel .bl-results :focus-visible,
body.panel .bl-pager :focus-visible, body.panel .bl-update :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
@media (max-width:560px) {
  body.panel .bl-search, body.panel .bl-filter { flex:1 1 100%; }
  body.panel .bl-toolbar .bl-filter select, body.panel .bl-toolbar > button { width:100%; }
  body.panel .bl-toolbar button { min-height:44px; }
  body.panel .bl-pager { flex-wrap:wrap; justify-content:space-between; gap:8px; }
  body.panel .bl-page { order:3; flex:0 0 100%; text-align:center; }
  body.panel .bl-table thead { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
  body.panel .bl-table, body.panel .bl-table tbody, body.panel .bl-table tr, body.panel .bl-table td { display:block; }
  body.panel .bl-table tr { margin-bottom:10px; padding:12px; border:1px solid var(--border); border-radius:12px; }
  body.panel .bl-table td { padding:3px 0; border:0; overflow-wrap:anywhere; }
  body.panel .bl-table td:empty { display:none; }
  body.panel .bl-table td[data-label]::before { content:attr(data-label) ": "; color:var(--muted); }
  body.panel .bl-table .actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; white-space:normal; }
  body.panel .bl-table .actions br { display:none; }
  body.panel .bl-table .actions a, body.panel .bl-table .actions button { display:inline-flex; align-items:center; min-height:44px; margin:0; }
}
```

Las filas conservan columnas, textos y botones de hoy. Solo cambia: `data-label="Total"` y `data-label="Fecha"`
en esas celdas, y `role="table"`, `rowgroup`, `row`, `columnheader` y `cell` para no perder la semántica en
celular. La última columna lleva el encabezado oculto «Acciones».

## 9. Accesibilidad

- Etiquetas visibles en el buscador y el filtro (reemplazan al `placeholder` y al `aria-label` actuales).
- Orden de Tab: Actualizar, estadísticas, buscador, Buscar, Estado, Exportar, filas, paginador.
- El total, la carga y el vacío se anuncian por `#bStatus`; los errores, con `role="alert"`.
- Botones de fila con el mismo texto y `aria-label` que nombra al comprador: «Copiar link de Ana Pérez»,
  «Enviar mail a Ana Pérez», «Anular entradas de Ana Pérez», «Ver entradas de Ana Pérez».
- Códigos: texto `.ss-sr` « ingresó» o « anulada» dentro de la etiqueta; el anulado además va tachado.
- Si un botón enfocado desaparece, el foco va al destino indicado en cada sección, nunca al inicio del documento.
- `esc()` en todo dato, incluida la búsqueda mostrada y los `aria-label`.

## 10. Qué necesita la interfaz del servidor

- Lista: recibe `page`, `status` (`all`, `completed`, `pending`, `failed`, `refunded`; la interfaz siempre lo
  manda) y `q` (hasta 100 caracteres, por POST). Devuelve `purchases` (hasta 20, forma actual), `page`,
  `pageSize`, `total` (con filtro y búsqueda) y `totalPages`. Busca en nombre, email, lote y código.
- Estadísticas: totalizadores suficientes para armar `stats` de E-4 completo, pedibles sin pedir la lista.
- Exportación: CSV de todo el evento, con autenticación por cabecera.
- Las tres con los permisos de hoy (admin u organizador del evento).

## 11. Casos a comprobar

1. Páginas: primera, intermedia, última, única y ninguna; 20 y 21 compras.
2. Cambiar página, filtro o búsqueda no vuelve a pedir estadísticas; abrir, «Actualizar» y anular sí.
3. Búsqueda: 2 caracteres no dispara sola; Enter sí; 3 dispara una vez; una respuesta vieja no pisa la nueva.
4. Anular la única fila de la última página lleva a la anterior.
5. Error de lista con estadísticas visibles, y al revés.
6. El CSV no manda filtro ni búsqueda; doble clic genera un solo pedido.
7. El organizador no ve cortesías en las estadísticas.
8. A 320, 375 y 960 px, en claro y oscuro, y solo con teclado.
