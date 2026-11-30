# Diseño ES.01: «Ventas por tanda» en la pantalla Compradores

Para `dev-frontend` (ES.04) y `tester` (ES.05). Métricas: `PLAN.md` E-3. Datos: `stats` de `PLAN.md` E-4.
Mismo diseño en `/adminGt` y `/organizadorGt`, salvo las cortesías (tarjeta y nota), que solo ve el admin.

## 1. Flujo y jerarquía

Eventos > Compradores. De arriba hacia abajo:

1. Título del evento, fecha y lugar (como hoy).
2. Tarjetas de totales.
3. Bloque «Ventas por tanda»: una tarjeta por tanda; arriba de cada una, nombre, estado, **vendidas** y **recaudado**.
4. Lista de compradores con buscador, filtro y CSV (sin cambios).
5. Botones de volver y demás (sin cambios).

Lo que se lee de un vistazo es vendidas y recaudado de cada tanda (letra grande, misma columna en todas).
Disponibles e ingresaron van en segundo nivel; en pago y devueltas en letra chica; sueltas y packs dentro de un
desplegable. Se usa una lista de tarjetas y no una tabla, para que en celular no haya desplazamiento lateral.

## 2. Wireframes

Los números son de ejemplo.

### 2.1 Escritorio (3 tandas o menos: detalle abierto)

Los wireframes muestran la vista del admin. El organizador ve lo mismo sin la tarjeta «Cortesías» ni su nota.

```
Fiesta de Primavera
📅 12/12/2026, 23:00 · 📍 Club Central

┌──────────────┐┌──────────────┐┌────────────┐┌────────────┐┌─────────────┐
│Entradas      ││Recaudado     ││Cortesías   ││Ingresaron  ││Disponibles  │
│vendidas      ││              ││            ││            ││             │
│75            ││$930.000      ││6           ││16 / 81     ││140          │
│En pago: 3    ││              ││            ││            ││             │
└──────────────┘└──────────────┘└────────────┘└────────────┘└─────────────┘

Ventas por tanda
┌────────────────────────────────────────────────────────────────────────┐
│ VIP  [Agotada]                           20                   $400.000 │
│                              de 20 vendidas                  recaudado │
│ ██████████████████████████████████████████████████████████████████████ │
│ Disponibles: 0    Ingresaron: 4 de 20                                  │
│ ▾ Sueltas y packs                                                      │
│    Entradas sueltas                            20 entradas    $400.000 │
└────────────────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────────────────┐
│ General 1  [En venta]                    55                   $530.000 │
│ Vendida como «General»       de 100 vendidas                 recaudado │
│ ██████████████████████████████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ Disponibles: 40    Ingresaron: 10 de 55                                │
│ En pago: 3    Devueltas: 2                                             │
│ ▾ Sueltas y packs                                                      │
│    Entradas sueltas                            35 entradas    $350.000 │
│    Pack ×4 (−10 %)                    4 packs · 16 entradas   $144.000 │
│    Pack ×2 (−10 %) [Ya no está a la venta]                             │
│                                         2 packs · 4 entradas   $36.000 │
└────────────────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────────────────┐
│ General 2  [Próximamente]                 0                         $0 │
│                              de 100 vendidas                 recaudado │
│ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ Disponibles: 100                                                       │
│ ▾ Sueltas y packs                                                      │
│    Entradas sueltas                             0 entradas          $0 │
│    Pack ×4 (−10 %)                      0 packs · 0 entradas        $0 │
└────────────────────────────────────────────────────────────────────────┘
Las entradas en pago y las devueltas no suman a lo vendido, pero siguen ocupando cupo.
Las cortesías no pertenecen a ninguna tanda: no aparecen en este detalle.

┌ Lista de compradores (sin cambios) ────────────────────────────────────┐
│ [Buscar por nombre, email o código      ] [Pagadas ▾] [Exportar CSV]   │
└────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Celular (más de 3 tandas: detalle cerrado y enlace al buscador)

```
┌─────────────────────────────┐
│ Fiesta de Primavera         │
│ 📅 12/12/2026 · 📍 Club     │
│ ┌───────────┐ ┌───────────┐ │
│ │Entradas   │ │Recaudado  │ │
│ │vendidas 89│ │$1.036.000 │ │
│ │En pago: 3 │ │           │ │
│ └───────────┘ └───────────┘ │
│ ┌───────────┐ ┌───────────┐ │
│ │Cortesías 6│ │Ingresaron │ │
│ │           │ │20 / 95    │ │
│ └───────────┘ └───────────┘ │
│ ┌───────────┐               │
│ │Disponibles│               │
│ │140        │               │
│ └───────────┘               │
│ Ventas por tanda            │
│              Buscar comprador
│ ┌─────────────────────────┐ │
│ │ General 1  [En venta]   │ │
│ │ 55              $530.000│ │
│ │ de 100 vendidas recaudado │
│ │ █████████████░░░░░░░░░░ │ │
│ │ Disponibles: 40         │ │
│ │ Ingresaron: 10 de 55    │ │
│ │ En pago: 3  Devueltas: 2│ │
│ │ ▸ Sueltas y packs       │ │
│ └─────────────────────────┘ │
│ ┌─────────────────────────┐ │
│ │ Preventa especial para  │ │
│ │ socios del club con     │ │
│ │ nombre muy largo (n.º 2)│ │
│ │ [Agotada]               │ │
│ │ ...                     │ │
│ │ ▾ Sueltas y packs       │ │
│ │  Pack ×2 (−5 %)         │ │
│ │  [Ya no está a la venta]│ │
│ │  1 pack · 2 entradas    │ │
│ │                 $19.000 │ │
│ └─────────────────────────┘ │
└─────────────────────────────┘
```

### 2.3 Grupos extra (al final de la lista)

```
┌ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -┐
  Lote borrado: «Preventa»                 12                    $96.000
                                     vendidas                  recaudado
  Ingresaron: 3 de 12
  ▸ Sueltas y packs
└ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -┘
┌ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -┐
  Sin lote                                  2                    $10.000
  Compras muy antiguas que no        vendidas                  recaudado
  guardaron a qué tanda pertenecían.
└ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -┘
  Ajuste de redondeo: +$0,01 (diferencia entre el total cobrado y la suma del detalle).
```

## 3. Estructura HTML de referencia

Define etiquetas, clases y orden. Los textos entre llaves vienen de `stats`.

```html
<div class="stats ss-stats">
  <div class="card stat">
    <div class="muted">Entradas vendidas</div>
    <div class="statv">{totals.sold}</div>
    <div class="ss-stat-note">En pago: {totals.pending}</div>   <!-- solo si > 0 -->
  </div>
  <!-- Recaudado · Cortesías (solo admin, si > 0) · Ingresaron · Disponibles -->
</div>

<section class="ss" aria-labelledby="ssTitle">
  <div class="ss-head">
    <h3 id="ssTitle">Ventas por tanda</h3>
    <a class="ghost-link ss-jump" href="#bSearch">Buscar comprador</a>   <!-- solo con más de 3 -->
  </div>
  <p class="muted">Todavía no hay entradas vendidas.</p>                 <!-- solo si totals.sold = 0 -->

  <ul class="ss-list">
    <li class="card ss-lot">
      <div class="ss-top">
        <div class="ss-id">
          <h4 class="ss-name">{name}</h4>
          <span class="tag onsale">En venta</span>
          <p class="ss-alias">Vendida como «{soldAs}»</p>
        </div>
        <p class="ss-fig ss-sold"><b>{sold}</b> <span>de {quantity} vendidas</span></p>
        <p class="ss-fig ss-money"><b>{revenue}</b> <span>recaudado</span></p>
      </div>
      <progress class="ss-bar" max="{quantity}" value="{sold}" aria-hidden="true"></progress>
      <p class="ss-meta"><span>Disponibles: <b>{available}</b></span> <span>Ingresaron: <b>{admitted} de {sold}</b></span></p>
      <p class="ss-fine"><span>En pago: {pending}</span> <span>Devueltas: {refunded}</span></p>
      <details class="ss-detail" open>
        <summary>Sueltas y packs<span class="ss-sr"> de {name}</span></summary>
        <ul class="ss-break">
          <li class="ss-row">
            <span class="ss-row-name">Entradas sueltas</span>
            <span class="ss-row-qty">35 entradas</span>
            <b class="ss-row-money">$350.000</b>
          </li>
          <li class="ss-row">
            <span class="ss-row-name">Pack ×2 (−10 %) <span class="tag ss-off">Ya no está a la venta</span></span>
            <span class="ss-row-qty">2 packs · 4 entradas</span>
            <b class="ss-row-money">$36.000</b>
          </li>
        </ul>
      </details>
    </li>
  </ul>

  <p class="ss-rounding">Ajuste de redondeo: <b>+$0,01</b> (diferencia entre el total cobrado y la suma del detalle).</p>
  <p class="ss-note">Las entradas en pago y las devueltas no suman a lo vendido, pero siguen ocupando cupo.</p>
  <p class="ss-note">Las cortesías no pertenecen a ninguna tanda: no aparecen en este detalle.</p>  <!-- solo admin -->
