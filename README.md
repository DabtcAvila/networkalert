# Network Alert

[networkalert.dev](https://networkalert.dev): recurso público y gratuito que compila los riesgos de Internet (el estado de las plataformas y los avisos de seguridad se revisan cada minuto; lo demás, cada 10) que pueden afectar a quien mantiene sitios y apps. Vulnerabilidades explotadas, caídas de plataformas y cortes de Internet por país, cada uno con su fuente enlazada.

## In English

Network Alert is a free, public feed of the Internet risks that can take a website or app down: vulnerabilities exploited in the wild (CISA KEV), critical package advisories (GitHub Advisory Database), status of 50 platforms (hosting, payments, invoicing, online stores, email) and Internet outages by country, with extra detail for Mexico (by ISP and by state). Everything is refreshed every 10 minutes and links to its primary source. The site is in Spanish.

- **API**: JSON, no key, open CORS. Start at [`/api/v1/status`](https://networkalert.dev/api/v1/status) and [`/api/v1/alerts`](https://networkalert.dev/api/v1/alerts). Spec: [OpenAPI 3.1](https://networkalert.dev/openapi.json). Docs: [networkalert.dev/api](https://networkalert.dev/api).
- **Feeds**: [RSS](https://networkalert.dev/feed.xml) and [JSON Feed](https://networkalert.dev/feed.json) with high and critical alerts.
- **Badge**: `![Network Alert](https://networkalert.dev/badge.svg)`
- **License**: code MIT; data compilation CC BY 4.0 (each alert keeps its source license).

## Cómo está hecho

| Pieza | Dónde | Qué hace |
|---|---|---|
| Recolector | `ingest/armar.mjs`, `ingest/fuentes.mjs`, `ingest/run.mjs` | Lee las fuentes, normaliza y arma la instantánea. Sin dependencias. El recolector completo corre en GitHub Actions cada diez minutos (`run.mjs`); entre una corrida y otra, el Worker rearma solo la parte que vigila por minuto, cuando cambia. |
| Lectura por minuto | `worker/minuto.ts` | Dos veces por minuto pregunta a las fuentes que publican seguido (páginas de estado, avisos de GitHub, catálogo de CISA) si cambiaron, con su etiqueta: casi siempre la respuesta es «sin cambios» y no pesa nada. Solo si algo cambió se rearma esa parte de la instantánea; las demás fuentes se conservan tal cual (IODA y SANS rechazan las lecturas desde la red de Cloudflare: las lee el recolector completo). |
| Protocolo DPM | `worker/dpm.ts` | Reporta cada minuto, a un tercero, cada cuánto se leyeron de verdad las fuentes ([Protocolo DPM](https://datosmexico.org/dpm)): la frescura la mide el pulso, no la afirma el sitio. Sin el secreto `DPM_LLAVE` no reporta nada. |
| Worker | `worker/index.ts` | API `/api/v1/*`, RSS, JSON Feed, insignia y recepción de la instantánea (KV). |
| México | `ingest/fuentes.mjs` (`iodaMexico`), `/mexico` | Señales de corte por proveedor de Internet y por estado (IODA), con las alertas que tocan al país. |
| Alcance y riesgo | `ingest/fuentes.mjs` (`alcance`, `riesgoDe`, `alertasGhsa`, `alertasKev`) | Junta los avisos que piden la misma acción, marca qué tan usado es lo afectado (descargas, vía ecosyste.ms) y dice en una línea qué puede pasar. Reglas en `/metodologia`. |
| Archivo | `worker/archivo.ts`, `worker/paginas.ts` | Guarda cada alerta en D1 la primera vez que se ve y sirve su página (`/alerta/<slug>`), el archivo por mes (`/archivo`) y el sitemap de alertas. La portada y `/alertas` salen con las alertas ya escritas en el HTML. |
| Sitio | `src/` (Astro estático) | Panel, guía, fuentes, metodología, API, apoyar. |
| Vigía privado | `ingest/vigia.mjs` | Revisa tus propios dominios (lista en `dominios.txt`, fuera del repo). |

Casi todo cabe en planes gratuitos: Cloudflare Workers con assets estáticos, un espacio KV (una escritura cada vez que se rearma la instantánea), una base D1 (el archivo solo escribe lo que cambió en cada lectura) y GitHub Actions de repositorio público. La excepción es la lectura por minuto: cada pasada hace unas 90 consultas a las fuentes y el plan gratuito de Workers permite 50 por ejecución, así que pide el plan de pago de Workers (o quitar el reloj por minuto y dejar el recolector de GitHub cada 10 minutos, como antes).

## Desarrollo

```sh
npm install
npm run ingest            # escribe .datos/snapshot.json
npm run preview           # astro build + wrangler dev en :8787
NA_ORIGEN=http://localhost:8787 NA_INGEST_KEY=<la de .dev.vars> npm run ingest:publicar
npm run vigia             # reporte privado en vigia/reporte.md
```

## Despliegue

- Preview: `npm run deploy:preview` → `networkalert-preview.<cuenta>.workers.dev`.
- Producción: `npm run deploy` (o a mano desde Actions → Deploy). Un push a `main` no despliega. Requiere el KV de producción en `wrangler.jsonc` y `wrangler secret put NA_INGEST_KEY`.

## Agregar una fuente

Una entrada en `FUENTES` de `ingest/fuentes.mjs` con `id`, `name`, `url`, `license` y una función `run` que devuelva alertas con `id`, `title`, `url` (https), `published`, `category` y `severity`. Sin fuente enlazada no se publica.

## Licencias

Código MIT. Compilación de datos CC BY 4.0; cada alerta conserva la licencia de su fuente (`/fuentes`).

## Personas distintas por día (Protocolo DPM)

Desde el 14 de diciembre de 2026 el sitio le reporta al pulso del Protocolo DPM cuántas personas distintas abrieron cada
día una página con alertas (`worker/personas.ts`). De cada visita queda solo una huella que sirve ese día: SHA-256 de la
sal del día, la dirección de internet y el navegador. La dirección no se guarda. Al cerrar el día (hora del centro de
México) se cuentan las huellas y se borran con su sal; queda el número, que se manda a `POST /dpm/v1/usuarios`. No cuentan
los robots, la API ni los canales RSS. Pruebas: `npm run prueba:personas`. Lo dice la página de privacidad.

