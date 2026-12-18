<script lang="ts">
  // Lista de comidas guardadas (GET /comidas de nutricion_api): cada comida
  // con al menos un consumo, con sus consumos anidados, ordenadas por fecha
  // (día más reciente primero) y dentro del día por su secuencia. El total
  // por comida se suma aquí en el cliente.
  //
  // Reusado por dos rutas: /hoy (soloHoy=true → solo las del día en turno,
  // en zona de CDMX, misma con la que el back sella la fecha) y /calendario
  // (fechaFiltro=<día elegido> → solo las de ese día). El picker de fecha por
  // tarjeta se oculta solo en /hoy (que siempre es hoy); en /calendario sigue
  // disponible para poder corregir una comida que se registró en el día
  // equivocado. Los botones de crear (Desayuno/Colación/Comida/Cena) también
  // se comparten (snippet botonesCrear): en /hoy siempre visibles, en
  // /calendario solo cuando el día elegido está vacío — ahí crean la comida
  // con fecha=fechaFiltro en vez de la de hoy.
  //
  // "Editar" un consumo = reabrir su MISMA conversación de IA (mismo
  // conversation_id), precargada con el resultado ya guardado, para seguir
  // chateando y corregirlo. Al guardar de nuevo, el back hace upsert por
  // conversation_id, así que ACTUALIZA esa fila en vez de crear una nueva.
  import { tick } from 'svelte';
  import { env } from '$env/dynamic/public';
  import ChatKilocalculator from '$lib/ChatKilocalculator.svelte';
  import MoverComidas from '$lib/MoverComidas.svelte';
  import MuyFrecuenteModal from '$lib/MuyFrecuenteModal.svelte';
  import { slotsDesde, SLOTS_MUY_FRECUENTES, type MuyFrecuente } from '$lib/muyFrecuentes';

  let {
    soloHoy = false,
    fechaFiltro = null
  }: { soloHoy?: boolean; fechaFiltro?: string | null } = $props();

  const API_URL = env.PUBLIC_API_URL ?? '/api';

  type Consumo = {
    id: number;
    conversation_id: string;
    platillo: string | null;
    kilocalorias: number | null;
    proteinas: number | null;
    carbohidratos: number | null;
    grasas: number | null;
  };
  type Comida = {
    id: number;
    tipo: string;
    fecha: string;
    orden: number;
    created_at: string;
    consumos: Consumo[];
  };
  // Métricas genéricas que manda el Atajo de iOS (calorías quemadas, peso,
  // lo que se agregue después) — una fila por (fecha, tipo).
  type MetricaIos = { fecha: string; tipo: string; valor: number; fuente: string };
  // Bitácora manual de ejercicio (/ejercicio): varias entradas por día.
  type EjercicioEntrada = { fecha: string; kilocalorias: number };

  // "Colación 1"/"Colación 2" comparten tipo "colacion"; el índice acá se manda
  // como `orden` (0..4) para poder ubicarlas en la secuencia real del día.
  const TIPOS = [
    { label: 'Desayuno', tipo: 'desayuno' },
    { label: 'Colación 1', tipo: 'colacion' },
    { label: 'Comida', tipo: 'comida' },
    { label: 'Colación 2', tipo: 'colacion' },
    { label: 'Cena', tipo: 'cena' }
  ] as const;

  const TIPO_LABEL: Record<string, string> = {
    desayuno: 'Desayuno',
    colacion: 'Colación',
    comida: 'Comida',
    cena: 'Cena'
  };

  // Etiqueta a mostrar: las dos colaciones se distinguen por su orden (1 vs 3).
  function etiqueta(c: Comida): string {
    if (c.tipo === 'colacion') return c.orden <= 1 ? 'Colación 1' : 'Colación 2';
    return TIPO_LABEL[c.tipo] ?? c.tipo;
  }

  // Fecha de hoy en CDMX como "YYYY-MM-DD" (en-CA formatea ISO), para comparar
  // 1:1 con comida.fecha, que el back guarda en esa misma zona y formato.
  const hoyISO = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

  // "Hoy es: Martes, 21 de julio de 2026" para el encabezado de /hoy.
  const hoyLargoRaw = new Date().toLocaleDateString('es-MX', {
    timeZone: 'America/Mexico_City',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });
  const hoyLargo = hoyLargoRaw.charAt(0).toUpperCase() + hoyLargoRaw.slice(1);

  let comidas = $state<Comida[]>([]);
  let metricasIos = $state<MetricaIos[]>([]);
  let ejerciciosManual = $state<EjercicioEntrada[]>([]);
  let cargando = $state(true);
  let error = $state<string | null>(null);
  // Error transitorio de una acción (cambiar fecha, eliminar, crear), SEPARADO
  // del error de carga: se muestra aditivamente (sin ocultar la lista) — el de
  // carga sí es sustitutivo porque en ese caso no hay tarjetas que mostrar.
  let errorAccion = $state<string | null>(null);
  let creando = $state<string | null>(null);
  // Solo una tarjeta expandida a la vez. Si editandoConsumo es null, el panel
  // abre en modo "agregar nuevo"; si no, reabre esa conversación puntual.
  let expandedId = $state<number | null>(null);
  let editandoConsumo = $state<Consumo | null>(null);
  // Acordeón: TODAS las tarjetas arrancan replegadas (solo header + fecha)
  // desde que se abre la página, no solo al activar una — la única que nunca
  // se repliega es la comida activa (con la que estás trabajando ahora
  // mismo). colapsoManual guarda overrides explícitos del chevron (persisten
  // aunque cambies de comida activa — "quiero ver esta aunque no sea con la
  // que trabajo" es una decisión que se respeta).
  let colapsoManual = $state<Record<number, boolean>>({});

  // Referencia al nodo de cada tarjeta (se llenan con bind:this en el #each),
  // para poder brincar a la que se acaba de activar.
  let cardEls = $state<Record<number, HTMLDivElement | null>>({});

  // Los botones de tipo viven arriba del fold y el chat aparece más abajo,
  // fuera de pantalla: activar una comida se sentía como que el tap no hizo
  // nada y había que scrollear a ciegas a buscarlo. Antes esto solo corría en
  // mobile (se asumía que en desktop botones y chat cabían juntos), pero con
  // varias comidas ya capturadas la tarjeta también queda fuera de vista en
  // desktop -- así que ahora siempre brinca, sin importar el ancho; si ya
  // está a la vista, scrollIntoView no mueve nada.
  async function brincarAlChat(comidaId: number) {
    if (typeof window === 'undefined') return;
    // El panel del chat se monta en el render que dispara este cambio de
    // estado, así que sin tick() la tarjeta todavía mide lo que medía
    // replegada y el scroll queda corto.
    await tick();
    cardEls[comidaId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function estaColapsada(comidaId: number): boolean {
    if (comidaId === expandedId) return false;
    if (comidaId in colapsoManual) return colapsoManual[comidaId];
    return true;
  }

  function toggleColapso(comidaId: number) {
    colapsoManual = { ...colapsoManual, [comidaId]: !estaColapsada(comidaId) };
  }
  // Eliminar consumo: confirmación inline (id del consumo pendiente) para no
  // borrar por accidente; el id "en vuelo" mientras corre el DELETE.
  let confirmandoEliminar = $state<number | null>(null);
  let eliminandoId = $state<number | null>(null);
  // Borrar la comida COMPLETA (ícono de bote del header de la tarjeta):
  // mismo patrón de confirmación inline, pero con su propio estado — es una
  // acción distinta a borrar un solo consumo.
  let confirmandoEliminarComida = $state<number | null>(null);
  let eliminandoComidaId = $state<number | null>(null);

  // Guardar un consumo YA guardado como favorito (POST directo a /favoritos,
  // sin pasar por el chat) — para el caso "esto que ya comí antes lo quiero
  // recordar", distinto del ☆ que ya existe en ChatKilocalculator justo
  // después de calcularlo con la IA.
  let guardandoFavoritoId = $state<number | null>(null);
  let favoritoGuardadoIds = $state<Set<number>>(new Set());

  async function guardarConsumoComoFavorito(x: Consumo) {
    if (guardandoFavoritoId !== null || favoritoGuardadoIds.has(x.id) || !x.platillo) return;
    guardandoFavoritoId = x.id;
    errorAccion = null;
    try {
      const res = await fetch(`${API_URL}/favoritos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombre: x.platillo,
          kilocalorias: x.kilocalorias,
          proteinas: x.proteinas,
          carbohidratos: x.carbohidratos,
          grasas: x.grasas
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      favoritoGuardadoIds = new Set(favoritoGuardadoIds).add(x.id);
    } catch {
      errorAccion = 'No se pudo guardar como frecuente.';
    } finally {
      guardandoFavoritoId = null;
    }
  }

  // En /hoy: solo las del día, ordenadas por secuencia (orden) — importante
  // porque las recién creadas se agregan al final del array local. En
  // /calendario: solo las del día elegido, mismo orden por secuencia.
  const comidasVisibles = $derived(
    soloHoy
      ? comidas.filter((c) => c.fecha === hoyISO).slice().sort((a, b) => a.orden - b.orden)
      : fechaFiltro
        ? comidas.filter((c) => c.fecha === fechaFiltro).slice().sort((a, b) => a.orden - b.orden)
        : comidas
  );

  // Para la palomita en los botones de crear: ¿ya hay algo capturado en esa
  // posición (tipo+orden, para distinguir Colación 1 de Colación 2) del día
  // en turno? Cascarones sin consumo (chat abierto pero nada guardado) no
  // cuentan — "capturado" es que ya tenga al menos un consumo real.
  function tieneCaptura(tipo: string, orden: number): boolean {
    return comidasVisibles.some((c) => c.tipo === tipo && c.orden === orden && c.consumos.length > 0);
  }

  // Comida con la que se está trabajando ahora mismo (chat abierto, ya sea
  // agregando un consumo nuevo o reeditando uno existente) — expandedId es la
  // misma fuente de verdad para ambos casos. Se usa para enmarcar su botón.
  const comidaActiva = $derived(comidasVisibles.find((c) => c.id === expandedId) ?? null);
  function esActivo(tipo: string, orden: number): boolean {
    return comidaActiva !== null && comidaActiva.tipo === tipo && comidaActiva.orden === orden;
  }

  // Total del día: solo tiene sentido cuando comidasVisibles ya está acotado
  // a UN solo día (soloHoy o fechaFiltro) — sumar varios días mezclados sería
  // engañoso.
  const mostrarTotalDia = $derived(soloHoy || fechaFiltro !== null);

  const totalDia = $derived({
    kcal: comidasVisibles.reduce((acc, c) => acc + totalKcal(c), 0),
    prot: comidasVisibles.reduce((acc, c) => acc + totalMacro(c, 'proteinas'), 0),
    carb: comidasVisibles.reduce((acc, c) => acc + totalMacro(c, 'carbohidratos'), 0),
    grasa: comidasVisibles.reduce((acc, c) => acc + totalMacro(c, 'grasas'), 0)
  });

  // Métricas de iOS (Atajo → Salud): calorías quemadas y peso, y lo que se
  // agregue después. Best-effort y separado de `comidas`: si este fetch
  // falla, simplemente no se muestran, sin tumbar el resto de la página.
  const diaActual = $derived(soloHoy ? hoyISO : fechaFiltro);
  function metricaDelDia(tipo: string) {
    return diaActual ? metricasIos.find((m) => m.fecha === diaActual && m.tipo === tipo) : undefined;
  }
  const filaQuemadasDia = $derived(metricaDelDia('calorias_quemadas'));
  const filaPesoDia = $derived(metricaDelDia('peso'));

  // Kcal basales del día (Mifflin-St Jeor), para el chip de "% del basal"
  // junto al total -- misma fórmula que /registro-diario. null si falta
  // perfil o el peso de ESE día (no hay con qué calcular).
  const kcalBasalDia = $derived.by(() => {
    if (!perfil || !diaActual || filaPesoDia == null) return null;
    const edad = calcularEdad(perfil.fecha_nacimiento, diaActual);
    const base = 10 * filaPesoDia.valor + 6.25 * perfil.estatura_cm - 5 * edad;
    return perfil.sexo === 'hombre' ? base + 5 : base - 161;
  });

  // "kcal quemadas" del día = Atajo de iOS (metricas-ios) + bitácora manual
  // (ejercicios) sumadas. hayQuemadasDia distingue "0 kcal capturadas" de
  // "nada capturado" para no mostrar el chip cuando no hay ningún dato.
  const kcalQuemadasManualDia = $derived(
    diaActual
      ? ejerciciosManual.filter((e) => e.fecha === diaActual).reduce((acc, e) => acc + e.kilocalorias, 0)
      : 0
  );
  const hayQuemadasDia = $derived(filaQuemadasDia !== undefined || kcalQuemadasManualDia > 0);
  const kcalQuemadasDia = $derived((filaQuemadasDia?.valor ?? 0) + kcalQuemadasManualDia);

  // Lo que TE QUEDA para comer hoy, para los chips junto al peso: el mismo
  // dato que el chip morado del total pero al revés (cuánto falta, no cuánto
  // llevas). El ejercicio SUMA al presupuesto: si quemaste 300 kcal, tienes
  // 300 kcal más de margen -- por eso el porcentaje se mide contra
  // basal + quemadas, no contra el basal a secas. Negativo cuando ya te
  // pasaste: ahí se muestra 0 y el sobrante vive en el title.
  const basalRestante = $derived.by(() => {
    if (kcalBasalDia == null || kcalBasalDia <= 0) return null;
    const presupuesto = kcalBasalDia + kcalQuemadasDia;
    const kcal = presupuesto - totalDia.kcal;
    return { kcal, presupuesto, pct: (kcal / presupuesto) * 100, conEjercicio: kcalQuemadasDia > 0 };
  });

  // Título del encabezado: la fecha ya no se embebe aquí (va en la línea
  // "Editando: X" de abajo, junto al peso) -- mismo patrón que Ejercicio.
  const titulo = $derived(soloHoy ? 'Comidas de hoy' : 'Comidas guardadas');

  function formatoFechaLarga(fecha: string) {
    const [y, m, d] = fecha.split('-').map(Number);
    const raw = new Date(y, m - 1, d).toLocaleDateString('es-MX', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString('es-MX');

  // Crear una comida (botones de /hoy, y de /calendario cuando el día elegido
  // está vacío). POST /comidas la crea con fecha de hoy por default, o con
  // fechaFiltro si venimos de /calendario (para poder llenar un día pasado,
  // no solo hoy). Se agrega al listado local vacía (sin consumos) para poder
  // abrir el chat y registrar el primero. Si nunca se le agrega un consumo,
  // al recargar desaparece (GET /comidas solo trae comidas con al menos un
  // consumo).
  async function crearComida(label: string, tipo: string, orden: number) {
    if (creando) return;
    creando = label;
    errorAccion = null;
    try {
      // "Hoy" se recalcula AQUÍ, al momento del clic, en vez de reusar el
      // hoyISO de arriba (fijo desde que se montó el componente): si dejas la
      // pestaña de /calendario abierta cruzando medianoche CDMX sin recargar,
      // fechaFiltro puede seguir apuntando al día que ERA hoy cuando lo
      // elegiste. Solo mandamos `fecha` explícita si el día elegido es
      // realmente distinto al de hoy en este instante; si coincide, se omite
      // y el back decide con su propio reloj (mismo comportamiento seguro que
      // ya tenía /hoy, que nunca manda fecha).
      const hoyAhora = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
      const fecha = fechaFiltro && fechaFiltro !== hoyAhora ? fechaFiltro : null;
      const res = await fetch(`${API_URL}/comidas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo, orden, fecha })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      comidas = [...comidas, { ...data, consumos: [] }];
      // Recién creada no tiene nada que registrar todavía: abre el chat de
      // una vez en vez de dejar al usuario un clic extra en "+ Agregar consumo".
      expandedId = data.id;
      editandoConsumo = null;
      brincarAlChat(data.id);
    } catch (e) {
      errorAccion =
        e instanceof TypeError
          ? `No se pudo conectar con la API en ${API_URL}.`
          : e instanceof Error
            ? e.message
            : String(e);
    } finally {
      creando = null;
    }
  }

  // Fecha corta legible: "20 jul 2026". El input date nativo solo sabe mostrar
  // dd/mm/yyyy, así que se muestra este texto encima y el input queda
  // transparente pero tappable debajo (ver .fecha-input en CSS). Corta (no
  // formato largo con día de la semana) para que quepa junto a los totales
  // en la misma línea sin necesitar deslizar en pantallas angostas.
  function formatoFecha(fecha: string) {
    const [y, m, d] = fecha.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('es-MX', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  }

  // Sin año: para la píldora compacta de la fila colapsada, donde cada pixel
  // ya cuenta junto al label + 4 chips — la tarjeta expandida sigue
  // mostrando el año completo (formatoFecha arriba).
  function formatoFechaCorta(fecha: string) {
    const [y, m, d] = fecha.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('es-MX', {
      day: 'numeric',
      month: 'short'
    });
  }

  // Cambia la fecha de una comida (input de calendario). Optimista con
  // rollback si el PATCH falla. En /hoy, cambiar la fecha a otro día saca la
  // tarjeta de la vista (comidasVisibles se recomputa) — comportamiento
  // correcto: ya no es del día en turno.
  async function cambiarFecha(id: number, nuevaFecha: string, inputEl?: HTMLInputElement) {
    errorAccion = null;
    const anterior = comidas.find((c) => c.id === id)?.fecha;
    // Fecha vacía (p.ej. el botón "limpiar" del input nativo en desktop): no
    // hacemos PATCH (una comida siempre tiene fecha) y repintamos el input a la
    // fecha real — si no, quedaría en blanco desincronizado del modelo (el
    // binding es unidireccional y no vuelve a pintar un valor sin cambio).
    if (!nuevaFecha) {
      if (inputEl && anterior) inputEl.value = anterior;
      return;
    }
    comidas = comidas.map((c) => (c.id === id ? { ...c, fecha: nuevaFecha } : c));
    try {
      const res = await fetch(`${API_URL}/comidas/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fecha: nuevaFecha })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      // Rollback SOLO si la fila sigue en el valor que este llamado escribió;
      // si un cambio posterior ya la movió a otra fecha (guardada bien), no lo
      // pisamos con el rollback de un PATCH viejo y fallido.
      let revertido = false;
      comidas = comidas.map((c) => {
        if (c.id === id && c.fecha === nuevaFecha) {
          revertido = true;
          return { ...c, fecha: anterior ?? c.fecha };
        }
        return c;
      });
      if (revertido) errorAccion = 'No se pudo actualizar la fecha.';
    }
  }

  // "Pasar a otro día" (varias comidas de un jalón, también desde hoy).
  let moverComidas = $state<MoverComidas | null>(null);

  async function recargarComidas() {
    try {
      const res = await fetch(`${API_URL}/comidas`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const nuevas = (await res.json()) as Comida[];
      // La API omite las comidas sin consumos: se conservan las que ya estaban
      // vacías aquí (recién creadas, con el chat abierto a medias).
      comidas = [...nuevas, ...comidas.filter((c) => c.consumos.length === 0 && !nuevas.some((n) => n.id === c.id))];
      if (editandoConsumo && !comidas.some((c) => c.id === expandedId && c.consumos.some((x) => x.id === editandoConsumo?.id))) {
        editandoConsumo = null;
        expandedId = null;
      }
    } catch {
      errorAccion = 'Las comidas sí se pasaron, pero no se pudo actualizar la lista. Recarga la página.';
    }
  }

  function totalKcal(c: Comida) {
    return c.consumos.reduce((acc, x) => acc + (x.kilocalorias ?? 0), 0);
  }

  function totalMacro(c: Comida, campo: 'proteinas' | 'carbohidratos' | 'grasas') {
    return c.consumos.reduce((acc, x) => acc + (x[campo] ?? 0), 0);
  }

  // Resumen MUY recortado (solo el nombre, sin macros) de lo que ya se
  // guardó en esta misma comida, para que al agregar un consumo nuevo el
  // usuario pueda aludir a uno anterior ("del tamaño de las gotitas de
  // chocolate") sin repetir la descripción completa. Los últimos 10 bastan
  // — no tiene caso arrastrar una comida con decenas de consumos.
  function resumenHermanos(c: Comida): string | null {
    const nombres = c.consumos
      .filter((x) => x.platillo)
      .slice(-10)
      .map((x) => `- ${x.platillo}`);
    return nombres.length > 0 ? nombres.join('\n') : null;
  }

  // Tras guardar un consumo la comida se queda abierta con un chat NUEVO para
  // el siguiente: `versionChat` lo vuelve a montar desde cero (ver el #key) y
  // `enfocarChatDe` le pide poner el cursor en el campo. Cualquier otra forma
  // de abrir o cambiar de comida apaga eso último.
  let versionChat = $state(0);
  let enfocarChatDe = $state<number | null>(null);

  function toggleExpand(id: number) {
    enfocarChatDe = null;
    if (expandedId === id && !editandoConsumo) {
      expandedId = null;
    } else {
      expandedId = id;
    }
    editandoConsumo = null;
  }

  // Click en el botón de una pestaña (Desayuno/Colación 1/…): si ya existe
  // una comida en esa posición (tipo+orden) del día en turno —capturada o un
  // cascarón vacío de esta misma sesión— solo se expande esa, nunca se crea
  // otra. Evita tarjetas duplicadas en ceros por reapretar un botón que ya
  // tenía comida.
  function alClickTipo(label: string, tipo: string, orden: number) {
    const existente = comidasVisibles.find((c) => c.tipo === tipo && c.orden === orden);
    if (existente) {
      toggleExpand(existente.id);
      // Solo al abrir: si el tap la replegó, brincar ahí sería desconcertante.
      if (expandedId === existente.id) brincarAlChat(existente.id);
    } else {
      crearComida(label, tipo, orden);
    }
  }

  // Atajo del "+" junto al chevron en una tarjeta replegada: abre directo el
  // panel de "agregar consumo" sin pasar por el paso intermedio de desplegar
  // el acordeón primero. Solo se muestra colapsada, así que siempre entra al
  // branch "expandir" de toggleExpand.
  function agregarConsumoRapido(comidaId: number) {
    toggleExpand(comidaId);
    brincarAlChat(comidaId);
  }

  function editarViaIA(comidaId: number, x: Consumo) {
    enfocarChatDe = null;
    // Empezar a editar cancela una confirmación de borrado pendiente.
    confirmandoEliminar = null;
    if (expandedId === comidaId && editandoConsumo?.id === x.id) {
      expandedId = null;
      editandoConsumo = null;
    } else {
      expandedId = comidaId;
      editandoConsumo = x;
    }
  }

  // Elimina un consumo (DELETE /consumos/{id}). Si era el último de su comida,
  // la comida queda vacía y desaparece del listado (igual que en el back).
  async function eliminarConsumo(comidaId: number, consumoId: number) {
    if (eliminandoId !== null) return;
    eliminandoId = consumoId;
    errorAccion = null;
    try {
      const res = await fetch(`${API_URL}/consumos/${consumoId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      comidas = comidas
        .map((c) =>
          c.id === comidaId
            ? { ...c, consumos: c.consumos.filter((x) => x.id !== consumoId) }
            : c
        )
        // Solo quita ESTA comida si quedó vacía; no borra otras comidas vacías
        // que estén en progreso (recién creadas en /hoy, aún sin consumo).
        .filter((c) => c.id !== comidaId || c.consumos.length > 0);
      // Si el consumo borrado estaba abierto en edición, cerrar ese panel.
      if (editandoConsumo?.id === consumoId) {
        editandoConsumo = null;
        expandedId = null;
      }
      confirmandoEliminar = null;
    } catch {
      errorAccion = 'No se pudo eliminar el consumo.';
    } finally {
      eliminandoId = null;
    }
  }

  // Elimina una comida COMPLETA (DELETE /comidas/{id}): borra la fila y todos
  // sus consumos de un jalón (ícono de bote del header, no el de cada consumo).
  async function eliminarComida(comidaId: number) {
    if (eliminandoComidaId !== null) return;
    eliminandoComidaId = comidaId;
    errorAccion = null;
    try {
      const res = await fetch(`${API_URL}/comidas/${comidaId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      comidas = comidas.filter((c) => c.id !== comidaId);
      if (expandedId === comidaId) {
        expandedId = null;
        editandoConsumo = null;
      }
      confirmandoEliminarComida = null;
    } catch {
      errorAccion = 'No se pudo eliminar la comida.';
    } finally {
      eliminandoComidaId = null;
    }
  }

  // Al guardar desde el chat embebido (agregar nuevo O reabrir uno existente):
  // si el id ya estaba en la lista, lo reemplaza (fue una edición); si no,
  // lo agrega. El conversation_id se conserva del original para poder
  // reabrirlo de nuevo después.
  // La comida NO se cierra (pedido del usuario: casi siempre se le agrega otro
  // consumo enseguida). Opciones, ver onGuardado en ChatKilocalculator:
  // mantenerAbierto = el chat se queda como está; cerrar = "No comí nada".
  function onConsumoGuardado(
    comidaId: number,
    resultado: Omit<Consumo, 'conversation_id'> & { conversation_id?: string },
    opciones?: { mantenerAbierto?: boolean; cerrar?: boolean }
  ) {
    comidas = comidas.map((c) => {
      if (c.id !== comidaId) return c;
      const existente = c.consumos.find((x) => x.id === resultado.id);
      // La conversación que trae el guardado manda: un consumo recién agregado
      // no tiene otra, y sin ella "Editar con el asistente" (antes de recargar)
      // abría una conversación nueva y guardaba un consumo duplicado.
      const actualizado: Consumo = {
        ...resultado,
        conversation_id:
          resultado.conversation_id || existente?.conversation_id || editandoConsumo?.conversation_id || ''
      };
      const consumos = existente
        ? c.consumos.map((x) => (x.id === resultado.id ? actualizado : x))
        : [...c.consumos, actualizado];
      return { ...c, consumos };
    });
    if (opciones?.mantenerAbierto) return;
    editandoConsumo = null;
    if (opciones?.cerrar) {
      expandedId = null;
      return;
    }
    // Guardado desde la IA (nuevo o edición): sigue abierta, con un chat en
    // blanco y el cursor listo para el siguiente consumo.
    expandedId = comidaId;
    enfocarChatDe = comidaId;
    versionChat++;
  }

  $effect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/comidas`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        comidas = (await res.json()) as Comida[];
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

  $effect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/metricas-ios`);
        if (res.ok) metricasIos = (await res.json()) as MetricaIos[];
      } catch {
        // Best-effort: si falla, simplemente no se muestran quemadas/peso.
      }
    })();
  });

  $effect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/ejercicios`);
        if (res.ok) ejerciciosManual = (await res.json()) as EjercicioEntrada[];
      } catch {
        // Best-effort: si falla, simplemente no se suma la bitácora manual.
      }
    })();
  });

  // Perfil (fecha de nacimiento/estatura/sexo), para el chip de "% del
  // basal" del Total del día -- mismo fetch y fórmula (Mifflin-St Jeor) que
  // /registro-diario. Singleton, no depende del día en pantalla.
  type Perfil = { fecha_nacimiento: string; estatura_cm: number; sexo: 'hombre' | 'mujer' };
  let perfil = $state<Perfil | null>(null);

  // "Muy frecuentes": 4 tarjetas fijas por usuario. Las posiciones arrancan
  // vacías y se llenan con GET /muy-frecuentes; vive aquí (y no en el chat)
  // porque el modal de creación también es de este componente: así hay UN solo
  // dueño del estado y la tarjeta se actualiza sola al guardar. Best-effort:
  // si el fetch falla, simplemente se ven vacías.
  let muyFrecuentes = $state<(MuyFrecuente | null)[]>(slotsDesde([]));
  // Slot cuyo modal de creación está abierto (null = cerrado).
  let slotModalMuyFrecuente = $state<number | null>(null);

  $effect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/muy-frecuentes`);
        if (res.ok) muyFrecuentes = slotsDesde((await res.json()) as MuyFrecuente[]);
      } catch {
        // Best-effort: ver arriba.
      }
    })();
  });

  function onMuyFrecuenteGuardado(mf: MuyFrecuente) {
    if (mf.slot >= 0 && mf.slot < SLOTS_MUY_FRECUENTES) {
      muyFrecuentes = muyFrecuentes.map((actual, i) => (i === mf.slot ? mf : actual));
    }
    // Solo cierra SU modal: si mientras viajaba el PUT se abrió el de otra
    // tarjeta, la respuesta tardía no debe cerrárselo.
    if (slotModalMuyFrecuente === mf.slot) slotModalMuyFrecuente = null;
  }

  $effect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_URL}/perfil`);
        perfil = res.ok ? ((await res.json()) as Perfil | null) : null;
      } catch {
        // Best-effort: si falla, simplemente no se muestra el chip de % basal.
      }
    })();
  });

  // Edad AL DÍA en turno (no la de hoy) -- misma que calcularEdad en
  // /registro-diario.
  function calcularEdad(fechaNacimiento: string, enFecha: string): number {
    const [an, mn, dn] = fechaNacimiento.split('-').map(Number);
    const [af, mf, df] = enFecha.split('-').map(Number);
    let edad = af - an;
    if (mf < mn || (mf === mn && df < dn)) edad--;
    return edad;
  }
