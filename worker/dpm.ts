/**
 * Network Alert en el Protocolo DPM (Datos Por Minuto, datosmexico.org/dpm): le dice al pulso, minuto a minuto, cada
 * cuánto leyó de verdad sus fuentes, para que la frescura del sitio la mida un tercero y no la afirme el sitio.
 *
 * Tres datos, cada uno con el reloj de su fuente (medido en las cabeceras de cada una el 9-dic-2026):
 *  - el estado de las plataformas: sus páginas de estado guardan la respuesta diez segundos;
 *  - los avisos de seguridad: la base de GitHub guarda la respuesta sesenta segundos;
 *  - las fallas en ataque: el catálogo de CISA puede tardar hasta una hora en verse desde su red de distribución,
 *    así que queda fuera de clase por su fuente, se lea cuanto se lea.
 * La clase no se escribe aquí: la fija el pulso con lo que se le reporta y con lo que comprueba por su cuenta.
 *
 * Sin el secreto `DPM_LLAVE` no se reporta nada (así corre la vista previa y la Mac).
 */
import type { Dato } from './minuto';

export const DPM_SISTEMA = 'networkalert';
export const MINUTO_MS = 60_000;
type Ficha = { dato: string; nombre: string; fuente: string; reloj_fuente_ms: number; toma: string };
export const FICHAS: Record<Dato, Ficha> = {
  plataformas: { dato: 'plataformas-estado', nombre: 'Estado de las plataformas de Internet', fuente: 'la página de estado oficial de cada plataforma (cada una guarda su respuesta diez segundos)', reloj_fuente_ms: 10_000, toma: '/api/v1/platforms' },
  avisos: { dato: 'avisos-seguridad', nombre: 'Avisos de seguridad críticos y altos', fuente: 'GitHub Advisory Database, avisos revisados (su interfaz guarda la respuesta sesenta segundos)', reloj_fuente_ms: 60_000, toma: '/api/v1/alerts?source=github-advisories' },
  explotadas: { dato: 'fallas-en-ataque', nombre: 'Fallas que ya se están atacando', fuente: 'CISA Known Exploited Vulnerabilities (su red de distribución guarda el catálogo hasta una hora)', reloj_fuente_ms: 3_600_000, toma: '/api/v1/alerts?source=cisa-kev' },
};
export const datoDe = (nombre: string): Dato | null => (Object.keys(FICHAS) as Dato[]).find((d) => FICHAS[d].dato === nombre) ?? null;

export type Minuto = { dato: string; minuto: number; refrescos: number; primero: number; ultimo: number; intervalo_max_ms: number; observaciones: number };

/** Suma una lectura al minuto en que cayó. `previa`: lo que ya había de ese minuto, o null. */
export function sumar(previa: Minuto | null, dato: string, instante: number, nuevos: number): Minuto {
  const minuto = Math.floor(instante / MINUTO_MS) * MINUTO_MS;
  if (!previa || previa.minuto !== minuto) return { dato, minuto, refrescos: 1, primero: instante, ultimo: instante, intervalo_max_ms: 0, observaciones: nuevos };
  return { ...previa, refrescos: previa.refrescos + 1, ultimo: Math.max(previa.ultimo, instante), primero: Math.min(previa.primero, instante), intervalo_max_ms: Math.max(previa.intervalo_max_ms, instante - previa.ultimo), observaciones: previa.observaciones + nuevos };
}

const iso = (ms: number) => new Date(ms).toISOString();
/** El resumen de un minuto como lo pide el pulso (PULSO.md §4, vía de consulta). */
export const resumenDe = (m: Minuto) => ({ dato: m.dato, minuto: iso(m.minuto), refrescos: m.refrescos, primero: iso(m.primero), ultimo: iso(m.ultimo), intervalo_max_ms: m.refrescos > 1 ? m.intervalo_max_ms : 0, observaciones: m.observaciones });

/** Lo que el dato declara en el catálogo del pulso. `verificadoEn`: su última lectura buena, o null si aún no hay. */
export function declaracionDe(dato: Dato, origen: string, verificadoEn: string | null) {
  const f = FICHAS[dato], base = origen.replace(/\/$/, '');
  return { nombre: f.nombre, fuente: f.fuente, fuente_tipo: 'calendario' as const, reloj_fuente_ms: f.reloj_fuente_ms, via: 'consulta' as const, url_comprobacion: `${base}/api/v1/dpm/comprobacion/${f.dato}`, toma_url: `${base}${f.toma}`, modo: 'custodiado' as const, ultima_verificacion: verificadoEn };
}

export type EntornoDpm = { DB?: D1Database; DPM_LLAVE?: string; DPM_PULSO?: string; ORIGEN?: string };
const PLAZO_MS = 10_000;