</section>
```

«Sin lote» es un `<li class="card ss-lot ss-extra">` al final de la misma `ul`, con `.ss-top` solamente:
`h4` «Sin lote», `<p class="ss-alias">Compras muy antiguas que no guardaron a qué tanda pertenecían.</p>` y las
dos cifras. Un lote borrado usa `<li class="card ss-lot ss-extra">`.

## 4. Reglas de render

### 4.1 Función y ubicación

- `renderSalesStats(stats, { showCourtesies = false } = {})` en `common.js`; devuelve el HTML de tarjetas y bloque.
  La opción vale `false` por defecto y **solo `adminGt` pasa `{ showCourtesies: true }`**. Con `false` no sale
  ningún texto sobre cortesías. El organizador no las ve hasta que el usuario decida (`PLAN.md` EQ-1).
- `organizadorGt/index.html` no puede contener las palabras `courtesies` ni «Cortesías», tampoco en comentarios
  o en el nombre de la opción: `ui.test.js` lo verifica. Su llamada es `renderSalesStats(stats)`.
- En ambos paneles el resultado reemplaza al `<div class="stats">` actual, antes de la tarjeta de la lista.
  `stats` sale de la respuesta de `GET /api/purchases/event/:eventId` de esa misma carga.
- Sin cálculos de métricas en el navegador. Solo se permite presentación: formato, plurales, orden de las filas
  del desglose, detectar nombres repetidos y limitar la barra.
- `esc()` en todo texto que venga de los datos (`name`, `soldAs`, también dentro de `.ss-sr`). Cifras con
  `Number()`. Importes con `money()`.
- Sin `style="..."` ni manejadores `on*` nuevos (ver T2.01 y T2.02).

### 4.2 Tarjetas de totales

| Orden | Título | Valor | Condición |
|---|---|---|---|
| 1 | Entradas vendidas | `totals.sold`; debajo «En pago: N» si `totals.pending > 0` | siempre |
| 2 | Recaudado | `money(totals.revenue)` | siempre |
| 3 | Cortesías | `totals.courtesies` | `> 0` y `showCourtesies` |
| 4 | Ingresaron | `admitted / admittable` | siempre |
| 5 | Disponibles | `totals.available` | siempre |

«En pago» no es una tarjeta aparte: es la línea chica de la primera.

### 4.3 Cada grupo de `stats.lots`

Se dibujan en el orden recibido, sin reordenar ni ocultar ninguno (tampoco los de 0 ventas).

| Elemento | Lote actual (`deleted: false`) | Lote borrado (`deleted: true`) |
|---|---|---|
| Título | `name` | `Lote borrado: «name»` |
| Estado | `on_sale`: `.tag.onsale` «En venta»; `locked`: `.tag.soon` «Próximamente»; `sold_out`: `.tag.soldout` «Agotada»; otro valor: sin etiqueta | sin etiqueta |
| «Vendida como» | si `soldAs` no está vacío: «Vendida como «A»» o «Vendida como «A», «B»» | igual |
| Cifra vendidas | «{sold}» + «de {quantity} vendidas» (con `quantity` 1: «de 1 vendida») | «{sold}» + «vendidas» (con 1: «vendida») |
| Cifra recaudado | `money(revenue)` + «recaudado» | igual |
| Barra | si `quantity > 0`; `value = min(sold, quantity)` | no |
| Disponibles | siempre, aunque sea 0 | no |
| Ingresaron | «{admitted} de {sold}»; se omite si ambos son 0 | igual |
| En pago / Devueltas | cada uno solo si `> 0`; si los dos son 0, no hay `.ss-fine` | igual |
| Desglose | `details.ss-detail` | igual |

- **Nombre repetido:** si dos grupos con el mismo valor de `deleted` tienen el mismo `name` (sin distinguir
  mayúsculas ni espacios de los extremos), todos ellos agregan « (n.º K)», con K = posición en `stats.lots`
  contando desde 1 (no usar `position`). En los borrados va después de la comilla de cierre. El `.ss-sr` del
  desplegable lleva el mismo texto que el título.
- **Muchos lotes:** `muchos = stats.lots.length > 3`. Con `muchos`, los `details` arrancan cerrados y aparece
  «Buscar comprador». Si no, arrancan abiertos (`open`) y no hay enlace.

### 4.4 Desglose

- Orden: «Entradas sueltas» primero; después los packs por `packSize` ascendente y, a igual tamaño, por
  `discountPercent` ascendente.
- Se muestran todas las filas recibidas, también las de 0.
- Etiqueta: `Pack ×{packSize} (−{discountPercent} %)`, con `×` (U+00D7), `−` (U+2212) y el porcentaje con
  `toLocaleString('es-AR')` (7.5 se ve «7,5»).
- Cantidad sueltas: «1 entrada» / «N entradas». Pack: «1 pack» / «N packs», « · », «1 entrada» / «N entradas».
- «Ya no está a la venta» solo si `kind = "pack"`, `offered === false` y el grupo no está borrado (en un lote
  borrado ya lo dice el título).
- Un pack con el porcentaje editado aparece en dos filas: la vieja con la etiqueta, la actual sin ella.

### 4.5 Sin lote, redondeo y notas

- «Sin lote»: solo si `noLot` no es nulo y `sold` o `revenue` es mayor que 0.
- Redondeo: solo si `roundingAdjustment !== 0`; signo delante del peso: «+$0,01» o «−$0,01»
  (`money(Math.abs(n))` con el signo antepuesto).
- Nota de cupo: solo si algún grupo tiene `pending > 0` o `refunded > 0`.
- Nota de cortesías: solo si `totals.courtesies > 0` y `showCourtesies`.

## 5. Estados

| Estado | Qué se ve |
|---|---|
| Cargando | «Cargando…» como hoy, para toda la pantalla. |
| Error del pedido | Como hoy: vista vacía y mensaje del servidor con `flash`. |
| Respuesta sin `stats` (o `renderSalesStats(undefined)`) | En lugar de tarjetas y bloque: `<p class="msg err" role="alert">No se pudieron mostrar las estadísticas. Recargá la página.</p>`. No lanza excepción; la lista de compradores se muestra igual. |
| Sin tandas ni ventas (`lots` vacío y sin «Sin lote») | Tarjetas y, bajo el título, solo «Este evento todavía no tiene tandas ni ventas.» (`p.muted`), sin la frase de abajo. |
| Tandas sin ventas | «Todavía no hay entradas vendidas.» y todas las tandas en 0, con su estado y la barra vacía. |
| Con datos | Wireframes de la sección 2. |
| Después de anular una compra | `viewBuyers` vuelve a cargar y los números se actualizan; los desplegables vuelven a su estado inicial. |

## 6. Guía de estilos

### Colores, tipografía y espaciado

- Solo las variables de `body.panel` (`--card`, `--text`, `--muted`, `--accent`, `--border`, `--ok`, `--err`);
  sirven para claro y oscuro. Sin colores nuevos.
- Tipografía heredada del panel; números con `font-variant-numeric:tabular-nums`.
- Tamaños: título del bloque 1.15rem; nombre de tanda 1.05rem; cifras 1.5rem (1.25rem en celular); texto .9rem;
  letra chica .8rem (no bajar de ese tamaño).
- Espaciado: 12px entre tarjetas, 8px entre partes de una tarjeta, 16px de relleno (12px en celular).
- Componentes reutilizados: `.card`, `.stats`, `.stat`, `.statv`, `.tag` (`.onsale`, `.soon`, `.soldout`),
  `.muted`, `.msg.err`, `.ghost-link`.

### Clases nuevas

| Clase | Uso |
|---|---|
| `.ss-stats` | Ajuste de la grilla de totales |
| `.ss-stat-note` | «En pago: N» en la primera tarjeta |
| `.ss`, `.ss-head`, `.ss-jump` | Bloque, cabecera y enlace al buscador |
| `.ss-list`, `.ss-lot`, `.ss-extra` | Lista, tarjeta de tanda; borde discontinuo para borrado y «Sin lote» |
| `.ss-top`, `.ss-id`, `.ss-name`, `.ss-alias` | Cabecera de la tanda |
| `.ss-fig`, `.ss-sold`, `.ss-money` | Cifras grandes |
| `.ss-bar` | Barra de avance (`progress`) |
| `.ss-meta`, `.ss-fine` | Disponibles e ingresaron; letra chica |
| `.ss-detail`, `.ss-break`, `.ss-row`, `.ss-row-name`, `.ss-row-qty`, `.ss-row-money` | Desglose |
| `.ss-off` | Etiqueta «Ya no está a la venta» |
| `.ss-rounding`, `.ss-note` | Ajuste y notas |
| `.ss-sr` | Texto solo para lectores de pantalla |

### CSS para agregar al final de `panel.css`

```css
/* Compradores: totales y ventas por tanda */
body.panel .ss-stats { display:flex; flex-wrap:wrap; }
body.panel .ss-stats .stat { flex:1 1 140px; }
body.panel .ss-stats .statv { font-variant-numeric:tabular-nums; white-space:nowrap; }
body.panel .ss-stat-note { margin-top:2px; font-size:.8rem; color:var(--muted); }
body.panel .ss { margin-bottom:14px; }
body.panel .ss-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px; }
body.panel .ss-head h3 { margin:0; font-size:1.15rem; }
body.panel .ss-jump { display:inline-flex; align-items:center; min-height:44px; font-size:.9rem; }
body.panel #bSearch { scroll-margin-top:140px; }
body.panel .ss-list, body.panel .ss-break { list-style:none; margin:0; padding:0; }
body.panel .ss-list { display:flex; flex-direction:column; gap:12px; }
body.panel .ss-extra { border-style:dashed; border-color:var(--muted); }
body.panel .ss-top { display:grid; grid-template-columns:minmax(0,1fr) 10rem minmax(12rem,max-content); gap:8px 16px; align-items:start; }
body.panel .ss-id { display:flex; flex-wrap:wrap; align-items:center; gap:6px 8px; min-width:0; }
body.panel .ss-name { margin:0; min-width:0; font-size:1.05rem; overflow-wrap:anywhere; }
body.panel .ss-alias { flex:0 0 100%; margin:0; font-size:.8rem; color:var(--muted); overflow-wrap:anywhere; }
body.panel .ss-fig { margin:0; min-width:0; text-align:right; font-variant-numeric:tabular-nums; }
body.panel .ss-fig b { display:block; font-size:1.5rem; line-height:1.2; overflow-wrap:anywhere; }
body.panel .ss-fig span { font-size:.8rem; color:var(--muted); }
body.panel .ss-money b { white-space:nowrap; }
body.panel .ss-bar { display:block; width:100%; height:8px; margin-top:8px; border:0; border-radius:980px; overflow:hidden;
  -webkit-appearance:none; appearance:none; background:var(--border); }
