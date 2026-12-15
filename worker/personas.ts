/**
 * Cuántas personas distintas recibieron las alertas cada día, para el Protocolo DPM (PULSO.md §6, «usuarios»).
 *
 * El sitio no sabe quién lo lee y no lo va a saber. Para poder decir cuántos navegadores distintos abrieron una página
 * con alertas en un día, de cada visita se guarda solo una huella que sirve ese día:
 *
 *     huella = SHA-256(sal del día · dirección de internet · navegador)
 *
 * La sal son 32 bytes al azar que nacen con la primera visita del día. La dirección y el navegador no se guardan: pasan
 * por la cuenta y se olvidan. Al cerrar el día (hora del centro de México) se cuentan las huellas y se borran, junto con
 * la sal: queda el número. Sin la sal una huella no se puede rehacer, así que nadie puede ser reconocido de un día a otro.
 * Es el mismo método con que el observatorio Datos México cuenta a quien recibe sus datos.
 *
 * No cuentan los robots: ni los que Cloudflare verifica (buscadores, asistentes) ni los que se presentan como tales.
 * No cuentan la API, los canales RSS ni la insignia: ahí lee un programa, no una persona.
 */
export const DATOS_QUE_SE_RECIBEN = ['plataformas-estado', 'avisos-seguridad', 'fallas-en-ataque'];
export const METODO_PERSONAS = 'Navegadores distintos que abrieron una página con alertas. Huella SHA-256 de dirección y navegador con sal del día; huellas y sal se borran al cerrar. Sin robots verificados ni declarados.';
const OFFSET_MX_MS = 6 * 3_600_000; // la hora del centro de México es UTC−6 todo el año
const MINUTO_MS = 60_000, PLAZO_MS = 10_000, DIAS_QUE_EL_PULSO_RECIBE = 7;