/** Anota en la base las lecturas de una pasada (una fila por dato y minuto). */
export async function anotar(db: D1Database, lecturas: { dato: Dato; instante: number; nuevos: number }[]): Promise<void> {
  for (const l of lecturas) {
    const nombre = FICHAS[l.dato].dato, minuto = Math.floor(l.instante / MINUTO_MS) * MINUTO_MS;
    const previa = await db.prepare('SELECT dato, minuto, refrescos, primero, ultimo, intervalo_max_ms, observaciones FROM dpm_minutos WHERE dato = ? AND minuto = ?').bind(nombre, minuto).first<Minuto>();
    const m = sumar(previa, nombre, l.instante, l.nuevos);
    await db.prepare('INSERT INTO dpm_minutos (dato, minuto, refrescos, primero, ultimo, intervalo_max_ms, observaciones, enviado) VALUES (?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT (dato, minuto) DO UPDATE SET refrescos = excluded.refrescos, primero = excluded.primero, ultimo = excluded.ultimo, intervalo_max_ms = excluded.intervalo_max_ms, observaciones = excluded.observaciones, enviado = 0')
      .bind(m.dato, m.minuto, m.refrescos, m.primero, m.ultimo, m.intervalo_max_ms, m.observaciones).run();
  }
}

/** La cara pública que el pulso viene a comprobar: la última lectura y cuántas hubo en la última hora (minutos ya cerrados). */
export async function comprobacion(db: D1Database, dato: Dato, ahora: number): Promise<{ ultimo_refresco: string | null; refrescos_ultima_hora: number }> {
  const limite = Math.floor(ahora / MINUTO_MS) * MINUTO_MS, nombre = FICHAS[dato].dato;
  const r = await db.prepare('SELECT MAX(ultimo) AS ultimo, SUM(CASE WHEN minuto >= ? THEN refrescos ELSE 0 END) AS n FROM dpm_minutos WHERE dato = ? AND minuto < ?').bind(ahora - 60 * MINUTO_MS, nombre, limite).first<{ ultimo: number | null; n: number | null }>();
  return { ultimo_refresco: r?.ultimo ? iso(r.ultimo) : null, refrescos_ultima_hora: r?.n ?? 0 };
}

/**
 * Manda al pulso los minutos ya cerrados que faltan (como mucho los de la última hora: lo más viejo ya no cuenta para la
 * clase) y, la primera vez de cada día, declara los tres datos. Nunca lanza: si el pulso no contesta, se reintenta al
 * minuto siguiente. Devuelve qué pasó, para el registro.
 */
export async function reportar(env: EntornoDpm, ahora: number, pedir: typeof fetch = fetch): Promise<string> {
  if (!env.DB || !env.DPM_LLAVE || !env.DPM_PULSO) return 'sin llave: no se reporta';
  const db = env.DB, base = env.DPM_PULSO.replace(/\/$/, ''), cab = { 'content-type': 'application/json', authorization: `Bearer ${env.DPM_LLAVE}` };
  const manda = (ruta: string, method: string, cuerpo: unknown) => pedir(`${base}${ruta}`, { method, headers: cab, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(PLAZO_MS) });
  try {
    const hoy = iso(ahora).slice(0, 10), declarado = (await db.prepare("SELECT v FROM dpm_apuntes WHERE k = 'declarado'").first<{ v: string }>())?.v;
    if (declarado !== hoy) {
      let bien = true;
      for (const dato of Object.keys(FICHAS) as Dato[]) {
        const u = (await db.prepare('SELECT MAX(ultimo) AS u FROM dpm_minutos WHERE dato = ?').bind(FICHAS[dato].dato).first<{ u: number | null }>())?.u ?? null;
        const r = await manda(`/datos/${DPM_SISTEMA}/${FICHAS[dato].dato}`, 'PUT', declaracionDe(dato, env.ORIGEN ?? 'https://networkalert.dev', u ? iso(u) : null));
        if (!r.ok) { bien = false; console.error('dpm: el pulso no aceptó la declaración de', FICHAS[dato].dato, r.status, (await r.text()).slice(0, 200)); }
      }
      if (!bien) return 'catálogo sin declarar';
      await db.prepare("INSERT INTO dpm_apuntes (k, v) VALUES ('declarado', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(hoy).run();
    }
    const limite = Math.floor(ahora / MINUTO_MS) * MINUTO_MS;
    const pendientes = (await db.prepare('SELECT dato, minuto, refrescos, primero, ultimo, intervalo_max_ms, observaciones FROM dpm_minutos WHERE enviado = 0 AND minuto < ? AND minuto >= ? ORDER BY minuto LIMIT 200').bind(limite, limite - 60 * MINUTO_MS).all<Minuto>()).results;
    if (pendientes.length === 0) return 'nada pendiente';
    const r = await manda('/resumenes', 'POST', { sistema: DPM_SISTEMA, resumenes: pendientes.map(resumenDe) });
    if (!r.ok) { const detalle = (await r.text()).slice(0, 200); console.error('dpm: el pulso no aceptó los resúmenes', r.status, detalle); return `rechazado ${r.status}`; }
    await db.batch(pendientes.map((m) => db.prepare('UPDATE dpm_minutos SET enviado = 1 WHERE dato = ? AND minuto = ? AND refrescos = ?').bind(m.dato, m.minuto, m.refrescos)));
    // Lo de más de dos días ya no hace falta: el pulso guarda su propia copia.
    await db.prepare('DELETE FROM dpm_minutos WHERE minuto < ?').bind(limite - 2 * 24 * 60 * MINUTO_MS).run();
    return `${pendientes.length} minuto(s) reportados`;
  } catch (e) {
    console.error('dpm', e instanceof Error ? e.message : String(e));
    return 'el pulso no contestó';
  }
}