</script>

{#snippet botonesCrear()}
  <div class="botones">
    {#each TIPOS as t, i (t.label)}
      <button
        type="button"
        class="tipo-btn"
        class:activo={esActivo(t.tipo, i)}
        onclick={() => alClickTipo(t.label, t.tipo, i)}
        disabled={creando !== null}
      >
        {creando === t.label ? '…' : t.label}
        {#if tieneCaptura(t.tipo, i)}
          <span class="tipo-check" aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          </span>
        {/if}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet fechaPicker(c: Comida, compacto = false)}
  <div class="fecha-picker" class:compacta={compacto}>
    {#if !compacto}
      <svg
        class="fecha-icon"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M16 2v4M8 2v4M3 10h18" />
      </svg>
    {/if}
    <span class="fecha-larga">{compacto ? formatoFechaCorta(c.fecha) : formatoFecha(c.fecha)}</span>
    <!-- Input REAL transparente que cubre toda la píldora: un tap directo
         abre el picker nativo (lo confiable en mobile). showPicker() es
         solo refuerzo para desktop; si falla, el tap igual funciona. -->
    <input
      type="date"
      class="fecha-input"
      aria-label="Cambiar fecha de esta comida"
      value={c.fecha}
      onclick={(e) => {
        try {
          (e.currentTarget as HTMLInputElement).showPicker?.();
        } catch {
          /* mobile: el tap ya abrió el picker; showPicker puede lanzar */
        }
      }}
      onchange={(e) => cambiarFecha(c.id, e.currentTarget.value, e.currentTarget as HTMLInputElement)}
    />
  </div>
{/snippet}

{#snippet icoProt()}
  <svg class="macro-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M7 12h10" />
    <rect x="2.5" y="8" width="4" height="8" rx="1.3" fill="currentColor" stroke="none" />
    <rect x="17.5" y="8" width="4" height="8" rx="1.3" fill="currentColor" stroke="none" />
  </svg>
{/snippet}

{#snippet icoCarb()}
  <svg class="macro-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 4v16" />
    <path d="M12 8.5 8 6M12 8.5l4-2.5" />
    <path d="M12 14 8 11.5M12 14l4-2.5" />
  </svg>
{/snippet}

{#snippet icoGrasa()}
  <svg class="macro-ico" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
    <path d="M12 3c-3.5 4.5-6 7.5-6 11a6 6 0 0 0 12 0c0-3.5-2.5-6.5-6-11Z" />
  </svg>
{/snippet}

<section class="listado">
  <h1>{titulo}</h1>

  {#if errorAccion}
    <div class="error">⚠️ {errorAccion}</div>
  {/if}

  {#if (soloHoy || fechaFiltro) && !cargando && !error}
    <!-- Los botones para crear comidas están SIEMPRE (no solo cuando el día
         está vacío), para poder agregar una 2ª/3ª comida al mismo día — tanto
         en /hoy como en /calendario (ahí crean en fechaFiltro, no en hoy). -->
    {#if soloHoy || fechaFiltro}
      <div class="hoy-fila">
        {#if soloHoy}
          <p class="hoy">Hoy es: <strong>{hoyLargo}</strong></p>
        {:else if fechaFiltro}
          <p class="hoy">Editando: <strong>{formatoFechaLarga(fechaFiltro)}</strong></p>
        {/if}
        {#if filaPesoDia || basalRestante}
          <p class="peso-dia">
            {#if filaPesoDia}Peso: <strong>{fmt(filaPesoDia.valor)} kg</strong>{/if}
            {#if basalRestante}
              {@const desglose = basalRestante.conEjercicio
                ? `Basal ${fmt(kcalBasalDia ?? 0)} + ${fmt(kcalQuemadasDia)} quemadas − ${fmt(totalDia.kcal)} consumidas`
                : `Basal ${fmt(kcalBasalDia ?? 0)} − ${fmt(totalDia.kcal)} consumidas`}
              <span
                class="basal-restante"
                class:excedido={basalRestante.kcal < 0}
                title={basalRestante.kcal < 0
                  ? `Ya te pasaste por ${fmt(-basalRestante.kcal)} kcal. ${desglose}`
                  : `${desglose}`}
              >
                {basalRestante.kcal < 0 ? '0' : fmt(basalRestante.pct)}%
                {basalRestante.conEjercicio ? 'libre' : 'basal libre'}
              </span>
              <span
                class="kcal-libres"
                class:excedido={basalRestante.kcal < 0}
                title={basalRestante.kcal < 0
                  ? `Ya no te quedan kcal: te pasaste por ${fmt(-basalRestante.kcal)}. ${desglose}`
                  : `${desglose}`}
              >
                {basalRestante.kcal < 0 ? '0' : fmt(basalRestante.kcal)} kcal libres
              </span>
            {/if}
          </p>
        {/if}
      </div>
    {/if}
    {@render botonesCrear()}
  {/if}

  {#if mostrarTotalDia && !cargando && !error && comidasVisibles.length > 0}
    <div class="total-dia">
      <span class="total-dia-label">Total del día</span>
      <div class="total-dia-scroll">
        <span class="total-big kcal">{fmt(totalDia.kcal)} kcal</span>
        {#if kcalBasalDia != null && kcalBasalDia > 0}
          <span class="total-big basal" title="Porcentaje del metabolismo basal del día ({fmt(kcalBasalDia)} kcal)">
            {fmt((totalDia.kcal / kcalBasalDia) * 100)}% basal
          </span>
        {/if}
        <span class="total-big macro">{@render icoProt()}{fmt(totalDia.prot)} g prot</span>
        <span class="total-big macro">{@render icoCarb()}{fmt(totalDia.carb)} g carb</span>
        <span class="total-big macro">{@render icoGrasa()}{fmt(totalDia.grasa)} g grasa</span>
        {#if hayQuemadasDia}
          <span class="total-big quemadas">{fmt(kcalQuemadasDia)} kcal quemadas</span>
          <span class="total-big neto">{fmt(totalDia.kcal - kcalQuemadasDia)} kcal neto</span>
        {/if}
      </div>
    </div>
  {/if}

  {#if diaActual && !cargando && !error && comidasVisibles.some((c) => c.consumos.length > 0)}
    <button type="button" class="mover-dia" onclick={() => moverComidas?.abrir(diaActual)}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 11V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h6" />
        <path d="M16 2v4M8 2v4M3 10h18" />
        <path d="M14 17h7M18 14l3 3-3 3" />
      </svg>
      Pasar comidas a otro día
    </button>
  {/if}

  {#if cargando}
    <p class="estado">Cargando…</p>
  {:else if error}
    <div class="error">⚠️ {error}</div>
  {:else if comidasVisibles.length === 0}
    {#if fechaFiltro}
      <p class="estado">No hay comidas guardadas para este día.</p>
    {/if}
  {:else}
    <div class="cards">
      {#each comidasVisibles as c (c.id)}
        <div class="card" bind:this={cardEls[c.id]}>
          <div class="card-head">
            <div class="card-head-scroll">
              <span class="card-label">{etiqueta(c)}</span>
              <div class="card-totales">
                <span class="total-big kcal">{fmt(totalKcal(c))} kcal</span>
                {#if kcalBasalDia != null && kcalBasalDia > 0}
                  <span class="total-big basal" title="Porcentaje del metabolismo basal del día ({fmt(kcalBasalDia)} kcal) que aporta esta comida">
                    {fmt((totalKcal(c) / kcalBasalDia) * 100)}% basal
                  </span>
                {/if}
                <span class="total-big macro">{@render icoProt()}{fmt(totalMacro(c, 'proteinas'))} g prot</span>
                <span class="total-big macro">{@render icoCarb()}{fmt(totalMacro(c, 'carbohidratos'))} g carb</span>
                <span class="total-big macro">{@render icoGrasa()}{fmt(totalMacro(c, 'grasas'))} g grasa</span>
              </div>
              <!-- Replegada: la fecha vive en esta MISMA fila (con lo demás,
                   deslizable) para que la tarjeta ocupe un solo renglón —
                   expandida, sigue abajo en su propia fila (más aire, ver
                   .card-sub). -->
              {#if !soloHoy && estaColapsada(c.id)}
                {@render fechaPicker(c, true)}
              {/if}
            </div>
            <div class="card-head-acciones">
              {#if c.id !== expandedId && estaColapsada(c.id)}
                <button
                  type="button"
                  class="icon-btn card-agregar-rapido"
                  onclick={() => agregarConsumoRapido(c.id)}
                  aria-label="Agregar consumo a esta comida"
                  data-tooltip="Agregar consumo"
                >
                  <svg
                    width="19"
                    height="19"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              {/if}
              <button
                type="button"
                class="icon-btn card-borrar"
                onclick={() => (confirmandoEliminarComida = c.id)}
                aria-label="Eliminar esta comida completa"
                data-tooltip="Borrar"
              >
                <svg
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6" />
                  <path d="M10 11v6M14 11v6" />
                </svg>
              </button>
              {#if c.id !== expandedId}
                <button
                  type="button"
                  class="icon-btn card-chevron"
                  class:colapsada={estaColapsada(c.id)}
                  onclick={() => toggleColapso(c.id)}
                  aria-label={estaColapsada(c.id) ? 'Mostrar esta comida' : 'Replegar esta comida'}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              {/if}
              {#if c.id === expandedId && !editandoConsumo}
                <button
                  type="button"
                  class="icon-btn card-chevron card-chevron-cerrar"
                  onclick={() => toggleExpand(c.id)}
                  aria-label="Cerrar esta comida"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              {/if}
            </div>
          </div>

          {#if confirmandoEliminarComida === c.id}
            <div class="confirmar-eliminar">
              <span>¿Eliminar toda esta comida y sus consumos?</span>
              <div class="confirmar-acciones">
                <button
                  type="button"
                  class="cancelar-btn"
                  onclick={() => (confirmandoEliminarComida = null)}
                  disabled={eliminandoComidaId !== null}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  class="eliminar-btn"
                  onclick={() => eliminarComida(c.id)}
                  disabled={eliminandoComidaId !== null}
                >
                  {eliminandoComidaId === c.id ? 'Eliminando…' : 'Eliminar'}
                </button>
              </div>
            </div>
          {/if}

          {#if !soloHoy && !estaColapsada(c.id)}
            <div class="card-sub">
              {@render fechaPicker(c)}
            </div>
          {/if}

          {#if !estaColapsada(c.id)}
          <div class="consumos">
            {#each c.consumos as x (x.id)}
              <div class="consumo">
                <div class="consumo-head">
                  {#if x.platillo}<span class="consumo-platillo">{x.platillo}</span>{/if}
                  <div class="consumo-acciones">
                    {#if x.platillo}
                      <button
                        type="button"
                        class="icon-btn fav-consumo-btn"
                        class:activo={favoritoGuardadoIds.has(x.id)}
                        onclick={() => guardarConsumoComoFavorito(x)}
                        disabled={guardandoFavoritoId !== null || favoritoGuardadoIds.has(x.id)}
                        aria-label={favoritoGuardadoIds.has(x.id) ? 'Ya guardado como frecuente' : 'Guardar como frecuente'}
                        title={favoritoGuardadoIds.has(x.id) ? 'Ya guardado como frecuente' : 'Guardar como frecuente'}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill={favoritoGuardadoIds.has(x.id) ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        >
                          <path
                            d="M12 3.5l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6-4.4-4.2 6-.9Z"
                          />
                        </svg>
                      </button>
                    {/if}
                    <button
                      type="button"
                      class="icon-btn"
                      onclick={() => editarViaIA(c.id, x)}
                      aria-label="Editar consumo con el asistente"
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      class="icon-btn"
                      onclick={() => (confirmandoEliminar = x.id)}
                      aria-label="Eliminar consumo"
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6" />
                        <path d="M10 11v6M14 11v6" />
                      </svg>
                    </button>
                  </div>
                </div>
                <div class="consumo-macros">
                  <span class="macro-mini kcal">{fmt(x.kilocalorias ?? 0)} kcal</span>
                  <span class="macro-mini">{@render icoProt()}{fmt(x.proteinas ?? 0)} g prot</span>
                  <span class="macro-mini">{@render icoCarb()}{fmt(x.carbohidratos ?? 0)} g carb</span>
                  <span class="macro-mini">{@render icoGrasa()}{fmt(x.grasas ?? 0)} g grasa</span>
                </div>

                {#if confirmandoEliminar === x.id}
                  <div class="confirmar-eliminar">
                    <span>¿Eliminar este consumo?</span>
                    <div class="confirmar-acciones">
                      <button
                        type="button"
                        class="cancelar-btn"
                        onclick={() => (confirmandoEliminar = null)}
                        disabled={eliminandoId !== null}
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        class="eliminar-btn"
                        onclick={() => eliminarConsumo(c.id, x.id)}
                        disabled={eliminandoId !== null}
                      >
                        {eliminandoId === x.id ? 'Eliminando…' : 'Eliminar'}
                      </button>
                    </div>
                  </div>
                {/if}

                {#if editandoConsumo?.id === x.id && expandedId === c.id}
                  <div class="consumo-panel">
                    <ChatKilocalculator
                      comidaId={c.id}
                      mostrarTitulo={false}
                      preConversationId={x.conversation_id}
                      preResultado={x}
                      onGuardado={(r, opciones) => onConsumoGuardado(c.id, r, opciones)}
                    />
                  </div>
                {/if}
              </div>
            {/each}
          </div>

          {#if !(c.id === expandedId && !editandoConsumo)}
            <button type="button" class="toggle-hint" onclick={() => toggleExpand(c.id)}>
              + Agregar consumo
            </button>
          {/if}

          {#if c.id === expandedId && !editandoConsumo}
            <div class="consumo-panel">
              {#key versionChat}
                <ChatKilocalculator
                  comidaId={c.id}
                  mostrarTitulo={false}
                  contextoHermanos={resumenHermanos(c)}
                  tieneConsumos={c.consumos.length > 0}
                  {muyFrecuentes}
                  enfocar={enfocarChatDe === c.id}
                  onAbrirMuyFrecuente={(slot) => (slotModalMuyFrecuente = slot)}
                  onMuyFrecuenteGuardado={onMuyFrecuenteGuardado}
                  onGuardado={(r, opciones) => onConsumoGuardado(c.id, r, opciones)}
                />
              {/key}
            </div>
          {/if}
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  <MoverComidas bind:this={moverComidas} onCambio={recargarComidas} />

  {#if slotModalMuyFrecuente !== null}
    <MuyFrecuenteModal
      slot={slotModalMuyFrecuente}
      actual={muyFrecuentes[slotModalMuyFrecuente]}
      onCerrar={() => (slotModalMuyFrecuente = null)}
      onGuardado={onMuyFrecuenteGuardado}
    />
  {/if}
</section>

<style>
  .listado {
    display: flex;
    flex-direction: column;
    gap: 1.2rem;
    /* 640px se quedó corto por ~45px desde que se agregaron los íconos de
       macros (prot/carb/grasa) -- la fecha compacta de la fila colapsada
       terminaba recortada por el scroll-fallback de .card-head-scroll.
       Y 700px se quedó corto otros ~66px al sumar el chip de % basal por
       comida: a 780px la fila completa de una tarjeta (título + kcal + basal
       + 3 macros) cabe entera en escritorio, sin recortar nada.
       Y 780px se quedo corto otra vez en los dias CON ejercicio: ahi el Total
       del dia trae siete chips (kcal, % basal, 3 macros, quemadas y neto) que
       miden ~780px de tira; a 980px caben los siete completos con holgura de
       sobra para numeros de cuatro digitos. */
    max-width: 980px;
    margin: 0 auto;
    color: rgba(15, 23, 42, 0.9);
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
    font-weight: 800;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .estado {
    margin: 0;
    color: var(--ink-soft);
    font-size: 0.95rem;
  }

  .hoy-fila {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.4rem 1rem;
  }

  .hoy {
    margin: 0;
    font-size: 0.95rem;
    color: var(--ink-soft);
  }

  .hoy strong {
    color: var(--ink);
  }

  .peso-dia {
    margin: 0;
    font-size: 0.95rem;
    color: var(--ink-soft);
  }

  .peso-dia strong {
    color: var(--ink);
  }

  /* Cuanto te QUEDA del basal, en el mismo morado que el chip de "% basal"
     del total -- son el mismo dato visto al reves, y compartir color los
     hermana de un vistazo. Rojo cuando ya te pasaste. */
  .basal-restante {
    display: inline-block;
    margin-left: 0.45rem;
    font-size: 0.8rem;
    font-weight: 700;
    color: #6d28d9;
    background: rgba(124, 58, 237, 0.12);
    border: 1px solid rgba(124, 58, 237, 0.3);
    border-radius: 999px;
    padding: 0.12rem 0.5rem;
    white-space: nowrap;
  }

  .basal-restante.excedido {
    color: var(--senal-mal);
    background: var(--senal-mal-fondo);
    border-color: var(--senal-mal-borde);
  }

  /* El mismo "cuanto me queda" pero en kcal, no en porcentaje: mismo tamano y
     forma que el morado, y el MISMO amarillo (--volt) que los chips de kcal
     de las tarjetas -- amarillo = kcal en toda la pagina. */
  .kcal-libres {
    display: inline-block;
    margin-left: 0.35rem;
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink);
    background: var(--volt);
    border: 1px solid var(--volt);
    border-radius: 999px;
    padding: 0.12rem 0.5rem;
    white-space: nowrap;
  }

  .kcal-libres.excedido {
    color: var(--senal-mal);
    background: var(--senal-mal-fondo);
    border-color: var(--senal-mal-borde);
  }

  .botones {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }

  .tipo-btn {
    position: relative;
    flex: 1;
    min-width: 110px;
    padding: 0.8rem 1rem;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: #ffffff;
    color: var(--ink);
    font: inherit;
    font-weight: 700;
    font-size: 0.95rem;
    cursor: pointer;
    transition:
      background 0.18s ease,
      border-color 0.18s ease;
  }

  .tipo-check {
    position: absolute;
    top: -6px;
    right: -6px;
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    background: #16a34a;
    border: 2px solid rgba(255, 255, 255, 0.9);
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25);
  }

  .tipo-btn:hover:not(:disabled) {
    background: var(--volt);
    border-color: var(--volt);
  }

  /* Marco negro: la comida con la que se está trabajando ahora mismo (chat
     abierto). outline en vez de border más grueso para no mover el layout de
     los botones vecinos al activarse/desactivarse. */
  .tipo-btn.activo {
    border-color: var(--ink);
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }

  .tipo-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  /* Acción ocasional: discreta, pegada al total del día (que es a quien
     corrige) y no a las tarjetas. */
  .mover-dia {
    align-self: flex-end;
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: -0.5rem;
    padding: 0.35rem 0.6rem;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-soft);
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
  }

  .mover-dia:hover {
    background: var(--volt);
    color: var(--volt-ink);
  }

  .card {
    padding: 1.1rem 1.3rem;
    border-radius: 14px;
    background: #ffffff;
    border: 1px solid var(--line);
    /* Aire al brincar a una tarjeta. Basta con poco: quien scrollea es
       .work-scroll (el layout), cuyo tope ya está por debajo de la topnav
       fixed — no hay barra que esquivar, solo que la tarjeta no quede pegada
       al borde del contenedor. */
    scroll-margin-top: 0.5rem;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
  }

  /* Título + totales conviven en la misma línea que el bote. Antes esta parte
     se deslizaba de lado cuando no cabía, pero eso dejaba chips cortados a la
     mitad (medido: en escritorio se salía "g grasa"; en móvil, 4 chips). Ahora
     baja a otro renglón: la tarjeta crece un poco de alto, pero ningún chip
     queda recortado. El bote sigue fijo y visible, fuera de este bloque. */
  .card-head-scroll {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-width: 0;
    flex-wrap: wrap;
    padding-right: 0.4rem;
  }

  /* Bote + chevron agrupados: así .card-head (space-between) los trata como
     UN solo bloque fijo a la derecha, en vez de repartir espacio extra entre
     los tres — el chevron queda pegado al bote, ambos hasta el borde. */
  .card-head-acciones {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
  }

  /* Bote de borrar y "+" de agregar: un poco más grandes que el resto de los
     iconitos de la fila (más grandes = mensaje de "estos dos son los que de
     verdad vas a tocar seguido"), con su propio brillo al pasar el mouse
     (más notorio que el gris parejo de .icon-btn:hover) y un tooltip propio
     -- ver el ::after compartido más abajo. */
  .card-borrar,
  .card-agregar-rapido {
    flex-shrink: 0;
    position: relative;
  }

  /* Tooltip propio (no el nativo del navegador): aparece arriba del ícono,
     con un pequeño rebote hacia arriba al mostrarse. */
  .card-borrar::after,
  .card-agregar-rapido::after {
    content: attr(data-tooltip);
    position: absolute;
    bottom: 100%;
    left: 50%;
    transform: translate(-50%, 2px);
    margin-bottom: 6px;
    padding: 0.3rem 0.6rem;
    border-radius: 6px;
    background: var(--ink);
    color: #ffffff;
    font-size: 0.72rem;
    font-weight: 600;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease, transform 0.15s ease;
    z-index: 5;
  }

  .card-borrar:hover::after,
  .card-agregar-rapido:hover::after {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  /* Chevron del acordeón, estilo dropdown: apunta hacia ABAJO cuando está
     replegada (da la impresión de que al tocarla despliega hacia abajo) y
     gira 180° hacia ARRIBA cuando está expandida (para replegarla). */
  .card-chevron {
    flex-shrink: 0;
  }

  .card-chevron svg {
    transition: transform 0.18s ease;
  }

  .card-chevron:not(.colapsada) svg {
    transform: rotate(180deg);
  }

  .card-label {
    flex-shrink: 0;
    font-weight: 700;
    font-size: 1.1rem;
    color: var(--ink);
  }

  /* Suma de todas las comidas visibles del día — fondo volt para distinguirla
     como el resumen de la página, no una tarjeta más (mismo acento que la
     fila de "hoy" en Registro Diario). */
  .total-dia {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 0.5rem 0.7rem;
    padding: 0.9rem 1.1rem;
    border-radius: 14px;
    background: rgba(215, 255, 61, 0.4);
    border: 1px solid rgba(15, 15, 15, 0.15);
  }

  .total-dia-label {
    flex-shrink: 0;
    font-weight: 700;
    font-size: 0.95rem;
    color: var(--ink);
  }

  /* Todos los chips en UN solo renglón. Antes bajaban a una segunda línea
     (flex-wrap: wrap), pero con el chip de % del basal la fila se partía en
     dos y se veía desbalanceada. Ahora no se parte nunca: si no cabe (móvil
     angosto, o el día trae también quemadas/neto), se desliza de lado en vez
     de saltar de línea. (Las tarjetas de comida sí envuelven — ahí pesa más
     que ningún chip quede cortado; aquí pesa más el renglón único.) */
  .total-dia-scroll {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    flex: 1;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    -ms-overflow-style: none;
  }

  .total-dia-scroll::-webkit-scrollbar {
    display: none;
  }

  /* En un teléfono la etiqueta "Total del día" se comía la mitad del renglón
     y dejaba la tira en ~171px de 390: cabían dos chips de siete, y el de
     kcal (el primero y el que más importa) desaparecía al primer empujón, con
     todo el recorrido por delante para volver a él. Aquí la etiqueta se lleva
     su propio renglón y la tira usa el ancho completo, así que kcal queda
     visible en reposo y lo que sobra por deslizar es la mitad. */
  @media (max-width: 768px) {
    .total-dia-label {
      flex-basis: 100%;
    }

    /* Y en teléfono la tira deja de deslizarse: envuelve. Con los siete chips
       de un día completo (kcal, % basal, tres macros, quemadas y neto) el
       renglón mide ~935px contra los ~287px visibles, o sea tres pantallazos
       de deslizamiento — y el chip de kcal, el que más importa, se pierde en
       cuanto empujas. Mismo criterio que ya se aplicó a los chips de la
       cabecera de comida: más vale envolver que recortar o esconder. De 769px
       para arriba se queda en un solo renglón, que es donde sí cabe. */
    .total-dia-scroll {
      flex-wrap: wrap;
      overflow-x: visible;
      row-gap: 0.4rem;
    }
  }

  /* Los chips no se encogen: preferimos deslizar la fila a que el texto de
     un chip se parta en dos renglones. */
  .total-dia-scroll > .total-big {
    flex-shrink: 0;
  }

  .card-sub {
    display: flex;
    justify-content: flex-end;
    margin-top: 0.6rem;
  }

  .fecha-picker {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.35rem 0.6rem;
    border-radius: 8px;
    background: #ffffff;
    border: 1px solid var(--line);
    color: var(--ink-soft);
    width: fit-content;
    flex-shrink: 0;
    cursor: pointer;
  }

  .fecha-picker:hover {
    background: var(--volt);
    border-color: var(--volt);
    color: var(--volt-ink);
  }

  /* Versión angosta: junto al label + 4 chips en la fila colapsada, cada
     pixel cuenta — sin ícono y con menos padding que la versión de
     .card-sub (esa sí tiene toda una fila para ella sola). */
  .fecha-picker.compacta {
    gap: 0;
    padding: 0.3rem 0.5rem;
  }

  .fecha-icon {
    flex-shrink: 0;
  }

  .fecha-larga {
    font-size: 0.85rem;
    white-space: nowrap;
  }

  .fecha-picker.compacta .fecha-larga {
    font-size: 0.78rem;
  }

  /* Input date REAL cubriendo toda la píldora, transparente pero tappable
     (opacity:0 NO desactiva el hit-testing): un tap abre el picker nativo,
     que es lo confiable en mobile. El texto largo legible va debajo. */
  .fecha-input {
    position: absolute;
    inset: 0;
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    border: none;
    opacity: 0;
    cursor: pointer;
  }

  /* Envuelve junto con .card-head-scroll: si este bloque siguiera en nowrap
     se comportaría como una pieza indivisible y volvería a recortar chips en
     móvil, aunque el contenedor de afuera ya permita bajar de renglón. */
  .card-totales {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    min-width: 0;
    gap: 0.3rem;
  }

  .total-big {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-weight: 700;
    font-size: 1.05rem;
    color: var(--ink);
    background: #ffffff;
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 0.3rem 0.6rem;
    white-space: nowrap;
  }

  .total-big.macro {
    font-size: 0.85rem;
    padding: 0.25rem 0.55rem;
  }

  /* Ícono por macro (mancuerna=proteína, espiga=carbohidratos, gota=grasa) —
     mismo glifo chiquito en .total-big.macro y .macro-mini, para reconocer
     cada chip sin tener que leer el texto. */
  .macro-ico {
    width: 11px;
    height: 11px;
    flex-shrink: 0;
    opacity: 0.85;
  }

  .total-big.kcal {
    color: var(--ink);
    background: var(--volt);
    border-color: var(--volt);
  }

  /* Quemadas y neto van del tamano de los macros (no del de kcal): son datos
     de apoyo, y achicarlos es lo que deja caber los siete chips del dia con
     ejercicio en un solo renglon. */
  .total-big.quemadas,
  .total-big.neto {
    font-size: 0.85rem;
    padding: 0.25rem 0.55rem;
  }

  /* Quemadas: tono naranja/ámbar, para distinguirlas de las consumidas (azul). */
  .total-big.quemadas {
    color: #9a3412;
    background: rgba(234, 88, 12, 0.14);
    border-color: rgba(234, 88, 12, 0.35);
  }

  /* Neto = lo que "va bien" del día, por token (ver +layout.svelte): el filtro
     de daltonismo del usuario lo redefine en <main> y baja por cascada. */
  .total-big.neto {
    color: var(--senal-bien);
    background: var(--senal-bien-fondo);
    border-color: var(--senal-bien-borde);
  }

  /* % del basal: morado, neutral (ni "bien" ni "mal" como quemadas/neto) --
     solo informa cuánto de tu metabolismo basal llevas consumido hoy. Del
     tamaño de los chips de macros (no del de kcal): es dato de apoyo, y así
     la fila completa cabe en un solo renglón. */
  .total-big.basal {
    color: #6d28d9;
    background: rgba(124, 58, 237, 0.12);
    border-color: rgba(124, 58, 237, 0.3);
    font-size: 0.85rem;
    padding: 0.25rem 0.55rem;
  }

  /* Móvil: ya que los chips bajan de renglón en vez de recortarse, encogerlos
     un poco evita que la cabecera de cada tarjeta se vuelva una torre —
     medido a 390px: de 5 renglones a 4, y a 430px de 4 a 3. */
  @media (max-width: 560px) {
    .card {
      padding: 0.9rem;
    }

    .card-label {
      font-size: 0.95rem;
    }

    .total-big {
      font-size: 0.88rem;
      padding: 0.22rem 0.5rem;
    }

    .total-big.macro,
    .total-big.basal {
      font-size: 0.75rem;
      padding: 0.18rem 0.45rem;
    }
  }

  .consumos {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-top: 0.8rem;
  }

  .consumo {
    padding: 0.6rem 0.8rem;
    border-radius: 10px;
    background: #ffffff;
    border: 1px solid var(--line);
  }

  .consumo-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.6rem;
    margin-bottom: 0.35rem;
  }

  .consumo-platillo {
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--ink);
  }

  .consumo-acciones {
    flex-shrink: 0;
    display: inline-flex;
    gap: 0.25rem;
  }

  .icon-btn {
    background: none;
    border: none;
    border-radius: 6px;
    padding: 0.15rem;
    color: rgba(15, 15, 15, 0.4);
    cursor: pointer;
    display: inline-flex;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .icon-btn:hover:not(:disabled) {
    background: rgba(15, 15, 15, 0.08);
    color: var(--ink);
  }

  .icon-btn:disabled {
    cursor: not-allowed;
  }

  /* Más específico que .icon-btn:hover para de verdad ganarle (misma
     especificidad, pero declarado después) -- el bote y el "+" brillan con
     el volt de la marca en vez del gris parejo del resto de los iconitos. */
  .card-borrar:hover:not(:disabled),
  .card-agregar-rapido:hover:not(:disabled) {
    background: var(--volt);
    color: var(--volt-ink);
    box-shadow: 0 0 0 3px rgba(215, 255, 61, 0.45);
  }

  .fav-consumo-btn.activo {
    color: #15803d;
  }

  .confirmar-eliminar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.6rem;
    padding: 0.5rem 0.7rem;
    border-radius: 8px;
    background: rgba(220, 38, 38, 0.08);
    border: 1px solid rgba(220, 38, 38, 0.25);
    font-size: 0.85rem;
    color: rgba(15, 23, 42, 0.8);
  }

  .confirmar-acciones {
    display: flex;
    gap: 0.5rem;
  }

  .cancelar-btn,
  .eliminar-btn {
    padding: 0.35rem 0.75rem;
    border-radius: 8px;
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
  }

  .cancelar-btn {
    background: rgba(255, 255, 255, 0.6);
    border: 1px solid rgba(15, 23, 42, 0.15);
    color: rgba(15, 23, 42, 0.75);
  }

  .cancelar-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.9);
  }

  .eliminar-btn {
    background: rgba(220, 38, 38, 0.9);
    border: 1px solid rgba(220, 38, 38, 0.9);
    color: #fff;
  }

  .eliminar-btn:hover:not(:disabled) {
    background: #b91c1c;
  }

  .cancelar-btn:disabled,
  .eliminar-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .consumo-macros {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .macro-mini {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--ink-soft);
    background: #ffffff;
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 0.2rem 0.55rem;
  }

  .macro-mini.kcal {
    color: var(--ink);
    background: var(--volt);
    border-color: var(--volt);
  }

  .toggle-hint {
    display: block;
    margin-top: 0.9rem;
    padding: 0;
    background: none;
    border: none;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--ink);
    cursor: pointer;
  }

  .toggle-hint:hover {
    text-decoration: underline;
  }

  .consumo-panel {
    margin-top: 1rem;
    padding-top: 1rem;
    border-top: 1px solid rgba(15, 23, 42, 0.12);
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