/** El día civil del centro de México de un instante: «2026-12-15». */
export const diaMx = (ms: number): string => new Date(ms - OFFSET_MX_MS).toISOString().slice(0, 10);
export const otroDia = (fecha: string, dias: number): string => new Date(Date.parse(`${fecha}T12:00:00.000Z`) + dias * 86_400_000).toISOString().slice(0, 10);
/** Un día se cierra cuando ya terminó en México y pasaron cinco minutos más. */
export const diaCerrado = (fecha: string, ahora: number): boolean => ahora >= Date.parse(`${otroDia(fecha, 1)}T06:00:00.000Z`) + 5 * MINUTO_MS;

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
export async function huellaDe(sal: string, direccion: string, navegador: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${sal}\n${direccion}\n${navegador}`)));
}

const conAlertas = (ruta: string) => ruta === '/' || ruta === '/alertas' || ruta === '/mexico' || ruta === '/archivo' || ruta.startsWith('/archivo/') || ruta.startsWith('/alerta/');
const SE_DICE_ROBOT = /bot\b|crawl|spider|slurp|curl|wget|python|httpclient|headless|monitor|uptime|preview|scrap|fetch|axios|okhttp|go-http|java\//i;

/** ¿Esta petición es una persona abriendo una página con alertas? `verificado`: la categoría de robot que da Cloudflare, si la hay. */
export function esLectura(metodo: string, ruta: string, acepta: string | null, navegador: string | null, direccion: string | null, verificado?: string | null): boolean {
  if (metodo !== 'GET' || !conAlertas(ruta)) return false;
  if (!(acepta ?? '').includes('text/html')) return false;
  if (!navegador || SE_DICE_ROBOT.test(navegador) || verificado) return false;
  return Boolean(direccion);
}

// Lo que este proceso ya sabe de hoy: evita leer la sal y escribir la misma huella en cada visita. Solo es un ahorro.
let diaEnMemoria = '', salEnMemoria = '';
const yaAnotadas = new Set<string>();
const TOPE_EN_MEMORIA = 5_000;
/** Para las pruebas: olvida lo que este proceso recuerda del día. */
export const olvidarMemoria = (): void => { diaEnMemoria = ''; salEnMemoria = ''; yaAnotadas.clear(); };

async function salDelDia(db: D1Database, fecha: string): Promise<string> {
  if (diaEnMemoria === fecha && salEnMemoria) return salEnMemoria;
  const nueva = hex(crypto.getRandomValues(new Uint8Array(32)));
  await db.prepare('INSERT OR IGNORE INTO dpm_sales (fecha, sal) VALUES (?, ?)').bind(fecha, nueva).run();
  const sal = (await db.prepare('SELECT sal FROM dpm_sales WHERE fecha = ?').bind(fecha).first<{ sal: string }>())?.sal ?? nueva;
  diaEnMemoria = fecha; salEnMemoria = sal; yaAnotadas.clear();
  return sal;
}

/** Anota que alguien abrió una página con alertas. La dirección y el navegador solo se usan para la huella. */
export async function anotarPersona(db: D1Database, direccion: string, navegador: string, ahora: number): Promise<void> {
  const fecha = diaMx(ahora), huella = await huellaDe(await salDelDia(db, fecha), direccion, navegador);
  if (yaAnotadas.has(huella)) return;
  await db.prepare('INSERT OR IGNORE INTO dpm_personas (fecha, huella) VALUES (?, ?)').bind(fecha, huella).run();
  if (yaAnotadas.size < TOPE_EN_MEMORIA) yaAnotadas.add(huella);
}

export type EntornoPersonas = { DB?: D1Database; DPM_LLAVE?: string; DPM_PULSO?: string };

/**
 * Cierra los días que ya terminaron: cuenta sus huellas, las borra con su sal y, si hay llave, le reporta el número al
 * pulso (cero también es un conteo). Se cuenta desde el primer día que se midió entero. Corre cada minuto y casi siempre
 * sale con una sola consulta. Nunca lanza. Devuelve qué hizo, o null si no había nada que hacer.
 */
export async function cerrarPersonas(env: EntornoPersonas, ahora: number, pedir: typeof fetch = fetch): Promise<string | null> {
  const db = env.DB;
  if (!db) return null;
  try {
    const hoy = diaMx(ahora), ayer = otroDia(hoy, -1), limite = otroDia(hoy, -DIAS_QUE_EL_PULSO_RECIBE);
    const hay = await db.prepare("SELECT (SELECT v FROM dpm_apuntes WHERE k = 'personas:desde') AS desde, (SELECT COUNT(*) FROM dpm_personas_dias WHERE fecha = ?1) AS ayer_cerrado, EXISTS (SELECT 1 FROM dpm_personas WHERE fecha < ?2) AS huellas_viejas, (SELECT COUNT(*) FROM dpm_personas_dias WHERE reportado = 0 AND fecha >= ?3 AND (intento_en IS NULL OR intento_en <= ?4)) AS por_reportar")
      .bind(ayer, hoy, limite, ahora - 10 * MINUTO_MS).first<{ desde: string | null; ayer_cerrado: number; huellas_viejas: number; por_reportar: number }>();
    let desde = hay?.desde ?? null;
    if (!desde) { desde = otroDia(hoy, 1); await db.prepare("INSERT INTO dpm_apuntes (k, v) VALUES ('personas:desde', ?) ON CONFLICT (k) DO NOTHING").bind(desde).run(); }
    const tocaAyer = ayer >= desde && !hay?.ayer_cerrado && diaCerrado(ayer, ahora);
    if (!tocaAyer && !hay?.huellas_viejas && !hay?.por_reportar) return null;
    const dicho: string[] = [];
    // Por cerrar: ayer (aunque nadie haya venido) y cualquier día anterior a hoy que conserve huellas.
    const conHuellas = (await db.prepare('SELECT fecha, COUNT(*) AS n FROM dpm_personas WHERE fecha < ? GROUP BY fecha').bind(hoy).all<{ fecha: string; n: number }>()).results;
    const porCerrar = new Map(conHuellas.map((d) => [d.fecha, d.n]));
    if (tocaAyer && !porCerrar.has(ayer)) porCerrar.set(ayer, 0);
    for (const [fecha, n] of porCerrar) {
      if (!diaCerrado(fecha, ahora)) continue;
      // Los días de antes de empezar a contar entero no se guardan como conteo; sus huellas se borran igual.
      if (fecha >= desde) await db.prepare('INSERT OR IGNORE INTO dpm_personas_dias (fecha, personas, reportado) VALUES (?, ?, 0)').bind(fecha, n).run();
      await db.batch([db.prepare('DELETE FROM dpm_personas WHERE fecha = ?').bind(fecha), db.prepare('DELETE FROM dpm_sales WHERE fecha = ?').bind(fecha)]);
      dicho.push(`${fecha}: ${fecha >= desde ? `${n} personas` : 'sin contar'}, huellas y sal borradas`);
    }
    if (!env.DPM_LLAVE || !env.DPM_PULSO) return dicho.length ? `${dicho.join('; ')}; sin llave: no se reporta` : null;
    const pendientes = (await db.prepare('SELECT fecha, personas FROM dpm_personas_dias WHERE reportado = 0 AND fecha >= ? AND fecha < ? AND (intento_en IS NULL OR intento_en <= ?) ORDER BY fecha').bind(limite, hoy, ahora - 10 * MINUTO_MS).all<{ fecha: string; personas: number }>()).results;
    for (const d of pendientes) {
      let estado = 0, detalle = '';
      try {
        const r = await pedir(`${env.DPM_PULSO.replace(/\/$/, '')}/usuarios`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DPM_LLAVE}` }, body: JSON.stringify({ sistema: 'networkalert', fecha: d.fecha, usuarios_distintos: d.personas, metodo: METODO_PERSONAS, datos: DATOS_QUE_SE_RECIBEN }), signal: AbortSignal.timeout(PLAZO_MS) });
        estado = r.status; if (!r.ok) detalle = (await r.text()).slice(0, 160);
      } catch (e) { detalle = e instanceof Error ? e.message : String(e); }
      const bien = estado >= 200 && estado < 300;
      await db.prepare('UPDATE dpm_personas_dias SET reportado = ?, intento_en = ? WHERE fecha = ?').bind(bien ? 1 : 0, ahora, d.fecha).run();
      dicho.push(bien ? `${d.fecha}: ${d.personas} reportadas` : `${d.fecha}: el pulso no lo recibió (${estado || 'sin respuesta'} ${detalle})`);
    }
    return dicho.length ? dicho.join('; ') : null;
  } catch (e) {
    console.error('dpm personas', e instanceof Error ? e.message : String(e));
    return null;
  }
}
