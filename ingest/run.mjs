#!/usr/bin/env node
// Recolecta todas las fuentes, normaliza y arma la «instantánea» que sirve el sitio y la API.
//
//   node ingest/run.mjs                → escribe .datos/snapshot.json (para desarrollo y revisión)
//   node ingest/run.mjs --publicar     → además la envía a POST {NA_ORIGEN}/api/ingest con NA_INGEST_KEY
//
// La instantánea se arma en ingest/armar.mjs (lo mismo que usa el Worker cuando la rearma él).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { armar, demasiadasCaidas } from './armar.mjs';

const ORIGEN = process.env.NA_ORIGEN ?? 'https://networkalert.dev';
const SALIDA = new URL('../.datos/snapshot.json', import.meta.url);
async function anterior() {
  try { return JSON.parse(await readFile(SALIDA, 'utf8')); } catch { /* sigue */ }
  try { const r = await fetch(`${ORIGEN}/api/v1/snapshot.json`, { signal: AbortSignal.timeout(10_000) }); if (r.ok) return await r.json(); } catch { /* primera corrida */ }
  return null;
}

const snapshot = await armar(await anterior());

await mkdir(new URL('../.datos/', import.meta.url), { recursive: true });
await writeFile(SALIDA, JSON.stringify(snapshot));
const fallas = snapshot.sources.filter((s) => s.ok === false);
console.log(`nivel=${snapshot.status.level} (${snapshot.status.points} pts) · ${snapshot.alerts.length} alertas · ${snapshot.platforms.length} plataformas · ${snapshot.counts.sources_ok}/${snapshot.counts.sources_total} fuentes · ${snapshot.took_ms} ms · ${(JSON.stringify(snapshot).length / 1024).toFixed(0)} KB`);
for (const s of fallas) console.log(`  ✗ ${s.id}: ${s.error}`);

if (process.argv.includes('--publicar')) {
  if (!process.env.NA_INGEST_KEY) { console.error('Falta NA_INGEST_KEY'); process.exit(2); }
  // Freno: si más de la mitad de las fuentes falló, no se pisa la instantánea publicada.
  if (demasiadasCaidas(snapshot)) { console.error('Demasiadas fuentes caídas; no se publica.'); process.exit(3); }
  const r = await fetch(`${ORIGEN}/api/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.NA_INGEST_KEY}` }, body: JSON.stringify(snapshot), signal: AbortSignal.timeout(30_000) });
  console.log(`publicado → ${r.status} ${await r.text()}`);
  if (!r.ok) process.exit(4);
}
