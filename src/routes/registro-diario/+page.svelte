<script lang="ts">
  // Un renglón por día: peso, kcal basales (Mifflin-St Jeor con el peso DE
  // ESE día + el perfil), kcal de comidas, kcal de ejercicio, y el total =
  // consumidas - (basales + ejercitadas) — superávit si es positivo, déficit
  // si es negativo. Junta datos de /comidas + /metricas-ios + /perfil, todo
  // client-side (mismo patrón que el resto de la app).
  import { env } from '$env/dynamic/public';
  import { onMount } from 'svelte';
  import GraficaPeso from '$lib/GraficaPeso.svelte';
  import MoverComidas from '$lib/MoverComidas.svelte';

  const API_URL = env.PUBLIC_API_URL ?? '/api';

  // Misma zona horaria que usa el resto de la app para "hoy" (CDMX), para
  // marcar con el fondo volt el renglón de hoy.
  const hoyISO = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  const [hoyAnio, hoyMesNum] = hoyISO.split('-').map(Number);

  // Paginado por mes (mismo patrón que /calendario): sin esto, cada carga
  // traía TODO el historial de comidas/métricas para armar una tabla que solo
  // crece. anio/mes acotan qué mes se pide al back vía ?desde=&hasta=.
  const MESES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];

  let anio = $state(hoyAnio);
  let mes = $state(hoyMesNum - 1); // 0-indexado, igual que Calendario.svelte

  const pad = (n: number) => String(n).padStart(2, '0');
  const desde = $derived(`${anio}-${pad(mes + 1)}-01`);
  const hasta = $derived.by(() => {
    const ultimoDia = new Date(anio, mes + 1, 0).getDate();
    return `${anio}-${pad(mes + 1)}-${pad(ultimoDia)}`;
  });

  function mesAnterior() {
    if (mes === 0) {
      mes = 11;
      anio -= 1;
    } else {
      mes -= 1;
    }
  }

  function mesSiguiente() {
    if (mes === 11) {
      mes = 0;
      anio += 1;
    } else {
      mes += 1;
    }
  }

  type Consumo = { kilocalorias: number | null };
  type Comida = { fecha: string; consumos: Consumo[] };
  type MetricaIos = { fecha: string; tipo: string; valor: number };
  type EjercicioEntrada = { fecha: string; kilocalorias: number };
  type Perfil = { fecha_nacimiento: string; estatura_cm: number; sexo: 'hombre' | 'mujer' };

  let cargando = $state(true);
  let error = $state<string | null>(null);
  let comidasRaw = $state<Comida[]>([]);
  let metricasRaw = $state<MetricaIos[]>([]);
  let ejerciciosRaw = $state<EjercicioEntrada[]>([]);
  let perfil = $state<Perfil | null>(null);

  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString('es-MX');

  // Corta (no el formato largo con día de semana): en una tabla, cada
  // renglón ya deja claro que es un día — no hace falta repetirlo.
  function formatoFecha(fecha: string) {
    const [y, m, d] = fecha.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('es-MX', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  }

  // Mobile: la columna de fecha compite con cinco columnas de kcal, así que
  // se recorta a d/m. No se pierde información — el mes y el año ya los da
  // el header de arriba, y la tabla nunca mezcla meses (está paginada por
  // mes), así que el día basta para identificar el renglón.
  function formatoFechaCorto(fecha: string) {
    const [, m, d] = fecha.split('-').map(Number);
    return `${d}/${m}`;
  }

  // Día de la semana de una fecha YYYY-MM-DD, para la columna Fecha. Los
  // nombres van en una lista fija en vez de pedírselos a Intl: la abreviatura
  // ("sáb" vs "sáb.") cambia con la versión de ICU del navegador, y aquí se
  // quiere exactamente 3 letras siempre. Se construye con año/mes/día locales
  // (sin hora de por medio), así que no depende de la zona horaria.
  const DIAS_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  function diaSemana(fecha: string) {
    const [y, m, d] = fecha.split('-').map(Number);
    const nombre = DIAS_SEMANA[new Date(y, m - 1, d).getDay()];
    return { corto: nombre.slice(0, 3), largo: nombre };
  }

  // Suma/resta días en UTC puro (sin horas de por medio) para no depender de
  // la zona horaria del navegador -- mismo helper que /hoy, /ejercicio y /peso.
  function sumarDias(fechaISO: string, delta: number): string {
    const [y, m, d] = fechaISO.split('-').map(Number);
    const fecha = new Date(Date.UTC(y, m - 1, d));
    fecha.setUTCDate(fecha.getUTCDate() + delta);
    return fecha.toISOString().slice(0, 10);
  }

  // Edad AL DÍA de esa fila (no la de hoy) — un día de hace tiempo debe usar
  // la edad que tenías entonces, aunque sea prácticamente siempre la misma.
  function calcularEdad(fechaNacimiento: string, enFecha: string): number {
    const [an, mn, dn] = fechaNacimiento.split('-').map(Number);
    const [af, mf, df] = enFecha.split('-').map(Number);
    let edad = af - an;
    if (mf < mn || (mf === mn && df < dn)) edad--;
    return edad;
  }

  // Derivado (no calculado inline en el fetch) para que se recalcule solo si
  // perfil llega DESPUÉS de comidas/métricas — perfil se carga en un efecto
  // aparte (no depende del mes), así que su orden de llegada no está
  // garantizado respecto al de comidas/métricas.
  const filas = $derived.by(() => {
    const kcalComidasPorDia = new Map<string, number>();
    for (const c of comidasRaw) {
      const totalComida = c.consumos.reduce((acc, x) => acc + (x.kilocalorias ?? 0), 0);
      kcalComidasPorDia.set(c.fecha, (kcalComidasPorDia.get(c.fecha) ?? 0) + totalComida);
    }

    const pesoPorDia = new Map<string, number>();
    // "kcal ejercitadas" = Atajo de iOS (metricas-ios) + bitácora manual
    // (ejercicios) sumadas por día.
    const ejercicioPorDia = new Map<string, number>();
    for (const m of metricasRaw) {
      // El peso se guarda COMPLETO (incluidos los 30 días de colchón previos
      // al mes) porque de ahí sale la comparación de la flechita; las kcal
      // quemadas NO: esas se acotan al mes en pantalla o el colchón mete
      // filas del mes pasado en la tabla.
      if (m.tipo === 'peso') pesoPorDia.set(m.fecha, m.valor);
      if (m.tipo === 'calorias_quemadas' && m.fecha >= desde && m.fecha <= hasta) {
        ejercicioPorDia.set(m.fecha, (ejercicioPorDia.get(m.fecha) ?? 0) + m.valor);
      }
    }
    for (const e of ejerciciosRaw) {
      ejercicioPorDia.set(e.fecha, (ejercicioPorDia.get(e.fecha) ?? 0) + e.kilocalorias);
    }

    const todasLasFechas = new Set([
      ...kcalComidasPorDia.keys(),
      // Filtrado al mes en pantalla: pesoPorDia trae 30 dias extra hacia
      // atras (para la flechita de subi/baje) que NO deben volverse filas.
      ...[...pesoPorDia.keys()].filter((f) => f >= desde && f <= hasta),
      ...ejercicioPorDia.keys()
    ]);

    // TODOS los días ya transcurridos del mes en pantalla aparecen como fila,
    // tengan dato o no -- un día que se te olvidó capturar debe verse como un
    // hueco vacío y obvio, no desaparecer de la tabla como si no hubiera
    // existido. "Transcurrido" llega hasta hoy si el mes en pantalla es el
    // actual (un día que aún no pasa no tiene nada que mostrar todavía); si es
    // un mes ya cerrado, son los 28-31 días completos.
    const ultimoDiaAMostrar = hasta < hoyISO ? hasta : hoyISO;
    for (let dia = desde; dia <= ultimoDiaAMostrar; dia = sumarDias(dia, 1)) {
      todasLasFechas.add(dia);
    }

    // Fechas pesadas en orden ascendente, para poder buscar "el ultimo dia
    // con peso ANTES de este" -- que no siempre es ayer: si te saltas dos
    // dias, la comparacion honesta es contra el ultimo que si registraste.
    const fechasPesadas = [...pesoPorDia.keys()].sort();

    // Extraido para reusarlo con dos fechas por fila: la del propio dia (para
    // la columna Peso) y la del dia SIGUIENTE (para la columna "Peso día
    // siguiente" -- el peso que amaneciste teniendo es, en el fondo, el
    // resultado de lo que hiciste el día de la fila de arriba).
    function pesoYDelta(fecha: string) {
      const peso = pesoPorDia.get(fecha) ?? null;
      if (peso === null) return { peso: null, delta: null, fechaPrevio: null };

      let pesoPrevio: { fecha: string; valor: number } | null = null;
      const i = fechasPesadas.findIndex((f) => f >= fecha);
      const anterior = i > 0 ? fechasPesadas[i - 1] : null;
      if (anterior) pesoPrevio = { fecha: anterior, valor: pesoPorDia.get(anterior)! };

      // Redondeado a 1 decimal ANTES de comparar: el peso se captura y se
      // muestra con un decimal, asi que un 87.44 vs 87.35 debe leerse como
      // "igual", no como una bajada invisible en pantalla.
      const delta = pesoPrevio !== null ? Math.round((peso - pesoPrevio.valor) * 10) / 10 : null;
      return { peso, delta, fechaPrevio: pesoPrevio?.fecha ?? null };
    }

    return [...todasLasFechas]
      .sort((a, b) => b.localeCompare(a))
      .map((fecha) => {
        const { peso, delta: deltaPeso, fechaPrevio: fechaPesoPrevio } = pesoYDelta(fecha);

        // El peso de MAÑANA, visto desde la fila de HOY: repite exactamente
        // lo que la fila de mañana muestra en su propia columna Peso (mismo
        // valor, mismo triangulito) -- no es un dato nuevo, es el mismo dato
        // "movido hacia abajo un renglón" para poder leerlo junto a lo que se
        // hizo ese día.
        const siguiente = pesoYDelta(sumarDias(fecha, 1));

        const kcalComidas = kcalComidasPorDia.get(fecha) ?? 0;
        const kcalEjercicio = ejercicioPorDia.get(fecha) ?? 0;

        let kcalBasal: number | null = null;
        if (peso !== null && perfil) {
          const edad = calcularEdad(perfil.fecha_nacimiento, fecha);
          const base = 10 * peso + 6.25 * perfil.estatura_cm - 5 * edad;
          kcalBasal = perfil.sexo === 'hombre' ? base + 5 : base - 161;
        }

        const total = kcalBasal !== null ? kcalComidas - (kcalBasal + kcalEjercicio) : null;

        return {
          fecha,
          fechaSiguiente: sumarDias(fecha, 1),
          peso,
          deltaPeso,
          fechaPesoPrevio,
          pesoSiguiente: siguiente.peso,
          deltaPesoSiguiente: siguiente.delta,
          fechaPesoSiguientePrevio: siguiente.fechaPrevio,
          kcalBasal,
          // Distinto de kcalComidas > 0: "No comí nada" también es algo capturado.
          hayComidas: kcalComidasPorDia.has(fecha),
          kcalComidas,
          kcalEjercicio,
          total
        };
      });
  });

  // --- Gráfica de peso: zoom a varios meses --------------------------------
  // El selector de la gráfica abarca 1, 3, 6 o 12 meses, o todo el historial
  // (0). La ventana TERMINA siempre en el mes en pantalla (si navegas a
  // octubre, "3 meses" son agosto-octubre) y es cosa solo de la gráfica: la
  // tabla, el mes y sus datos no se enteran. Con 1 mes los puntos salen de
  // `filas` (un punto por cada día CON peso, los días sin pesar son hueco), así
  // que gráfica y tabla nunca discrepan; el delta es el de los triangulitos
  // (contra el último día pesado, aunque sea del mes anterior).
  //
  // Un rango mayor necesita pesos de meses que la tabla no carga: se pide UNA
  // vez todo el historial (`/metricas-ios` sin fechas) la primera vez que se
  // hace zoom out, y de ahí se recorta en el cliente -- cambiar de rango o de
  // mes ya no vuelve a pedir nada. Mientras llega, la gráfica sigue mostrando
  // el mes (atenuada).
  const RANGOS = [1, 3, 6, 12, 0];
  const CLAVE_RANGO = 'kcal:grafica-peso:rango';

  let rango = $state(1);
  // Todos los pesos, de más viejo a más nuevo. `.raw`: es una lista grande que
  // solo se reemplaza completa, no hace falta vigilar cada elemento.
  let historial = $state.raw<{ fecha: string; peso: number }[] | null>(null);
  let cargandoHistorial = $state(false);
  let errorHistorial = $state<string | null>(null);

  async function cargarHistorial() {
    if (historial !== null || cargandoHistorial) return;
    cargandoHistorial = true;
    errorHistorial = null;
    try {
      const res = await fetch(`${API_URL}/metricas-ios`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const filas = (await res.json()) as MetricaIos[];
      historial = filas
        .filter((m) => m.tipo === 'peso')
        .map((m) => ({ fecha: m.fecha, peso: m.valor }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha));
    } catch {
      // Sin historial no hay zoom: se regresa al mes, que sí se tiene.
      // (Si se estaba en 1 mes no se avisa: no se pidió nada que falte.)
      if (rango !== 1) errorHistorial = 'No se pudo cargar el historial de pesos.';
      rango = 1;
    } finally {
      cargandoHistorial = false;
    }
  }

  function elegirRango(r: number) {
    rango = r;
    errorHistorial = null;
    if (r !== 1) void cargarHistorial();
    try {
      localStorage.setItem(CLAVE_RANGO, String(r));
    } catch {
      // Almacenamiento bloqueado (modo privado, etc.): el zoom sirve igual, solo no se recuerda.
    }
  }

  // Se recuerda el último zoom (solo de este navegador): quien prefiere ver 3
  // meses no tiene que volver a pedirlo en cada visita.
  onMount(() => {
    try {
      const guardado = localStorage.getItem(CLAVE_RANGO);
      const r = guardado === null ? NaN : Number(guardado);
      if (RANGOS.includes(r) && r !== 1) rango = r;
    } catch {
      // Sin almacenamiento: se queda en 1 mes.
    }
    // El historial se pide siempre (una vez): con él la rueda puede alejar más
    // allá del mes sin esperar a que se toque el selector.
    void cargarHistorial();
  });

  // Hay zoom de verdad solo cuando ya llegó el historial; antes, es el mes.
  const zoomActivo = $derived(rango !== 1 && historial !== null);

  // La ventana siempre son meses completos, de `desde` (día 1) a `hasta` (último
  // día del mes en pantalla). No se estira hacia un pasado sin pesos: con 3 meses
  // de datos, "1 año" no debe ser 75% vacío, así que arranca en el mes del primer
  // peso.
  function ventanaDe(r: number): { desde: string; hasta: string } {
    const pesos = historial;
    if (r === 1 || pesos === null) return { desde, hasta };
    const primero = pesos.length > 0 && pesos[0].fecha <= hasta ? pesos[0].fecha : null;
    if (primero === null) return { desde, hasta };
    const [py, pm] = primero.split('-').map(Number);
    const mesPrimero = py * 12 + (pm - 1);
    const mesPedido = r === 0 ? mesPrimero : anio * 12 + mes - (r - 1);
    const ini = Math.max(mesPedido, mesPrimero);
    return { desde: `${Math.floor(ini / 12)}-${pad((ini % 12) + 1)}-01`, hasta };
  }
  const ventana = $derived(ventanaDe(zoomActivo ? rango : 1));

  // Hasta dónde se puede alejar o desplazar la gráfica (zoom continuo con la
  // rueda / arrastrando): del mes del primer peso al fin del mes en pantalla.
  // Sin historial (aún no llega o falló), solo el mes.
  const dominio = $derived(historial !== null ? ventanaDe(0) : { desde, hasta });

  // Todos los pesos del dominio. Los del mes en pantalla salen de `filas` (los
  // mismos de la tabla, con su delta de los triangulitos), así gráfica y tabla
  // nunca discrepan; los de meses anteriores, del historial, con su delta contra
  // el peso anterior.
  const puntosGrafica = $derived.by(() => {
    const delMes = filas
      .filter((f) => f.peso !== null)
      .map((f) => ({ fecha: f.fecha, peso: f.peso as number, delta: f.deltaPeso }))
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
    const pesos = historial;
    if (pesos === null) return delMes;
    const out: { fecha: string; peso: number; delta: number | null }[] = [];
    let previo: number | null = null;
    for (const p of pesos) {
      if (p.fecha >= desde) break;
      out.push({
        fecha: p.fecha,
        peso: p.peso,
        delta: previo !== null ? Math.round((p.peso - previo) * 10) / 10 : null
      });
      previo = p.peso;
    }
    return [...out, ...delMes];
  });

  // Igual que en la columna Fecha de la tabla ("Vie 6 nov 2026").
  const etiquetaFecha = (f: string) => `${diaSemana(f).corto} ${formatoFecha(f)}`;

  // --- Pasar comidas de un día a otro ---------------------------------------
  let moverComidas = $state<MoverComidas | null>(null);

  // Tras mover (o deshacer) solo cambian las comidas: se vuelven a pedir sin
  // pasar por `cargando`, que desmontaría la tabla y la gráfica.
  async function recargarComidas() {
    const d = desde;
    const h = hasta;
    try {
      const res = await fetch(`${API_URL}/comidas?desde=${d}&hasta=${h}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const nuevas = (await res.json()) as Comida[];
      // Si mientras tanto se cambió de mes, esto ya no es lo que está en pantalla.
      if (d === desde && h === hasta) comidasRaw = nuevas;
    } catch {
      error = 'Las comidas sí se pasaron, pero no se pudo actualizar la tabla. Recarga la página.';
    }
  }

  // Perfil es un singleton (no depende del mes en pantalla) — se carga una
  // sola vez, aparte del efecto que sí se repite cada vez que cambias de mes.
  $effect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/perfil`);
        perfil = res.ok ? ((await res.json()) as Perfil | null) : null;
      } catch {
        // Best-effort: si falla, el aviso de "completa tu perfil" ya cubre
        // el caso de basal/total no disponibles.
      }
    })();
  });

  $effect(() => {
    // Leídos SÍNCRONO (antes del IIFE) para que el effect quede suscrito a
    // desde/hasta y vuelva a correr al navegar de mes.
    const d = desde;
    const h = hasta;
    cargando = true;
    error = null;
    (async () => {
      try {
        const [resComidas, resMetricas, resEjercicios] = await Promise.all([
          fetch(`${API_URL}/comidas?desde=${d}&hasta=${h}`),
          // Colchon de 30 dias hacia atras (comparar el peso del primer dia del
          // mes contra el ultimo dia pesado, para la flechita de subi/baje) y
          // 1 dia hacia adelante (la columna "peso siguiente" del ULTIMO dia
          // del mes necesita el peso del dia 1 del mes que sigue). Las filas
          // de la tabla siguen acotadas a [desde, hasta] -- ver el filtro en
          // `filas`.
          fetch(`${API_URL}/metricas-ios?desde=${sumarDias(d, -30)}&hasta=${sumarDias(h, 1)}`),
          fetch(`${API_URL}/ejercicios?desde=${d}&hasta=${h}`)
        ]);
        if (!resComidas.ok) throw new Error(`HTTP ${resComidas.status}`);
        if (!resMetricas.ok) throw new Error(`HTTP ${resMetricas.status}`);
        if (!resEjercicios.ok) throw new Error(`HTTP ${resEjercicios.status}`);

        comidasRaw = (await resComidas.json()) as Comida[];
        metricasRaw = (await resMetricas.json()) as MetricaIos[];
        ejerciciosRaw = (await resEjercicios.json()) as EjercicioEntrada[];
      } catch (e) {
        error =
          e instanceof TypeError
            ? `No se pudo conectar con la API en ${API_URL}.`
            : e instanceof Error
              ? e.message
              : String(e);
      } finally {
        cargando = false;
      }
    })();
  });
