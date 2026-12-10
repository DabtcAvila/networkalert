#!/usr/bin/env node
// Pruebas de la lectura por minuto (worker/minuto.ts) y de lo que se le reporta al Protocolo DPM (worker/dpm.ts).
// Sin red: las fuentes se imitan aquí.   npm run prueba:minuto
import assert from 'node:assert/strict';
import { MEMORIA_VACIA, esencia, huellaDe, pasada, rutasDe } from '../worker/minuto.ts';
import { FICHAS, declaracionDe, resumenDe, sumar } from '../worker/dpm.ts';

const PAGINAS = [{ id: 'uno', base: 'https://uno.example' }, { id: 'dos', base: 'https://dos.example' }];
const AVISOS = ['https://api.github.com/advisories?severity=critical'], KEV = 'https://cisa.example/kev.json';
let reloj = 1_800_000_000_000;
const ahora = () => (reloj += 7);

// Un servidor de mentira: cada dirección tiene un cuerpo y una etiqueta; contesta 304 si le traen la etiqueta vigente.
const mundo = new Map();
const pon = (url, cuerpo, etag = huellaDe(JSON.stringify(cuerpo))) => mundo.set(url, { cuerpo, etag, estado: 200 });
const pedidos = [];
const pedir = async (url, init) => {
  pedidos.push({ url, headers: init.headers });
  const m = mundo.get(url);
  if (!m) return { status: 404, headers: { get: () => null }, json: async () => null, arrayBuffer: async () => new ArrayBuffer(0) };
  if (m.estado !== 200) return { status: m.estado, headers: { get: () => null }, json: async () => null, arrayBuffer: async () => new ArrayBuffer(0) };
  if (m.etag && init.headers['if-none-match'] === m.etag) return { status: 304, headers: { get: () => null }, json: async () => null };
  return { status: 200, headers: { get: (n) => (n === 'etag' ? m.etag : null) }, json: async () => m.cuerpo };
};
const incidente = (id, status = 'investigating', updated_at = '2026-12-09T10:00:00Z') => ({ id, status, impact: 'minor', updated_at });
pon('https://uno.example/api/v2/status.json', { status: { indicator: 'none', description: 'All Systems Operational' } });
pon('https://uno.example/api/v2/incidents/unresolved.json', { incidents: [] });
// «dos» es de nueva generación: no tiene la ruta clásica de incidentes.
pon('https://dos.example/api/v2/status.json', { status: { indicator: 'none', description: 'Operational' } });
pon('https://dos.example/api/v2/summary.json', { status: { indicator: 'none', description: 'Operational' }, incidents: [], generated: 1 }, null);
pon(AVISOS[0], [{ ghsa_id: 'GHSA-aaaa', updated_at: 't1' }, { ghsa_id: 'GHSA-bbbb', updated_at: 't1' }]);
pon(KEV, { catalogVersion: '2026.12.09', dateReleased: 'r1', vulnerabilities: [1, 2, 3] });

// 1. La primera pasada solo toma nota: nada cuenta como cambio ni como dato nuevo.
let memoria = MEMORIA_VACIA;
let p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.equal(p.cambio, false, 'la primera vez no hay cambio que anunciar');
assert.deepEqual(p.datos.avisos, { ok: true, cambios: 0, nuevos: 0 });
assert.deepEqual(p.datos.explotadas, { ok: true, cambios: 0, nuevos: 0 });
assert.equal(p.datos.plataformas.ok, false, 'una de dos páginas falló en su ruta clásica: no llega a nueve de cada diez');
assert.equal(p.memoria.modo.dos, 'resumen', 'y se aprende que esa página se lee por su resumen');
assert.equal(p.memoriaCambio, true);
memoria = p.memoria;
console.log('  ✓ la primera pasada toma nota y aprende qué páginas son de nueva generación');

// 2. Segunda pasada, sin que nada cambie: todo contesta «sin cambios» o trae lo mismo; no se escribe la memoria otra vez
//    salvo por la página que acaba de cambiar de modo.
pedidos.length = 0;
p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.equal(p.cambio, false);
assert.deepEqual(p.datos.plataformas, { ok: true, cambios: 0, nuevos: 0 });
assert.ok(pedidos.some((x) => x.url.endsWith('/summary.json')) && !pedidos.some((x) => x.url === 'https://dos.example/api/v2/incidents/unresolved.json'));
assert.ok(pedidos.filter((x) => x.headers['if-none-match']).length >= 4, 'lleva la etiqueta de la vez anterior');
memoria = p.memoria;
p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.equal(p.memoriaCambio, false, 'sin cambios no se escribe nada');
assert.deepEqual(p.leidas.filter((l) => l.estado === 304).length, 4, 'cuatro de cinco direcciones contestan 304; la que no tiene etiqueta trae lo mismo');
console.log('  ✓ sin cambios: respuestas «sin cambios», ninguna escritura y ningún dato nuevo');