body.panel .ss-bar::-webkit-progress-bar { background:var(--border); }
body.panel .ss-bar::-webkit-progress-value { background:var(--accent); }
body.panel .ss-bar::-moz-progress-bar { background:var(--accent); }
body.panel .ss-meta, body.panel .ss-fine { display:flex; flex-wrap:wrap; gap:4px 18px; margin:8px 0 0; font-size:.9rem; }
body.panel .ss-fine { margin-top:4px; font-size:.8rem; color:var(--muted); }
body.panel .ss-detail { margin-top:8px; border-top:1px solid var(--border); }
body.panel .ss-detail summary { padding:12px 0; font-size:.9rem; font-weight:600; color:var(--accent); cursor:pointer; }
body.panel .ss-detail summary:focus-visible, body.panel .ss-jump:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
body.panel .ss-row { display:grid; grid-template-columns:minmax(0,1fr) auto 8rem; gap:4px 16px; align-items:baseline;
  padding:8px 0; border-top:1px dashed var(--border); font-size:.9rem; font-variant-numeric:tabular-nums; }
body.panel .ss-row-name { min-width:0; }
body.panel .ss-row-qty { text-align:right; color:var(--muted); }
body.panel .ss-row-money { text-align:right; overflow-wrap:anywhere; }
body.panel .ss .tag { margin:0; font-family:inherit; }
body.panel .ss .tag.onsale { color:var(--text); }
body.panel .ss .tag.ss-off { color:var(--muted); border-style:dashed; white-space:normal; }
body.panel .ss-rounding { margin:10px 0 0; font-size:.85rem; }
body.panel .ss-note { margin:8px 0 0; font-size:.8rem; color:var(--muted); }
body.panel .ss-sr { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
@media (max-width:560px) {
  body.panel .ss-stats .statv { font-size:1.25rem; }
  body.panel .ss-lot { padding:12px; }
  body.panel .ss-top { grid-template-columns:minmax(0,1fr) auto; }
  body.panel .ss-id { grid-column:1 / -1; }
  body.panel .ss-sold { text-align:left; }
  body.panel .ss-fig b { font-size:1.25rem; }
  body.panel .ss-row { grid-template-columns:minmax(0,1fr) auto; }
  body.panel .ss-row-name { grid-column:1 / -1; }
  body.panel .ss-row-qty { text-align:left; }
}
```

## 7. Accesibilidad

- Estado, lote borrado y pack retirado se leen en texto; el color y el borde discontinuo solo refuerzan.
- La barra es decorativa (`aria-hidden="true"`): las mismas cifras están escritas.
- Títulos en orden: `h2` evento, `h3` «Ventas por tanda», `h4` cada tanda.
- Desplegable nativo `details`/`summary` (Tab, Enter y Espacio sin JavaScript); el texto oculto distingue uno de
  otro. «Buscar comprador» es un enlace a `#bSearch`.
- Conservar los espacios entre `<b>` y `<span>` del HTML de referencia para que no se lean pegados.
- «En venta» usa `--text` en este bloque porque el verde claro sobre blanco queda apenas por debajo de 4,5:1.
- El buscador actual no tiene etiqueta (solo `placeholder`): agregarle
  `aria-label="Buscar por nombre, email o código"` y al filtro `aria-label="Filtrar por estado"`.

## 8. Validación contra el contrato E-4

Usa `totals.*`; de cada lote `name`, `soldAs`, `deleted`, `status`, `quantity`, `available`, `sold`, `revenue`,
`pending`, `refunded`, `admitted` y `breakdown[]` (`kind`, `tickets`, `revenue`, `packSize`, `discountPercent`,
`packs`, `offered`); `noLot` y `roundingAdjustment`. No pide ningún dato que no esté. `lotId` y `position` no se
muestran.

## 9. Comprobaciones visuales (ES.04 y ES.05)

Probar a 320, 375 y 960 px, en claro y oscuro: sin desplazamiento horizontal en el bloque; nombre de 60
caracteres sin espacios; importe de 8 cifras; evento con 10 tandas; recorrido solo con teclado.
