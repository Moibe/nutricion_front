<script lang="ts">
  // "Estas comidas eran de otro día": pasa comidas completas, o solo algunos de
  // sus platillos, de un día a otro. Pensado para resolverse en dos clics: al
  // abrir ya viene TODO marcado y el día ANTERIOR elegido, que es el caso
  // típico (capturar hoy lo que se comió ayer). Lo usan Registro Diario y
  // Alimentación.
  //
  // Cada platillo llega a su misma comida (Desayuno a Desayuno) y, si el otro
  // día ya la tiene, se junta con lo que haya -- eso lo resuelve la API
  // (POST /consumos/mover), que además mueve todo o nada.
  //
  // Se usa con bind:this y abrir(fecha). Trae sus propios datos en vez de pedir
  // que se los pasen: el día destino puede ser de otro mes, que quien lo usa no
  // tiene cargado.
  import { env } from '$env/dynamic/public';
  import { portal } from '$lib/portal';

  let {
    onCambio
  }: {
    // Algo se movió (o se deshizo): quien lo usa vuelve a cargar sus datos.
    onCambio: () => void | Promise<void>;
  } = $props();

  const API_URL = env.PUBLIC_API_URL ?? '/api';

  type Consumo = { id: number; platillo: string | null; kilocalorias: number | null };
  type Comida = { id: number; tipo: string; fecha: string; orden: number; consumos: Consumo[] };

  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString('es-MX');

  // Listas fijas en vez de Intl: la abreviatura cambia con la versión de ICU.
  const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

  function nombreDia(fecha: string, corto = false): string {
    const [y, m, d] = fecha.split('-').map(Number);
    const dia = DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${corto ? dia.slice(0, 3) : dia} ${d} ${MESES[m - 1]}`;
  }

  function sumarDias(fechaISO: string, delta: number): string {
    const [y, m, d] = fechaISO.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
  }

  // Mismas etiquetas que las tarjetas de Alimentación (las dos colaciones
  // comparten tipo y se distinguen por su orden en el día).
  const TIPO_LABEL: Record<string, string> = { desayuno: 'Desayuno', comida: 'Comida', cena: 'Cena' };
  function etiqueta(c: Comida): string {
    if (c.tipo === 'colacion') return c.orden <= 1 ? 'Colación 1' : 'Colación 2';
    return TIPO_LABEL[c.tipo] ?? c.tipo;
  }

  const kcalDe = (xs: Consumo[]) => xs.reduce((acc, x) => acc + (x.kilocalorias ?? 0), 0);

  let dialogEl = $state<HTMLDialogElement | null>(null);
  let hoyISO = $state('');
  let origen = $state<string | null>(null);
  let destino = $state('');
  // Comidas por día, conforme se van pidiendo ('error' = no se pudo cargar).
  let dias = $state<Record<string, Comida[] | 'error'>>({});
  let elegidos = $state<Set<number>>(new Set());
  let moviendo = $state(false);
  let error = $state<string | null>(null);
  // Cada apertura invalida las respuestas que sigan en camino de la anterior.
  let apertura = 0;

  function mensaje(e: unknown): string {
    if (e instanceof TypeError) return `No se pudo conectar con la API en ${API_URL}.`;
    return e instanceof Error ? e.message : String(e);
  }

  export async function abrir(fecha: string) {
    const yo = ++apertura;
    hoyISO = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    origen = fecha;
    destino = sumarDias(fecha, -1);
    dias = {};
    elegidos = new Set();
    error = null;
    aviso = null;
    if (!dialogEl?.open) dialogEl?.showModal();
    // Sin esto el foco cae en la X.
    dialogEl?.focus();
    void cargarDia(destino);
    await cargarDia(fecha);
    const propias = dias[fecha];
    if (yo === apertura && Array.isArray(propias)) {
      elegidos = new Set(propias.flatMap((c) => c.consumos.map((x) => x.id)));
    }
  }

  async function cargarDia(fecha: string) {
    if (Array.isArray(dias[fecha])) return;
    const yo = apertura;
    let resultado: Comida[] | 'error';
    try {
      const res = await fetch(`${API_URL}/comidas?desde=${fecha}&hasta=${fecha}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      resultado = (await res.json()) as Comida[];
    } catch {
      resultado = 'error';
    }
    if (yo === apertura) dias[fecha] = resultado;
  }

  function elegirDestino(fecha: string) {
    destino = fecha;
    error = null;
    if (fecha) void cargarDia(fecha);
  }

  const atajos = $derived(
    origen ? [-2, -1, 1].map((n) => sumarDias(origen!, n)).filter((f) => f <= hoyISO) : []
  );

  const delOrigen = $derived(origen ? dias[origen] : undefined);
  const comidas = $derived(Array.isArray(delOrigen) ? delOrigen : []);
  const consumos = $derived(comidas.flatMap((c) => c.consumos));
  const seleccion = $derived(consumos.filter((x) => elegidos.has(x.id)));
  const todoElegido = $derived(consumos.length > 0 && seleccion.length === consumos.length);

  const kcalOrigen = $derived(kcalDe(consumos));
  const kcalSeleccion = $derived(kcalDe(seleccion));

  const delDestino = $derived(destino ? dias[destino] : undefined);
  const kcalDestino = $derived(Array.isArray(delDestino) ? kcalDe(delDestino.flatMap((c) => c.consumos)) : null);
  // Comidas que el destino ya tiene y que van a recibir algo.
  const seJuntan = $derived.by(() => {
    if (!Array.isArray(delDestino)) return [];
    const alla = new Set(delDestino.map(etiqueta));
    const llegan = comidas.filter((c) => c.consumos.some((x) => elegidos.has(x.id))).map(etiqueta);
    return [...new Set(llegan)].filter((e) => alla.has(e));
  });

  const destinoValido = $derived(destino !== '' && destino !== origen && destino <= hoyISO);
  const puedeMover = $derived(destinoValido && seleccion.length > 0 && !moviendo);

  function marcar(ids: number[], valor: boolean) {
    const nuevo = new Set(elegidos);
    for (const id of ids) {
      if (valor) nuevo.add(id);
      else nuevo.delete(id);
    }
    elegidos = nuevo;
  }

  // --- Mover y deshacer -----------------------------------------------------
  async function pedirMovimiento(ids: number[], fecha: string) {
    const res = await fetch(`${API_URL}/consumos/mover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ consumo_ids: ids, fecha })
    });
    if (res.ok) return;
    const detalle = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
    if (typeof detalle === 'string') throw new Error(detalle);
    const primero = Array.isArray(detalle) ? (detalle[0] as { msg?: unknown } | undefined)?.msg : undefined;
    throw new Error(typeof primero === 'string' ? primero : `HTTP ${res.status}`);
  }

  // Aviso al pie de la pantalla. Con Deshacer se queda hasta cerrarlo (uno que
  // se esconde solo obliga a ser rápido para arrepentirse); sin él ya no hay
  // nada que hacer ahí y solo taparía el último renglón: se va solo.
  type Aviso = { texto: string; deshacer: { ids: number[]; a: string } | null; error?: boolean };
  let aviso = $state<Aviso | null>(null);
  let deshaciendo = $state(false);

  $effect(() => {
    if (!aviso || aviso.deshacer) return;
    const t = setTimeout(() => (aviso = null), 5000);
    return () => clearTimeout(t);
  });

  async function mover() {
    if (!puedeMover || !origen) return;
    const ids = seleccion.map((x) => x.id);
    const desde = origen;
    const hacia = destino;
    const kcal = kcalSeleccion;
    const yo = apertura;
    moviendo = true;
    error = null;
    try {
      await pedirMovimiento(ids, hacia);
    } catch (e) {
      if (yo === apertura) error = `No se movió nada. ${mensaje(e)}`;
      return;
    } finally {
      moviendo = false;
    }
    if (yo === apertura) dialogEl?.close();
    aviso = {
      texto: `${fmt(kcal)} kcal pasaron del ${nombreDia(desde)} al ${nombreDia(hacia)}.`,
      deshacer: { ids, a: desde }
    };
    await onCambio();
  }

  async function deshacer() {
    const accion = aviso?.deshacer;
    if (!accion || deshaciendo) return;
    deshaciendo = true;
    try {
      await pedirMovimiento(accion.ids, accion.a);
      aviso = { texto: `Listo, regresaron al ${nombreDia(accion.a)}.`, deshacer: null };
    } catch (e) {
      aviso = { texto: `No se pudo deshacer. ${mensaje(e)}`, deshacer: accion, error: true };
      return;
    } finally {
      deshaciendo = false;
    }
    await onCambio();
  }
</script>

<dialog class="mover" aria-labelledby="mover-titulo" tabindex="-1" bind:this={dialogEl}>
  {#if origen}
    <header class="head">
      <div>
        <h2 id="mover-titulo">Pasar comidas a otro día</h2>
        <p class="sub">Capturadas el <strong>{nombreDia(origen)}</strong></p>
      </div>
      <button type="button" class="cerrar" onclick={() => dialogEl?.close()} aria-label="Cerrar" title="Cerrar (Esc)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </header>

    <div class="cuerpo">
      <div class="bloque">
        <div class="bloque-head">
          <h3>Qué pasar</h3>
          {#if consumos.length > 1}
            <button
              type="button"
              class="liga"
              onclick={() => marcar(consumos.map((x) => x.id), !todoElegido)}
            >{todoElegido ? 'Quitar todo' : 'Marcar todo'}</button>
          {/if}
        </div>
        {#if delOrigen === undefined}
          <p class="estado">Cargando…</p>
        {:else if delOrigen === 'error'}
          <p class="error">
            ⚠️ No se pudieron cargar las comidas de ese día.
            <button type="button" class="liga" onclick={() => origen && abrir(origen)}>Reintentar</button>
          </p>
        {:else if comidas.length === 0}
          <p class="estado">Ese día no tiene comidas guardadas.</p>
        {:else}
          <ul class="comidas">
            {#each comidas as c (c.id)}
              {@const ids = c.consumos.map((x) => x.id)}
              {@const marcados = ids.filter((id) => elegidos.has(id)).length}
              <li>
                <label class="fila comida">
                  <input
                    type="checkbox"
                    checked={marcados === ids.length}
                    indeterminate={marcados > 0 && marcados < ids.length}
                    onchange={(e) => marcar(ids, e.currentTarget.checked)}
                  />
                  <span class="nombre">{etiqueta(c)}</span>
                  <span class="kcal">{fmt(kcalDe(c.consumos))} kcal</span>
                </label>
                <ul>
                  {#each c.consumos as x (x.id)}
                    <li>
                      <label class="fila platillo">
                        <input
                          type="checkbox"
                          checked={elegidos.has(x.id)}
                          onchange={(e) => marcar([x.id], e.currentTarget.checked)}
                        />
                        <span class="nombre">{x.platillo ?? 'Sin nombre'}</span>
                        <span class="kcal">{fmt(x.kilocalorias ?? 0)}</span>
                      </label>
                    </li>
                  {/each}
                </ul>
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      <div class="bloque">
        <h3>A qué día</h3>
        <div class="destinos">
          {#each atajos as f (f)}
            <button
              type="button"
              class="destino"
              class:activo={destino === f}
              aria-pressed={destino === f}
              onclick={() => elegirDestino(f)}
            >{nombreDia(f, true)}</button>
          {/each}
          <label class="otro">
            Otro día
            <input
              type="date"
              value={destino}
              max={hoyISO}
              onchange={(e) => elegirDestino(e.currentTarget.value)}
            />
          </label>
        </div>
        {#if destino === origen}
          <p class="estado">Ese es el día en el que ya están.</p>
        {:else if destino > hoyISO}
          <p class="estado">Ese día todavía no llega.</p>
        {/if}
      </div>
    </div>

    <footer class="pie">
      {#if destinoValido && seleccion.length > 0}
        <!-- Cómo quedan los dos días, para confirmar de un vistazo antes de mover. -->
        <dl class="cuentas">
          <div>
            <dt>{nombreDia(origen, true)}</dt>
            <dd>{fmt(kcalOrigen)} → <strong>{fmt(kcalOrigen - kcalSeleccion)} kcal</strong></dd>
          </div>
          <div>
            <dt>{nombreDia(destino, true)}</dt>
            <dd>
              {#if kcalDestino !== null}
                {fmt(kcalDestino)} → <strong>{fmt(kcalDestino + kcalSeleccion)} kcal</strong>
              {:else}
                <strong>+{fmt(kcalSeleccion)} kcal</strong>
              {/if}
            </dd>
          </div>
        </dl>
        {#if seJuntan.length > 0}
          <p class="nota">
            El {nombreDia(destino)} ya tiene {seJuntan.join(', ')}: se junta con lo que hay.
          </p>
        {/if}
      {/if}
      {#if error}
        <p class="error" role="alert">⚠️ {error}</p>
      {/if}
      <div class="acciones">
        <button type="button" class="cancelar" onclick={() => dialogEl?.close()}>Cancelar</button>
        <button type="button" class="principal" onclick={mover} disabled={!puedeMover}>
          {moviendo ? 'Pasando…' : destinoValido ? `Pasar al ${nombreDia(destino)}` : 'Pasar'}
        </button>
      </div>
    </footer>
  {/if}
</dialog>

<!-- El contenedor existe siempre: un role="status" que aparece ya con texto no
     se anuncia en todos los lectores de pantalla. -->
<div class="aviso-zona" role="status" use:portal>
  {#if aviso}
    <div class="aviso">
      <span>{aviso.error ? '⚠️ ' : ''}{aviso.texto}</span>
      {#if aviso.deshacer}
        <button type="button" class="deshacer" onclick={deshacer} disabled={deshaciendo}>
          {deshaciendo ? 'Deshaciendo…' : 'Deshacer'}
        </button>
      {/if}
      <button type="button" class="aviso-cerrar" onclick={() => (aviso = null)} aria-label="Cerrar aviso">×</button>
    </div>
  {/if}
</div>

<style>
  /* Mismo lenguaje que los modales de Muy frecuentes. <dialog> nativo: el
     navegador pone el foco atrapado, el Esc y la capa por encima de todo. */
  .mover {
    width: min(520px, calc(100vw - 1rem));
    max-height: min(92dvh, 760px);
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 16px;
    background: #ffffff;
    color: var(--ink);
    box-shadow: 0 18px 50px rgba(15, 15, 15, 0.3);
    overflow: hidden;
  }

  .mover[open] {
    display: flex;
    flex-direction: column;
  }

  .mover:focus {
    outline: none;
  }

  .mover::backdrop {
    background: rgba(15, 15, 15, 0.5);
  }

  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 1rem;
    padding: 1rem 1.2rem 0.8rem;
    border-bottom: 1px solid var(--line);
  }

  h2 {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 800;
  }

  h3 {
    margin: 0;
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--ink-soft);
  }

  .sub {
    margin: 0.2rem 0 0;
    font-size: 0.9rem;
    color: var(--ink-soft);
  }

  .sub strong {
    color: var(--ink);
  }

  .cerrar {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: #ffffff;
    color: var(--ink-soft);
    cursor: pointer;
  }

  .cerrar:hover {
    background: var(--volt);
    border-color: var(--volt);
    color: var(--volt-ink);
  }

  .cuerpo {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
    padding: 1rem 1.2rem;
  }

  .bloque {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .bloque-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  .liga {
    padding: 0;
    border: none;
    background: none;
    color: var(--ink);
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    text-decoration: underline;
    cursor: pointer;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .comidas {
    border: 1px solid var(--line);
    border-radius: 12px;
  }

  .comidas > li {
    padding: 0.35rem 0.8rem 0.45rem;
  }

  .comidas > li + li {
    border-top: 1px solid var(--line);
  }

  .fila {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    padding: 0.3rem 0;
    cursor: pointer;
  }

  .fila input {
    flex-shrink: 0;
    width: 17px;
    height: 17px;
    margin: 0.1rem 0 0;
    accent-color: var(--ink);
    cursor: pointer;
  }

  .nombre {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .kcal {
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }

  .comida {
    font-size: 0.95rem;
    font-weight: 700;
  }

  .platillo {
    padding-left: 1.6rem;
    font-size: 0.85rem;
    line-height: 1.35;
    color: var(--ink-soft);
  }

  .destinos {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  /* Seleccionado = negro sólido, como los rangos de la gráfica de peso. */
  .destino {
    padding: 0.5rem 0.85rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: #ffffff;
    color: var(--ink);
    font: inherit;
    font-size: 0.88rem;
    font-weight: 600;
    cursor: pointer;
  }

  .destino:hover:not(.activo) {
    background: var(--volt);
    border-color: var(--volt);
  }

  .destino.activo {
    background: var(--ink);
    border-color: var(--ink);
    color: #ffffff;
  }

  .otro {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    font-size: 0.85rem;
    color: var(--ink-soft);
  }

  .otro input {
    padding: 0.42rem 0.6rem;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: #ffffff;
    color: var(--ink);
    font: inherit;
  }

  .pie {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 0.8rem 1.2rem 1rem;
    border-top: 1px solid var(--line);
  }

  .cuentas {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.9rem;
    font-variant-numeric: tabular-nums;
  }

  .cuentas > div {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
  }

  dt {
    color: var(--ink-soft);
  }

  dt::first-letter {
    text-transform: uppercase;
  }

  dd {
    margin: 0;
  }

  .nota,
  .estado {
    margin: 0;
    font-size: 0.85rem;
    color: var(--ink-soft);
  }

  .error {
    margin: 0;
    font-size: 0.85rem;
    color: #991b1b;
  }

  .acciones {
    display: flex;
    justify-content: flex-end;
    gap: 0.6rem;
  }

  .acciones button {
    padding: 0.65rem 1.1rem;
    border-radius: 10px;
    font: inherit;
    font-size: 0.92rem;
    font-weight: 700;
    cursor: pointer;
  }

  .cancelar {
    border: 1px solid var(--line);
    background: #ffffff;
    color: var(--ink);
  }

  .principal {
    border: 1px solid var(--volt);
    background: var(--volt);
    color: var(--ink);
  }

  .principal:hover:not(:disabled) {
    filter: brightness(0.94);
  }

  .principal:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .destino:focus-visible,
  .acciones button:focus-visible,
  .cerrar:focus-visible,
  .liga:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }

  .aviso-zona {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(1.2rem + env(safe-area-inset-bottom, 0px));
    z-index: 90;
    display: flex;
    justify-content: center;
    padding: 0 0.8rem;
    pointer-events: none;
  }

  .aviso {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.7rem 0.7rem 0.7rem 1.1rem;
    border-radius: 12px;
    background: var(--ink);
    color: #ffffff;
    font-size: 0.9rem;
    box-shadow: 0 10px 30px rgba(15, 15, 15, 0.3);
    pointer-events: auto;
  }

  .deshacer {
    flex-shrink: 0;
    padding: 0.4rem 0.8rem;
    border: none;
    border-radius: 8px;
    background: var(--volt);
    color: var(--volt-ink);
    font: inherit;
    font-size: 0.85rem;
    font-weight: 700;
    cursor: pointer;
  }

  .deshacer:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .aviso-cerrar {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: #ffffff;
    font: inherit;
    font-size: 1.1rem;
    line-height: 1;
    cursor: pointer;
  }

  .aviso-cerrar:hover {
    background: rgba(255, 255, 255, 0.15);
  }

  .deshacer:focus-visible,
  .aviso-cerrar:focus-visible {
    outline: 2px solid #ffffff;
    outline-offset: 2px;
  }

  @media (max-width: 560px) {
    .head,
    .cuerpo,
    .pie {
      padding-left: 1rem;
      padding-right: 1rem;
    }

    .fila {
      padding-top: 0.42rem;
      padding-bottom: 0.42rem;
    }
  }
</style>