// 3. Un archivo que cambia su hora de generación pero no su contenido no es un cambio.
pon('https://dos.example/api/v2/summary.json', { status: { indicator: 'none', description: 'Operational' }, incidents: [], generated: 2 }, null);
p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.equal(p.cambio, false);
console.log('  ✓ un archivo con otra hora de generación y lo mismo adentro no cuenta como cambio');

// 4. Se abre un incidente, llega un aviso nuevo y el catálogo crece en dos.
pon('https://uno.example/api/v2/incidents/unresolved.json', { incidents: [incidente('i1')] });
pon('https://uno.example/api/v2/status.json', { status: { indicator: 'minor', description: 'Minor Service Outage' } });
pon(AVISOS[0], [{ ghsa_id: 'GHSA-cccc', updated_at: 't2' }, { ghsa_id: 'GHSA-aaaa', updated_at: 't1' }, { ghsa_id: 'GHSA-bbbb', updated_at: 't1' }]);
pon(KEV, { catalogVersion: '2026.12.10', dateReleased: 'r2', vulnerabilities: [1, 2, 3, 4, 5] });
p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.equal(p.cambio, true);
assert.deepEqual(p.datos.plataformas, { ok: true, cambios: 2, nuevos: 2 });
assert.deepEqual(p.datos.avisos, { ok: true, cambios: 1, nuevos: 1 });
assert.deepEqual(p.datos.explotadas, { ok: true, cambios: 1, nuevos: 2 });
memoria = p.memoria;
// El incidente avanza (misma lista, otra hora de actualización): es un cambio, pero un aviso editado no es un aviso nuevo.
pon('https://uno.example/api/v2/incidents/unresolved.json', { incidents: [incidente('i1', 'monitoring', '2026-12-09T10:20:00Z')] });
pon(AVISOS[0], [{ ghsa_id: 'GHSA-cccc', updated_at: 't3' }, { ghsa_id: 'GHSA-aaaa', updated_at: 't1' }, { ghsa_id: 'GHSA-bbbb', updated_at: 't1' }]);
p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.deepEqual([p.datos.plataformas.cambios, p.datos.avisos.cambios, p.datos.avisos.nuevos], [1, 1, 0]);
memoria = p.memoria;
console.log('  ✓ un incidente, un aviso y el catálogo que crece se notan en la pasada siguiente, y lo nuevo se cuenta una vez');

// 5. Una fuente caída no cuenta como lectura de su dato, y no borra lo que se recordaba de ella.
mundo.get(AVISOS[0]).estado = 503;
p = await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora);
assert.equal(p.datos.avisos.ok, false);
assert.equal(p.datos.plataformas.ok, true);
assert.ok(p.memoria.rutas[AVISOS[0]]?.vistos?.includes('GHSA-cccc'));
mundo.get(AVISOS[0]).estado = 200;
// La llave de GitHub viaja solo a sus avisos.
pedidos.length = 0;
await pasada(rutasDe(PAGINAS, AVISOS, KEV, memoria), memoria, pedir, ahora, (r) => (r.dato === 'avisos' ? { authorization: 'Bearer x' } : {}));
assert.deepEqual(pedidos.filter((x) => x.headers.authorization).map((x) => x.url), AVISOS);
console.log('  ✓ una fuente caída no cuenta como lectura; la llave de GitHub solo va a GitHub');

// 6. La consulta de avisos cambia de fecha cada día: la dirección vieja se olvida.
const manana = ['https://api.github.com/advisories?severity=critical&dia=2'];
pon(manana[0], [{ ghsa_id: 'GHSA-cccc', updated_at: 't3' }]);
p = await pasada(rutasDe(PAGINAS, manana, KEV, memoria), memoria, pedir, ahora);
assert.ok(!(AVISOS[0] in p.memoria.rutas) && manana[0] in p.memoria.rutas);
assert.equal(p.datos.avisos.nuevos, 0, 'la primera lectura de la dirección nueva no cuenta nada como nuevo');
console.log('  ✓ al cambiar de día la consulta, la dirección anterior se olvida y no se cuenta nada dos veces');

// 7. La esencia de cada tipo de respuesta, y lo que no se puede leer.
assert.equal(esencia('estado', { status: { indicator: 'none', description: 'ok' } }).texto, 'none|ok');
assert.equal(esencia('incidentes', { nada: 1 }), null);
assert.equal(esencia('resumen', { page: {}, status: { indicator: 'none', description: 'ok' }, components: [] }).texto, 'none|ok|', 'sin incidentes abiertos, el resumen de nueva generación no trae la lista');
assert.equal(esencia('explotadas', { catalogVersion: 'v', dateReleased: 'd', vulnerabilities: [1] }).n, 1);
assert.notEqual(huellaDe('a'), huellaDe('b'));

