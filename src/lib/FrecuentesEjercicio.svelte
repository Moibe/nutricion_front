<script lang="ts">
  // "Tus frecuentes" de ejercicio: los ejercicios que guardaste con la ☆ (desde
  // la bitácora del día o desde un resultado del chat), para registrarlos de
  // nuevo con un toque, SIN IA. Vive en la página, justo debajo de las tarjetas
  // de Muy frecuentes -- antes estaba dentro del panel "Preguntarle a la IA" y
  // con el panel cerrado no se veía; y como las tarjetas, existe precisamente
  // para no tener que preguntarle.
  //
  // La lista es de la página (bind:favoritos): la ☆ de una entrada y la del chat
  // la agregan ahí, y aquí se usa y se quita. Un chip se puede arrastrar a una
  // tarjeta de Muy frecuentes para designarlo (ver MuyFrecuentesEjercicio).
  import { env } from '$env/dynamic/public';

  type Favorito = { id: number; nombre: string; kilocalorias: number | null };
  type Guardado = { id: number; conversation_id: string; concepto: string | null; kilocalorias: number };

  let {
    favoritos = $bindable(),
    fecha,
    arrastrable = false,
    onUsado
  }: {
    // null mientras la API no responda (no se dibuja nada).
    favoritos: Favorito[] | null;
    fecha: string;
    // ¿Hay rejilla de Muy frecuentes a la cual arrastrar? Sin ella, el chip no
    // invita a un arrastre que no tiene destino.
    arrastrable?: boolean;
    onUsado: (g: Guardado) => void;
  } = $props();

  const API_URL = env.PUBLIC_API_URL ?? '/api';
  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString('es-MX');

  // Mismo MIME que escucha la rejilla de Muy frecuentes.
  const MIME_FAVORITO = 'application/x-kcal-favorito-ejercicio';

  // Empieza replegada, igual que en Alimentación: con varios frecuentes
  // guardados, la lista completa empujaría la bitácora hacia abajo.
  let abiertos = $state(false);
  let usandoId = $state<number | null>(null);
  let error = $state<string | null>(null);

  function mensaje(e: unknown) {
    if (e instanceof TypeError) return `No se pudo conectar con la API en ${API_URL}.`;
    return e instanceof Error ? e.message : String(e);
  }

  // Registrar el frecuente en el día: POST directo a /ejercicios/chat con un
  // conversation_id sintético y único (el back hace upsert por ese campo, y
  // cada toque es una entrada nueva, no una edición).
  async function usar(fav: Favorito) {
    if (usandoId !== null) return;
    usandoId = fav.id;
    error = null;
    try {
      const cid = crypto.randomUUID();
      const res = await fetch(`${API_URL}/ejercicios/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: cid, fecha, concepto: fav.nombre, kilocalorias: fav.kilocalorias })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { id: number };
      onUsado({ id: data.id, conversation_id: cid, concepto: fav.nombre, kilocalorias: fav.kilocalorias ?? 0 });
    } catch (e) {
      error = mensaje(e);
    } finally {
      usandoId = null;
    }
  }

  // Optimista: desaparece al instante y regresa si la API falla.
  async function quitar(fav: Favorito) {
    const anteriores = favoritos;
    favoritos = (favoritos ?? []).filter((f) => f.id !== fav.id);
    error = null;
    try {
      const res = await fetch(`${API_URL}/favoritos-ejercicio/${fav.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      favoritos = anteriores;
      error = `No se pudo quitar de frecuentes (${mensaje(e)}).`;
    }
  }

  function alIniciarArrastre(e: DragEvent, fav: Favorito) {
    if (!e.dataTransfer) return;
    // Los datos van DENTRO del arrastre: quien recibe (la rejilla) no conoce esta lista.
    e.dataTransfer.setData(MIME_FAVORITO, JSON.stringify({ nombre: fav.nombre, kilocalorias: fav.kilocalorias }));
    e.dataTransfer.effectAllowed = 'copy';
  }
</script>

{#if favoritos}
  <div class="favoritos-wrap">
    {#if favoritos.length === 0}
      <!-- A diferencia de Alimentación, aquí sí se dice que existen: es la única
           pista de para qué sirve la ☆ de cada ejercicio. -->
      <p class="favoritos-vacio">
        <svg class="favoritos-estrella" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 3.5l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6-4.4-4.2 6-.9Z" />
        </svg>
        Tus frecuentes: aún no tienes. Guarda uno con la ☆ de un ejercicio de la lista.
      </p>
    {:else}
      <button
        type="button"
        class="favoritos-toggle"
        onclick={() => (abiertos = !abiertos)}
        aria-expanded={abiertos}
      >
        <svg class="favoritos-estrella" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 3.5l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6-4.4-4.2 6-.9Z" />
        </svg>
        Tus frecuentes ({favoritos.length}):
        <svg
          class="favoritos-chevron"
          class:abierto={abiertos}
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {#if abiertos}
        <div class="favoritos-list">
          {#each favoritos as fav (fav.id)}
            <span
              class="favorito-chip"
              class:usando={usandoId === fav.id}
              class:arrastrable
              role="group"
              aria-label={`Frecuente: ${fav.nombre}`}
              draggable={arrastrable}
              ondragstart={(e) => alIniciarArrastre(e, fav)}
              title={arrastrable ? 'Arrástralo a una tarjeta de Muy frecuentes' : undefined}
            >
              <button
                type="button"
                class="favorito-btn"
                onclick={() => usar(fav)}
                disabled={usandoId !== null}
              >
                {fav.nombre}{fav.kilocalorias != null ? ` · ${fmt(fav.kilocalorias)} kcal` : ''}
                {usandoId === fav.id ? '…' : ''}
              </button>
              <button
                type="button"
                class="favorito-borrar"
                onclick={() => quitar(fav)}
                disabled={usandoId !== null}
                aria-label={`Quitar ${fav.nombre} de frecuentes`}
                title="Quitar de frecuentes"
              >
                ×
              </button>
            </span>
          {/each}
        </div>
      {/if}
    {/if}
    {#if error}
      <div class="favoritos-error">⚠️ {error}</div>
    {/if}
  </div>
{/if}

<style>
  /* Mismo trazo que en Alimentación (y que la rejilla de arriba): renglón
     punteado abajo, texto gris, chips en pastilla. */
  .favoritos-wrap {
    margin-bottom: 0.9rem;
    padding-bottom: 0.9rem;
    border-bottom: 1px dashed var(--line);
    font-size: 0.9rem;
    color: rgba(15, 23, 42, 0.6);
  }

  .favoritos-vacio {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex-wrap: wrap;
  }

  .favoritos-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    background: none;
    border: none;
    padding: 0;
    margin: 0;
    color: rgba(15, 23, 42, 0.6);
    font: inherit;
    font-size: inherit;
    font-weight: inherit;
    cursor: pointer;
  }

  .favoritos-toggle:hover {
    color: var(--ink);
    filter: none;
  }

  .favoritos-chevron {
    transition: transform 0.18s ease;
  }

  .favoritos-chevron.abierto {
    transform: rotate(180deg);
  }

  .favoritos-list {
    margin-top: 0.4rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .favorito-chip {
    display: inline-flex;
    align-items: stretch;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: #ffffff;
    overflow: hidden;
  }

  .favorito-chip.usando {
    opacity: 0.6;
  }

  .favorito-chip.arrastrable {
    cursor: grab;
  }

  .favorito-chip.arrastrable:active {
    cursor: grabbing;
  }

  .favorito-btn {
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 0.4rem 0.7rem;
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 400;
  }

  .favorito-btn:hover:not(:disabled) {
    background: var(--volt);
  }

  .favorito-btn:disabled {
    cursor: not-allowed;
  }

  .favorito-borrar {
    background: transparent;
    border: none;
    border-left: 1px solid var(--line);
    border-radius: 0;
    padding: 0.4rem 0.55rem;
    color: rgba(15, 23, 42, 0.4);
    cursor: pointer;
    font-size: 0.9rem;
    line-height: 1;
  }

  .favorito-borrar:hover:not(:disabled) {
    color: #dc2626;
  }

  .favorito-borrar:disabled {
    cursor: not-allowed;
  }

  .favoritos-error {
    margin-top: 0.5rem;
    font-size: 0.82rem;
    color: #991b1b;
  }
</style>
