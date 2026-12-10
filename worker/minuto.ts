/**
 * La lectura por minuto. Dos veces por minuto el Worker le pregunta a las fuentes que publican seguido (las páginas de
 * estado de las plataformas, la base de avisos de GitHub y el catálogo de CISA) si algo cambió. La pregunta es barata:
 * lleva la etiqueta de la última respuesta (`If-None-Match`) y casi siempre vuelve «sin cambios», sin contenido. Solo
 * cuando una fuente cambió se rearma la instantánea (ingest/armar.mjs); así el sitio se entera en menos de un minuto sin
 * volver a bajar todo cada vez.
 *
 * Aquí está solo la cuenta, sin red ni base de datos propias (quien llama pasa `pedir`): qué direcciones se vigilan,
 * cómo se sabe que una cambió y qué se le reporta al Protocolo DPM de cada pasada. Pruebas: scripts/prueba-minuto.mjs.
 */

export type Dato = 'plataformas' | 'avisos' | 'explotadas';
type Clase = 'estado' | 'incidentes' | 'resumen' | 'avisos' | 'explotadas';
export type Ruta = { dato: Dato; fuente: string; clase: Clase; url: string };
/** Lo que se recuerda de cada dirección entre una pasada y la siguiente. */
export type Recuerdo = { etag?: string; huella?: string; vistos?: string[]; n?: number };
/** `modo`: las páginas de estado de nueva generación no tienen las rutas clásicas; se aprende la primera vez. */
export type Memoria = { rutas: Record<string, Recuerdo>; modo: Record<string, 'resumen'> };
export type Leida = { ruta: Ruta; ok: boolean; estado: number; cambio: boolean; nuevos: number; ms: number };
export type Pasada = { instante: number; leidas: Leida[]; datos: Record<Dato, { ok: boolean; cambios: number; nuevos: number }>; cambio: boolean; memoria: Memoria; memoriaCambio: boolean };

export const MEMORIA_VACIA: Memoria = { rutas: {}, modo: {} };
const AGENTE = 'NetworkAlert/1.0 (+https://networkalert.dev/fuentes)';
/** Una pasada cuenta como lectura de las plataformas si contestaron al menos nueve de cada diez páginas. */
export const MINIMO_DE_PAGINAS = 0.9;

/** Las direcciones que se vigilan en cada pasada. Una página clásica tiene dos rutas ligeras; una de nueva generación, una. */
export function rutasDe(plataformas: { id: string; base: string }[], avisos: string[], explotadas: string | null, memoria: Memoria): Ruta[] {
  const rutas: Ruta[] = [];
  for (const p of plataformas) {
    const fuente = `status-${p.id}`;
    if (memoria.modo[p.id] === 'resumen') rutas.push({ dato: 'plataformas', fuente, clase: 'resumen', url: `${p.base}/api/v2/summary.json` });
    else rutas.push({ dato: 'plataformas', fuente, clase: 'estado', url: `${p.base}/api/v2/status.json` }, { dato: 'plataformas', fuente, clase: 'incidentes', url: `${p.base}/api/v2/incidents/unresolved.json` });
  }
  for (const url of avisos) rutas.push({ dato: 'avisos', fuente: 'github-advisories', clase: 'avisos', url });
  if (explotadas) rutas.push({ dato: 'explotadas', fuente: 'cisa-kev', clase: 'explotadas', url: explotadas });
  return rutas;
}

/** Huella corta de un texto (FNV-1a de 32 bits, dos veces con semillas distintas). No es criptográfica: solo dice «cambió». */
export function huellaDe(texto: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < texto.length; i++) { const c = texto.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x811c9dc5) + 0x9e3779b9; }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

type Incidente = { id?: unknown; status?: unknown; impact?: unknown; updated_at?: unknown };
const incidentes = (lista: unknown): string => (Array.isArray(lista) ? (lista as Incidente[]).map((i) => `${i.id}:${i.status}:${i.impact}:${i.updated_at}`).sort().join(',') : '');

/**
 * Lo que importa de una respuesta, en una línea: si esa línea no cambia, la fuente no cambió, aunque el archivo traiga
 * otra hora de generación. Devuelve también los identificadores (avisos) o el total (catálogo) para contar lo nuevo.
 */
export function esencia(clase: Clase, j: unknown): { texto: string; ids?: string[]; n?: number } | null {
  const o = j as Record<string, any> | null;
  if (!o || typeof o !== 'object') return null;
  if (clase === 'estado') return o.status ? { texto: `${o.status.indicator}|${o.status.description}` } : null;
  if (clase === 'incidentes') return Array.isArray(o.incidents) ? { texto: incidentes(o.incidents) } : null;
  // En las páginas de nueva generación el resumen no trae `incidents` cuando no hay ninguno abierto.
  if (clase === 'resumen') return o.status ? { texto: `${o.status.indicator}|${o.status.description}|${incidentes(o.incidents)}` } : null;
  if (clase === 'avisos') return Array.isArray(j) ? { texto: (j as any[]).map((a) => `${a.ghsa_id}:${a.updated_at}:${a.withdrawn_at ?? ''}`).join(','), ids: (j as any[]).map((a) => String(a.ghsa_id)) } : null;
  return typeof o.catalogVersion === 'string' && Array.isArray(o.vulnerabilities) ? { texto: `${o.catalogVersion}|${o.dateReleased}|${o.vulnerabilities.length}`, n: o.vulnerabilities.length } : null;
}