// 8. Lo que se le reporta al pulso: un resumen por minuto con las lecturas que ocurrieron.
const M0 = 1_800_000_040_000 - (1_800_000_040_000 % 60_000);
let m = sumar(null, 'plataformas-estado', M0 + 2_000, 0);
m = sumar(m, 'plataformas-estado', M0 + 32_500, 3);
assert.deepEqual(resumenDe(m), { dato: 'plataformas-estado', minuto: new Date(M0).toISOString(), refrescos: 2, primero: new Date(M0 + 2_000).toISOString(), ultimo: new Date(M0 + 32_500).toISOString(), intervalo_max_ms: 30_500, observaciones: 3 });
const otro = sumar(m, 'plataformas-estado', M0 + 62_000, 1);
assert.deepEqual([otro.minuto, otro.refrescos, otro.intervalo_max_ms], [M0 + 60_000, 1, 0], 'un minuto nuevo empieza su propia cuenta');
assert.equal(resumenDe(otro).intervalo_max_ms, 0, 'con una sola lectura el intervalo va en cero, como pide el pulso');
const d = declaracionDe('plataformas', 'https://networkalert.dev/', '2026-12-09T00:00:00.000Z');
assert.deepEqual([d.fuente_tipo, d.via, d.reloj_fuente_ms, d.url_comprobacion, d.toma_url], ['calendario', 'consulta', 10_000, 'https://networkalert.dev/api/v1/dpm/comprobacion/plataformas-estado', 'https://networkalert.dev/api/v1/platforms']);
for (const f of Object.values(FICHAS)) assert.ok(f.nombre.length <= 200 && f.fuente.length <= 200 && /^[a-z0-9-]+$/.test(f.dato));
console.log('  ✓ el resumen por minuto y la declaración salen como los pide el pulso');

// 9. El rearmado parcial: una fuente que esta corrida no lee se conserva exactamente como estaba, sin marcarla como no
//    actualizada (nadie intentó leerla). Aquí no se lee ninguna, así que no hay red: todo debe quedar igual.
const { armar } = await import('../ingest/armar.mjs');
const alerta = (id, source, extra = {}) => ({ id, source, category: 'platform', severity: 'medium', title: `t ${id}`, url: 'https://ejemplo.example/x', published: '2026-12-09T10:00:00.000Z', first_seen: '2026-12-09T10:01:00.000Z', countries: [], tags: [], status: 'active', ...extra });
const previa = {
  version: 1, generated_at: '2026-12-09T10:10:00.000Z', context: { infocon: 'green' }, reach_cache: { npm: 1 },
  alerts: [alerta('a1', 'ioda', { category: 'connectivity', countries: ['MX'] }), alerta('a2', 'status-github'), alerta('a3', 'cisa-kev', { category: 'vulnerability' })],
  platforms: [{ id: 'github', name: 'GitHub', group: 'desarrollo', url: 'https://www.githubstatus.com', counts_for_level: true, indicator: 'minor', description: 'x', incidents: 1 }],
  mexico: { checked_at: '2026-12-09T10:09:00.000Z', states: [{ code: '1', name: 'Uno', level: 'normal' }], providers: [] },
  sources: [{ id: 'ioda', ok: true, fetched_at: '2026-12-09T10:09:30.000Z', items: 1 }, { id: 'ioda-mexico', ok: true, fetched_at: '2026-12-09T10:09:31.000Z', items: 0 }, { id: 'status-github', ok: true, fetched_at: '2026-12-09T10:09:32.000Z', items: 1 }, { id: 'first-epss', ok: true, fetched_at: '2026-12-09T10:09:33.000Z', items: 4 }, { id: 'ecosystems', ok: true, fetched_at: '2026-12-09T10:09:34.000Z', items: 2 }],
};
const igual = await armar(previa, { solo: () => false });
assert.deepEqual(igual.alerts.map((a) => a.id).sort(), ['a1', 'a2', 'a3']);
assert.ok(igual.alerts.every((a) => !a.stale && a.first_seen === '2026-12-09T10:01:00.000Z'), 'ninguna alerta conservada queda como no actualizada');
assert.deepEqual(igual.mexico, previa.mexico, 'México queda como estaba, sin marca de no actualizado');
assert.deepEqual(igual.platforms, previa.platforms);
assert.equal(igual.context.infocon, 'green');
const fuente = (id) => igual.sources.find((f) => f.id === id);
assert.deepEqual([fuente('ioda').fetched_at, fuente('ioda').ok, fuente('first-epss').fetched_at, fuente('ecosystems').items], ['2026-12-09T10:09:30.000Z', true, '2026-12-09T10:09:33.000Z', 2], 'cada fuente conserva su propia hora de lectura');
assert.equal(fuente('status-openai').ok, null, 'una fuente que nunca se ha leído se dice así, no como caída');
assert.notEqual(igual.generated_at, previa.generated_at);
console.log('  ✓ el rearmado parcial conserva tal cual las fuentes que no lee (México incluido), cada una con su hora');
console.log('\nlectura por minuto: bien');
