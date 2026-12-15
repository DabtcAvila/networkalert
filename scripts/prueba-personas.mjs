#!/usr/bin/env node
// Pruebas del conteo de personas distintas por día (worker/personas.ts), que se reporta al Protocolo DPM.
// Sin red y sin Cloudflare: la base es SQLite en memoria y el pulso, una función.   npm run prueba:personas
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DATOS_QUE_SE_RECIBEN, METODO_PERSONAS, anotarPersona, cerrarPersonas, diaCerrado, diaMx, esLectura, huellaDe, olvidarMemoria, otroDia } from '../worker/personas.ts';

// Una base que se usa como la de Cloudflare (prepare · bind · first · all · run · batch), sobre SQLite en memoria.
function base() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../worker/esquema.sql', import.meta.url), 'utf8'));
  const prep = (texto, args = []) => ({
    bind: (...a) => prep(texto, a),
    first: async () => sql.prepare(texto.replace(/\?\d+/g, '?')).get(...orden(texto, args)) ?? null,
    all: async () => ({ results: sql.prepare(texto.replace(/\?\d+/g, '?')).all(...orden(texto, args)) }),
    run: async () => { sql.prepare(texto.replace(/\?\d+/g, '?')).run(...orden(texto, args)); return {}; },
  });
  // «?1 … ?4» son posiciones con nombre: se reparten en el orden en que aparecen en la sentencia.
  const orden = (texto, args) => { const n = [...texto.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])); return n.length ? n.map((i) => args[i - 1]) : args; };
  return { prepare: (t) => prep(t), batch: async (lista) => { for (const s of lista) await s.run(); return []; }, sql };
}
const paso = (t) => console.log(`  ✓ ${t}`);
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

// ——— qué cuenta como una persona abriendo una página con alertas
assert.equal(esLectura('GET', '/', 'text/html,application/xhtml+xml', CHROME, '203.0.113.7'), true);
assert.equal(esLectura('GET', '/alerta/cve-2026-1234', 'text/html', CHROME, '203.0.113.7'), true);
for (const [caso, args] of Object.entries({
  'la API no es una persona': ['GET', '/api/v1/alerts', 'application/json', CHROME, '203.0.113.7'],
  'una página sin alertas': ['GET', '/privacidad', 'text/html', CHROME, '203.0.113.7'],
  'quien no pide una página': ['GET', '/', 'application/json', CHROME, '203.0.113.7'],
  'un robot que se presenta': ['GET', '/', 'text/html', 'Mozilla/5.0 (compatible; Googlebot/2.1)', '203.0.113.7'],
  'un programa': ['GET', '/', 'text/html', 'curl/8.7.1', '203.0.113.7'],
  'un robot que Cloudflare verifica': ['GET', '/', 'text/html', CHROME, '203.0.113.7', 'AI Assistant'],
  'sin navegador': ['GET', '/', 'text/html', '', '203.0.113.7'],
  'sin dirección': ['GET', '/', 'text/html', CHROME, null],
  'otro método': ['POST', '/', 'text/html', CHROME, '203.0.113.7'],
})) assert.equal(esLectura(...args), false, caso);
paso('cuenta a quien abre una página con alertas; no a la API, a los robots ni a los programas');

// ——— el día y la huella
assert.equal(diaMx(Date.parse('2026-12-16T05:59:59.999Z')), '2026-12-15');
assert.equal(diaMx(Date.parse('2026-12-16T06:00:00.000Z')), '2026-12-16');
assert.equal(otroDia('2026-12-31', 1), '2027-01-01');
assert.equal(diaCerrado('2026-12-15', Date.parse('2026-12-16T06:04:59.000Z')), false);
assert.equal(diaCerrado('2026-12-15', Date.parse('2026-12-16T06:05:00.000Z')), true);
const h = await huellaDe('sal-del-lunes', '203.0.113.7', CHROME);
assert.match(h, /^[0-9a-f]{64}$/);
assert.equal(h, await huellaDe('sal-del-lunes', '203.0.113.7', CHROME));
assert.notEqual(h, await huellaDe('sal-del-martes', '203.0.113.7', CHROME), 'con otra sal no se reconoce a nadie');
assert.ok(!h.includes('203'), 'la dirección no aparece en la huella');
assert.ok(METODO_PERSONAS.length <= 200, 'el pulso acepta hasta 200 caracteres de método');
paso('el día es el del centro de México; la huella es la misma en el día y otra con otra sal');

// ——— un día completo: se anota, se cierra, se borra y se reporta
const db = base(), lunes = Date.parse('2026-12-15T18:00:00.000Z');
const llegadas = [];
const pulso = async (url, init) => { llegadas.push({ url, cuerpo: JSON.parse(init.body), llave: init.headers.authorization }); return new Response('{}', { status: 201 }); };
const env = { DB: db, DPM_LLAVE: 'llave-de-prueba', DPM_PULSO: 'https://pulso.prueba/dpm/v1' };