type Pedir = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; headers: { get(n: string): string | null }; json(): Promise<unknown>; arrayBuffer?: () => Promise<ArrayBuffer> }>;

/**
 * Una pasada: pregunta a todas las rutas a la vez y dice qué cambió. `cabeceras` añade lo que pida cada fuente (la llave
 * de GitHub para sus avisos). La primera vez que se ve una dirección no cuenta como cambio de la fuente ni como dato
 * nuevo: solo se toma nota de cómo está.
 */
export async function pasada(rutas: Ruta[], memoria: Memoria, pedir: Pedir, ahora: () => number, cabeceras: (r: Ruta) => Record<string, string> = () => ({}), plazoMs = 8_000): Promise<Pasada> {
  const nueva: Memoria = { rutas: { ...memoria.rutas }, modo: { ...memoria.modo } };
  let memoriaCambio = false;
  const leidas = await Promise.all(rutas.map(async (ruta): Promise<Leida> => {
    const t = ahora(), antes = memoria.rutas[ruta.url];
    const fallo = (estado: number): Leida => ({ ruta, ok: false, estado, cambio: false, nuevos: 0, ms: ahora() - t });
    try {
      const r = await pedir(ruta.url, { headers: { 'user-agent': AGENTE, accept: 'application/json', ...(antes?.etag ? { 'if-none-match': antes.etag } : {}), ...cabeceras(ruta) }, signal: AbortSignal.timeout(plazoMs) });
      if (r.status === 304) return { ruta, ok: true, estado: 304, cambio: false, nuevos: 0, ms: ahora() - t };
      if (r.status !== 200) {
        await r.arrayBuffer?.().catch(() => null); // se suelta la conexión
        // Una página de nueva generación no tiene las rutas clásicas: de ahora en adelante se lee su resumen.
        if (ruta.clase === 'incidentes' && (r.status === 403 || r.status === 404)) { const id = ruta.fuente.replace(/^status-/, ''); if (nueva.modo[id] !== 'resumen') { nueva.modo[id] = 'resumen'; memoriaCambio = true; } }
        return fallo(r.status);
      }
      const e = esencia(ruta.clase, await r.json());
      if (!e) return fallo(200);
      const huella = huellaDe(e.texto), etag = r.headers.get('etag') ?? undefined, primera = antes?.huella === undefined, cambio = !primera && antes.huella !== huella;
      let nuevos = 0;
      if (!primera && e.ids) { const vistos = new Set(antes.vistos ?? []); nuevos = e.ids.filter((id) => !vistos.has(id)).length; }
      if (!primera && typeof e.n === 'number' && typeof antes.n === 'number') nuevos = Math.max(0, e.n - antes.n);
      if (ruta.dato === 'plataformas' && cambio) nuevos = 1;
      if (primera || cambio || antes.etag !== etag) { nueva.rutas[ruta.url] = { etag, huella, ...(e.ids ? { vistos: e.ids } : {}), ...(typeof e.n === 'number' ? { n: e.n } : {}) }; memoriaCambio = true; }
      return { ruta, ok: true, estado: 200, cambio, nuevos, ms: ahora() - t };
    } catch { return fallo(0); }
  }));

  const datos = { plataformas: { ok: false, cambios: 0, nuevos: 0 }, avisos: { ok: false, cambios: 0, nuevos: 0 }, explotadas: { ok: false, cambios: 0, nuevos: 0 } } as Pasada['datos'];
  for (const dato of Object.keys(datos) as Dato[]) {
    const suyas = leidas.filter((l) => l.ruta.dato === dato);
    if (suyas.length === 0) continue;
    // Una página contestó si contestaron todas sus rutas; los avisos y el catálogo, si contestó todo lo suyo.
    const fuentes = new Map<string, boolean>();
    for (const l of suyas) fuentes.set(l.ruta.fuente, (fuentes.get(l.ruta.fuente) ?? true) && l.ok);
    const bien = [...fuentes.values()].filter(Boolean).length;
    datos[dato] = { ok: dato === 'plataformas' ? bien / fuentes.size >= MINIMO_DE_PAGINAS : bien === fuentes.size, cambios: suyas.filter((l) => l.cambio).length, nuevos: suyas.reduce((n, l) => n + l.nuevos, 0) };
  }
  // Las direcciones que ya no se vigilan (la consulta de avisos cambia de fecha cada día) se olvidan.
  const vigentes = new Set(rutas.map((r) => r.url));
  for (const url of Object.keys(nueva.rutas)) if (!vigentes.has(url)) { delete nueva.rutas[url]; memoriaCambio = true; }
  return { instante: ahora(), leidas, datos, cambio: leidas.some((l) => l.cambio), memoria: nueva, memoriaCambio };
}