</script>

<section class="registro-page">
  <h1>Registro Diario</h1>
  <p class="sub">Consumidas − (basales + ejercitadas) = superávit o déficit del día.</p>

  <div class="mes-header">
    <button type="button" class="mes-nav" onclick={mesAnterior} aria-label="Mes anterior">‹</button>
    <span class="mes-titulo">{MESES[mes]} {anio}</span>
    <button type="button" class="mes-nav" onclick={mesSiguiente} aria-label="Mes siguiente">›</button>
  </div>

  {#if error}
    <div class="error">⚠️ {error}</div>
  {/if}

  {#if !cargando && !error && !perfil}
    <div class="aviso">
      Completa tu perfil en <a href="/peso">Peso</a> para ver las calorías basales y el total —
      sin eso solo se pueden mostrar comidas y ejercicio.
    </div>
  {/if}

  {#if cargando}
    <p class="estado">Cargando…</p>
  {:else if filas.length === 0}
    <p class="estado">Aún no hay datos guardados este mes.</p>
  {:else}
    <GraficaPeso
      puntos={puntosGrafica}
      desde={ventana.desde}
      hasta={ventana.hasta}
      dominioDesde={dominio.desde}
      dominioHasta={dominio.hasta}
      {rango}
      onRango={elegirRango}
      cargando={cargandoHistorial && rango !== 1}
      errorRango={errorHistorial}
      {etiquetaFecha}
    />

    <div class="tabla-scroll">
      {#snippet trianguloPeso(delta: number | null, fechaPrevio: string | null)}
        {#if delta !== null}
          {#if delta === 0}
            <!-- Sin cambio: por simetría con las demás filas también se
                 muestra "(0)", sin triángulo (no hay dirección que señalar) y
                 en gris neutral -- ni "bien" ni "mal" como bajar/subir. -->
            <span
              class="delta-igual"
              title="No cambiaste de peso respecto al {formatoFecha(fechaPrevio ?? '')}"
              aria-label="Sin cambio de peso"
            >
              ({fmt(0)})
            </span>
          {:else}
            <span
              class="delta-peso"
              class:baje={delta < 0}
              class:subi={delta > 0}
              title="{delta < 0 ? 'Bajaste' : 'Subiste'} {fmt(Math.abs(delta))} kg respecto al {formatoFecha(fechaPrevio ?? '')}"
              aria-label="{delta < 0 ? 'Bajaste' : 'Subiste'} {fmt(Math.abs(delta))} kilos"
            >
              {delta < 0 ? '▼' : '▲'}
              <span class="delta-cifra">({fmt(Math.abs(delta))})</span>
            </span>
          {/if}
        {/if}
      {/snippet}

      <table class="tabla-registro">
        <thead>
          <tr>
            <th class="col-fecha"><span class="completo">Fecha</span><span class="compacto">Día</span></th>
            <th class="col-peso"><span class="completo">Peso (kg)</span><span class="compacto">Peso</span></th>
            <th class="col-basal"><span class="completo">Basal (kcal)</span><span class="compacto">Basal</span></th>
            <th class="col-comidas"><span class="completo">Comidas (kcal)</span><span class="compacto">Comida</span></th>
            <th class="col-ejercicio"><span class="completo">Ejercicio (kcal)</span><span class="compacto">Ejerc.</span></th>
            <th class="col-total"><span class="completo">Total (kcal)</span><span class="compacto">Total</span></th>
            <th class="col-peso-sig">
              <span class="completo">Peso sig. (kg)</span><span class="compacto">P. sig.</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {#each filas as f (f.fecha)}
            {@const dia = diaSemana(f.fecha)}
            <tr class:hoy={f.fecha === hoyISO}>
              <td class="col-fecha">
                <span class="completo"><abbr class="dia-sem" title={dia.largo}>{dia.corto}</abbr> {formatoFecha(f.fecha)}</span>
                <span class="compacto"><abbr class="dia-sem" title={dia.largo}>{dia.corto}</abbr> {formatoFechaCorto(f.fecha)}</span>
              </td>
              <td class="col-peso">
                {#if f.peso !== null}
                  <a class="celda-link" href="/peso?fecha={f.fecha}" title="Ver/editar el peso de este día">{fmt(f.peso)}</a>
                  {@render trianguloPeso(f.deltaPeso, f.fechaPesoPrevio)}
                {:else}
                  <a class="vacio" href="/peso?fecha={f.fecha}" title="Capturar peso de este día">—</a>
                {/if}
              </td>
              <td class="col-basal">
                {#if f.kcalBasal !== null}
                  <a class="celda-link" href="/peso?fecha={f.fecha}" title="Ver/editar el peso de este día">{fmt(f.kcalBasal)}</a>
                {:else}
                  <a class="vacio" href="/peso?fecha={f.fecha}" title="Capturar peso de este día">—</a>
                {/if}
              </td>
              <td class="col-comidas">
                <a class="celda-link" href="/hoy?fecha={f.fecha}" title="Ver/editar las comidas de este día">{fmt(f.kcalComidas)}</a>
                {#if f.hayComidas}
                  <button
                    type="button"
                    class="mover-btn"
                    onclick={() => moverComidas?.abrir(f.fecha)}
                    title="Pasar estas comidas a otro día"
                    aria-label="Pasar las comidas del {dia.largo} {formatoFecha(f.fecha)} a otro día"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M21 11V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h6" />
                      <path d="M16 2v4M8 2v4M3 10h18" />
                      <path d="M14 17h7M18 14l3 3-3 3" />
                    </svg>
                  </button>
                {/if}
              </td>
              <td class="col-ejercicio">
                <a class="celda-link" href="/ejercicio?fecha={f.fecha}" title="Ver/editar el ejercicio de este día">{fmt(f.kcalEjercicio)}</a>
              </td>
              <td
                class="col-total"
                class:superavit={f.total !== null && f.total >= 0}
                class:deficit={f.total !== null && f.total < 0}
              >
                {#if f.total !== null}
                  <a class="celda-link" href="/hoy?fecha={f.fecha}" title="Ver el día completo">{fmt(f.total)}</a>
                {:else}
                  <a class="vacio" href="/peso?fecha={f.fecha}" title="Capturar peso de este día">—</a>
                {/if}
              </td>
              <td class="col-peso-sig">
                {#if f.pesoSiguiente !== null}
                  <a
                    class="celda-link"
                    href="/peso?fecha={f.fechaSiguiente}"
                    title="Ver/editar el peso del día siguiente ({formatoFecha(f.fechaSiguiente)})"
                  >{fmt(f.pesoSiguiente)}</a>
                  {@render trianguloPeso(f.deltaPesoSiguiente, f.fechaPesoSiguientePrevio)}
                {:else if f.fechaSiguiente <= hoyISO}
                  <a class="vacio" href="/peso?fecha={f.fechaSiguiente}" title="Capturar el peso del día siguiente">—</a>
                {:else}
                  <!-- El día siguiente todavía no llega (es "mañana" de verdad) --
                       nada que capturar todavía, así que sin link a diferencia
                       de .vacio. -->
                  <span class="sin-dato" aria-hidden="true">—</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <MoverComidas bind:this={moverComidas} onCambio={recargarComidas} />
</section>

<style>
  /* 720px se quedó corto al agregar la columna "Peso sig.": aunque su título
     ya se acortó, sus datos (número + triangulito) siguen necesitando ~100px
     más de los que sobraban -- sin este ajuste la tabla vuelve a necesitar
     scroll horizontal aun con el título corto. Y 820px se quedó corto otros
     ~18px al agregar el día de la semana a la columna Fecha (la tabla cabía
     exacta, 818 de 818): a 860px vuelve a caber con holgura. */
  .registro-page {
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
    max-width: 860px;
    margin: 0 auto;
    color: var(--ink);
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
    font-weight: 800;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .sub {
    margin: 0;
    font-size: 0.85rem;
    color: var(--ink-soft);
  }

  .estado {
    margin: 0;
    color: var(--ink-soft);
    font-size: 0.95rem;
  }

  /* Mismo lenguaje visual que el header de mes de Calendario.svelte, para
     que navegar por mes se sienta igual en ambas pantallas. */
  .mes-header {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 1rem;
  }

  .mes-titulo {
    font-weight: 700;
    font-size: 1.05rem;
    color: var(--ink);
    min-width: 9rem;
    text-align: center;
  }

  .mes-nav {
    background: #ffffff;
    border: 1px solid var(--line);
    border-radius: 8px;
    width: 2rem;
    height: 2rem;
    font-size: 1.1rem;
    line-height: 1;
    color: var(--ink);
    cursor: pointer;
  }

  .mes-nav:hover {
    background: var(--volt);
    border-color: var(--volt);
  }

  .aviso {
    background: #ffffff;
    border: 1px solid var(--ink);
    color: var(--ink);
    border-radius: 10px;
    padding: 0.6rem 0.85rem;
    font-size: 0.85rem;
    line-height: 1.5;
  }

  .aviso a {
    color: var(--ink);
    font-weight: 700;
    text-decoration: underline;
  }

  /* Recorta con overflow-x:auto (pantallas angostas) y trae el fondo, borde
     y radius de la tabla. */
  .tabla-scroll {
    overflow-x: auto;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: #ffffff;
  }

  .tabla-registro {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85rem;
    white-space: nowrap;
  }

  .tabla-registro th,
  .tabla-registro td {
    padding: 0.55rem 0.9rem;
    border-bottom: 1px solid var(--line);
    border-right: 1px solid var(--line);
    text-align: right;
  }

  .tabla-registro th:last-child,
  .tabla-registro td:last-child {
    border-right: none;
  }

  .tabla-registro tbody tr:last-child td {
    border-bottom: none;
  }

  .col-fecha {
    text-align: left;
  }

  /* El día de la semana va tenue (la fecha es lo que manda) y sin el subrayado
     punteado que el navegador le pone por default a <abbr title>: el nombre
     completo sigue disponible al pasar el mouse. */
  .dia-sem {
    color: var(--ink-soft);
    font-weight: 600;
    font-size: 0.85em;
    text-decoration: none;
    cursor: inherit;
  }

  /* Solo escritorio. Con el día de la semana la columna Fecha crece ~32px y la
     tabla (que cabía justo a 1152px de ventana) empezaba a desbordar ahí. El día
     va un poco más chico y la columna cede relleno lateral: vuelve a caber. */
  @media (min-width: 769px) {
    .tabla-registro th.col-fecha,
    .tabla-registro td.col-fecha {
      padding-left: 0.7rem;
      padding-right: 0.7rem;
    }
  }

  /* Par de etiquetas que se intercambian por ancho: ambas se renderizan y el
     CSS decide cuál se ve (ver media query al final). Se usa tanto en los
     encabezados como en la celda de fecha. */
  .compacto {
    display: none;
  }

  .tabla-registro thead th {
    background: #fafaf8;
    font-weight: 800;
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-soft);
  }

  .tabla-registro thead th.col-peso,
  .tabla-registro thead th.col-peso-sig {
    color: #6d28d9;
  }

  .tabla-registro thead th.col-comidas {
    color: #1e3a8a;
  }

  .tabla-registro thead th.col-ejercicio {
    color: #9a3412;
  }

  .tabla-registro tbody tr:nth-child(even) {
    background: rgba(15, 15, 15, 0.02);
  }

  /* El acento volt reservado para EL momento más importante de la tabla: el
     día de hoy — como fondo (nunca como texto: volt sobre blanco casi no
     contrasta, solo funciona bien como relleno detrás de texto negro). */
  .tabla-registro tbody tr.hoy {
    background: rgba(215, 255, 61, 0.4);
  }

  .tabla-registro tbody td {
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }

  /* Colores por token (ver +layout.svelte): el filtro de daltonismo del
     usuario los redefine en <main> y la cascada hace el resto. */
  .col-total.superavit {
    color: var(--total-superavit);
    font-weight: 700;
  }

  .col-total.deficit {
    color: var(--senal-bien);
    font-weight: 700;
  }

  /* Triangulito de tendencia junto al peso: verde hacia abajo si bajaste
     respecto al ultimo dia pesado, rojo hacia arriba si subiste. Nada cuando
     no hay dia previo con que comparar (el primer peso de todos, o si te
     saltaste mas de 30 dias) -- "sin cambio" SÍ se muestra, ver .delta-igual.
     Mismos verdes/rojos que ya usa la columna de Total para deficit/superavit. */
  .delta-peso {
    margin-left: 0.3rem;
    font-size: 0.62rem;
    line-height: 1;
    vertical-align: 1px;
  }

  /* La cifra hereda el verde/rojo del triangulito, pero en el tamaño normal
     de la tabla -- el glifo va chiquito porque es un símbolo, el número no. */
  .delta-cifra {
    font-size: 0.78rem;
    margin-left: 0.1rem;
  }

  /* "(0)" cuando el peso quedó exactamente igual: mismo tamaño de lectura que
     .delta-cifra (no el chiquito de .delta-peso, que es del tamaño del
     triángulo), pero sin triángulo -- no hay dirección que señalar -- y en
     gris neutral, no verde ni rojo, porque no es ni "bien" ni "mal". */
  .delta-igual {
    margin-left: 0.3rem;
    font-size: 0.78rem;
    color: var(--ink-soft);
  }

  /* Los hex viven en +layout.svelte: el filtro de daltonismo del usuario
     redefine estos dos tokens en el contenedor (data-daltonismo) y la cascada
     hace el resto. */
  .delta-peso.baje {
    color: var(--peso-baje);
  }

  .delta-peso.subi {
    color: var(--peso-subi);
  }

  /* Celda vacía (peso/basal/total sin dato): clicable → /peso?fecha=X para
     capturarlo ahí mismo. Guion con línea punteada en vez de link azul, para
     no romper el aspecto plano de la tabla hasta que se pase el mouse. */
  .vacio {
    color: inherit;
    text-decoration: none;
    border-bottom: 1px dashed rgba(15, 15, 15, 0.35);
    cursor: pointer;
  }

  .vacio:hover {
    color: var(--ink);
    border-bottom-color: var(--ink);
    border-bottom-style: solid;
  }

  /* "Peso día siguiente" de la fila de HOY (o de cualquier día futuro que
     llegara a aparecer): ese día todavía no pasa, así que a diferencia de
     .vacio no hay nada que ir a capturar -- ni subrayado ni link. */
  .sin-dato {
    color: rgba(15, 15, 15, 0.3);
  }

  /* Celda con dato ya capturado: también clicable (a /peso, /hoy o
     /ejercicio según la columna), pero sin el guion punteado de .vacio —
     nada resalta hasta que pasas el mouse, para no perder el aspecto plano
     tipo Excel. Mantiene el color heredado (incl. superávit/déficit de
     .col-total) tanto en reposo como en hover, el subrayado es la única
     señal de "esto es un link". */
  .celda-link {
    color: inherit;
    text-decoration: none;
    cursor: pointer;
  }

  .celda-link:hover {
    text-decoration: underline;
  }

  /* "Pasar a otro día": en el hueco a la izquierda de la cifra, fuera del flujo
     para no ensanchar la columna (la tabla cabe justa). Tenue en reposo, para
     no llenar la tabla de iconos; se enciende al pasar por el renglón. */
  .col-comidas {
    position: relative;
  }

  .mover-btn {
    position: absolute;
    left: 0.35rem;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--ink);
    opacity: 0.35;
    cursor: pointer;
    transition: opacity 0.15s ease, background 0.15s ease;
  }

  tr:hover .mover-btn,
  .mover-btn:focus-visible {
    opacity: 1;
  }

  .mover-btn:hover {
    background: var(--volt);
  }

  .mover-btn:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }

  /* Mismo breakpoint que Sidebar/TopNav/layout. Abajo de 768px la tabla
     tiene que meter seis columnas en ~390px, así que: fecha en d/m,
     encabezados sin unidad — el "(kcal)" se repetía en cuatro de las seis y
     la línea de arriba ya explica que todo son calorías — y celdas con la
     mitad del padding horizontal. */
  @media (max-width: 768px) {
    .completo {
      display: none;
    }

    .compacto {
      display: inline;
    }

    /* Aquí la columna mide lo que su cifra y al lado no cabe el icono: va
       DEBAJO, del ancho de la celda para que el dedo le atine. Sin renglón que
       iluminar al pasar el mouse, se deja más marcado. */
    .col-comidas .celda-link {
      display: block;
    }

    .col-comidas:has(.mover-btn) {
      padding-bottom: 0;
    }

    .mover-btn {
      position: static;
      transform: none;
      width: 100%;
      justify-content: flex-end;
      opacity: 0.7;
    }

    /* El cambio de peso va APILADO bajo la cifra, como el día sobre la fecha:
       en línea, las dos columnas de peso pedían ~60px de más y la tabla se
       salía de la pantalla. */
    .delta-peso,
    .delta-igual {
      display: block;
      margin: 0.1rem 0 0;
    }

    .delta-peso {
      font-size: 0.5rem;
    }

    .delta-cifra,
    .delta-igual {
      font-size: 0.64rem;
      line-height: 1;
    }

    .tabla-registro th,
    .tabla-registro td {
      padding: 0.5rem 0.25rem;
    }

    /* Las cifras de un renglón, a la misma altura aunque unas lleven algo
       debajo (el cambio de peso, el icono de pasar comidas). */
    .tabla-registro td {
      vertical-align: top;
    }

    /* Con seis columnas, el ancho real disponible en un iPhone (~322px, ya
       descontando main + .work-scroll + el padding de la tarjeta) no alcanza
       ni con los encabezados cortos y el padding apretado. Bajar un punto la
       tipografía es lo que falta para que quepan las seis sin quitar
       ninguna. */
    .tabla-registro {
      font-size: 0.75rem;
    }

    .tabla-registro thead th {
      font-size: 0.62rem;
      letter-spacing: 0.02em;
    }

    /* El día de la semana va APILADO sobre la fecha (chiquito arriba, como en
       un calendario) y no en línea. La tabla ya viene al ras del ancho
       disponible en un iPhone; en línea costaba ~23px de ancho mínimo (la hacía
       desbordar y, para ahorrar espacio, el día quedaba pegado al número:
       "Mié21/10"). Apilado no gasta nada de ancho. Para que tampoco gaste alto,
       la celda de fecha cede relleno vertical: las dos líneas caben en los
       mismos 33px que ya medía el renglón. */
    .tabla-registro td.col-fecha {
      padding-top: 0.32rem;
      padding-bottom: 0.32rem;
      line-height: 1.05;
    }

    /* display:flex (de bloque), no inline-flex: este último queda dentro de una
       línea de texto y le suma su alto de línea al renglón. */
    .col-fecha .compacto {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
    }

    .dia-sem {
      font-size: 0.56rem;
      line-height: 1;
    }
  }

  /* Teléfonos: las líneas entre columnas ya separan las cifras, así que el
     relleno lateral puede ser mínimo. Aguanta un mes de cifras largas
     ("2,345.5", "112.9") sin que la tabla se salga de la pantalla. */
  @media (max-width: 430px) {
    .tabla-registro th,
    .tabla-registro td {
      padding-left: 0.14rem;
      padding-right: 0.14rem;
    }

    .tabla-registro thead th {
      letter-spacing: 0;
    }
  }

  @media (max-width: 380px) {
    .tabla-registro {
      font-size: 0.7rem;
    }

    .tabla-registro thead th {
      font-size: 0.55rem;
    }
  }

  .error {
    background: rgba(220, 38, 38, 0.1);
    border: 1px solid rgba(220, 38, 38, 0.35);
    color: #991b1b;
    border-radius: 10px;
    padding: 0.6rem 0.85rem;
    font-size: 0.88rem;
  }
</style>