// El domingo se enciende el conteo: el primer día que se cuenta entero es el lunes.
olvidarMemoria();
assert.equal(await cerrarPersonas(env, Date.parse('2026-12-15T03:00:00.000Z'), pulso), null, 'el domingo en la noche no hay nada que cerrar');
assert.equal(db.sql.prepare("SELECT v FROM dpm_apuntes WHERE k = 'personas:desde'").get().v, '2026-12-15');
await anotarPersona(db, '203.0.113.9', CHROME, Date.parse('2026-12-15T04:00:00.000Z')); // todavía domingo en México
olvidarMemoria();
await anotarPersona(db, '203.0.113.7', CHROME, lunes);
await anotarPersona(db, '203.0.113.7', CHROME, lunes + 3_600_000);          // la misma persona, una hora después
olvidarMemoria();                                                           // otro proceso del servidor: no recuerda nada
await anotarPersona(db, '203.0.113.7', CHROME, lunes + 7_200_000);          // sigue siendo la misma
await anotarPersona(db, '203.0.113.8', CHROME, lunes);                      // otra red
await anotarPersona(db, '203.0.113.7', 'Mozilla/5.0 (iPhone)', lunes);      // otro aparato en la misma red
assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM dpm_personas WHERE fecha = '2026-12-15'").get().n, 3);
assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM dpm_personas WHERE huella LIKE '%203.0%'").get().n, 0);
paso('tres navegadores distintos en el día son tres, aunque uno vuelva varias veces');

// Todavía es lunes en México: solo se limpia lo del domingo, que no se cuenta (el conteo empezó a medias).
const limpia = await cerrarPersonas(env, Date.parse('2026-12-16T05:00:00.000Z'), pulso);
assert.match(limpia, /2026-12-14: sin contar, huellas y sal borradas/);
assert.equal(llegadas.length, 0);
assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM dpm_personas WHERE fecha = '2026-12-14'").get().n, 0);
// A las 00:04 del martes aún no: se esperan cinco minutos.
assert.equal(await cerrarPersonas(env, Date.parse('2026-12-16T06:04:00.000Z'), pulso), null);
assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM dpm_personas WHERE fecha = '2026-12-15'").get().n, 3);
// A las 00:05 se cierra el lunes: se cuenta, se borra y se reporta.
const cierre = await cerrarPersonas(env, Date.parse('2026-12-16T06:05:00.000Z'), pulso);
assert.match(cierre, /2026-12-15: 3 personas, huellas y sal borradas/);
assert.match(cierre, /2026-12-15: 3 reportadas/);
assert.deepEqual(llegadas, [{ url: 'https://pulso.prueba/dpm/v1/usuarios', llave: 'Bearer llave-de-prueba', cuerpo: { sistema: 'networkalert', fecha: '2026-12-15', usuarios_distintos: 3, metodo: METODO_PERSONAS, datos: DATOS_QUE_SE_RECIBEN } }]);
assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM dpm_personas').get().n, 0, 'no queda ninguna huella del día cerrado');
assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM dpm_sales WHERE fecha <= '2026-12-15'").get().n, 0, 'ni su sal');
assert.deepEqual({ ...db.sql.prepare("SELECT personas, reportado FROM dpm_personas_dias WHERE fecha = '2026-12-15'").get() }, { personas: 3, reportado: 1 });
assert.equal(await cerrarPersonas(env, Date.parse('2026-12-16T06:06:00.000Z'), pulso), null, 'al minuto siguiente no hay nada que hacer');
assert.equal(llegadas.length, 1);
paso('al cerrar el día se cuentan tres, se borran huellas y sal, y el pulso recibe el número una sola vez');

// Un día sin nadie también se reporta: cero es un conteo.
assert.match(await cerrarPersonas(env, Date.parse('2026-12-17T06:05:00.000Z'), pulso), /2026-12-16: 0 personas.*2026-12-16: 0 reportadas/);
assert.equal(llegadas.at(-1).cuerpo.usuarios_distintos, 0);
paso('un día sin visitas se reporta en cero');

// Si el pulso no contesta, el número se guarda y se reintenta a los diez minutos; las huellas ya se borraron.
olvidarMemoria();
await anotarPersona(db, '203.0.113.7', CHROME, Date.parse('2026-12-17T20:00:00.000Z'));
let caido = true;
const pulsoFragil = async (url, init) => (caido ? new Response('no', { status: 503 }) : pulso(url, init));
const t0 = Date.parse('2026-12-18T06:05:00.000Z');
assert.match(await cerrarPersonas(env, t0, pulsoFragil), /2026-12-17: el pulso no lo recibió \(503/);
assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM dpm_personas').get().n, 0);
assert.equal(await cerrarPersonas(env, t0 + 60_000, pulsoFragil), null, 'no insiste cada minuto');
caido = false;
assert.match(await cerrarPersonas(env, t0 + 10 * 60_000, pulsoFragil), /2026-12-17: 1 reportadas/);
assert.equal(llegadas.at(-1).cuerpo.fecha, '2026-12-17');
paso('si el pulso no contesta, el número espera y se reintenta a los diez minutos');

// Sin llave (la vista previa): se cierra y se borra igual, pero no se reporta.
const otra = base(); olvidarMemoria();
await cerrarPersonas({ DB: otra }, Date.parse('2026-12-15T03:00:00.000Z'), pulso);
await anotarPersona(otra, '203.0.113.7', CHROME, lunes);
const antes = llegadas.length;
assert.match(await cerrarPersonas({ DB: otra }, Date.parse('2026-12-16T06:05:00.000Z'), pulso), /2026-12-15: 1 personas, huellas y sal borradas; sin llave: no se reporta/);
assert.equal(llegadas.length, antes);
assert.equal(otra.sql.prepare('SELECT COUNT(*) AS n FROM dpm_personas').get().n, 0);
paso('sin llave no se reporta, pero las huellas se borran igual');

console.log('\npersonas del día: bien');
