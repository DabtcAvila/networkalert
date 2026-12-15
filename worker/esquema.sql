-- Avisos por correo («Mi lista»). Se aplica con:
--   npx wrangler d1 execute <base> --remote --file worker/esquema.sql
-- Solo se guarda lo necesario para avisar: el correo, la lista y qué se avisó ya. Darse de baja borra todo.

CREATE TABLE IF NOT EXISTS suscripciones (
  id TEXT PRIMARY KEY,               -- llave aleatoria; va en los enlaces del correo
  correo TEXT NOT NULL UNIQUE,
  config TEXT NOT NULL,              -- JSON: { proveedores, palabras, dominios }
  pendiente TEXT,                    -- cambio pedido sin la llave, a la espera de confirmación por correo
  confirmada INTEGER NOT NULL DEFAULT 0,
  creada TEXT NOT NULL,
  ultimo_correo TEXT,                -- último correo de confirmación enviado (freno contra abuso)
  avisado_hasta TEXT,                -- las alertas vistas después de este momento aún no se avisan
  dia TEXT,
  correos_dia INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS vigilancias (
  sus TEXT NOT NULL,
  dominio TEXT NOT NULL,
  avisado TEXT NOT NULL DEFAULT '{}', -- JSON: hallazgos ya avisados { llave: nivel }
  primera INTEGER NOT NULL DEFAULT 1, -- 1 = aún no se envía el primer reporte
  PRIMARY KEY (sus, dominio)
);
CREATE INDEX IF NOT EXISTS vigilancias_dominio ON vigilancias (dominio);

CREATE TABLE IF NOT EXISTS dominios (
  dominio TEXT PRIMARY KEY,
  revisado TEXT,                      -- última revisión
  dudas INTEGER NOT NULL DEFAULT 0    -- revisiones seguidas en que el sitio no abrió (se avisa a la segunda)
);

-- Frenos contra abuso del cobro de donaciones: solo contadores (por huella del día y por hora), sin datos personales.
CREATE TABLE IF NOT EXISTS frenos (
  clave TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0,
  creado TEXT NOT NULL
);

-- Historial público de funcionamiento: por día, cuántas lecturas se publicaron y cuántas veces el dato estaba atrasado.
CREATE TABLE IF NOT EXISTS historial (
  dia TEXT PRIMARY KEY,                 -- AAAA-MM-DD (UTC)
  lecturas INTEGER NOT NULL DEFAULT 0,  -- instantáneas publicadas
  con_fallas INTEGER NOT NULL DEFAULT 0,-- de esas, cuántas con alguna fuente que no respondió
  revisiones INTEGER NOT NULL DEFAULT 0,-- veces que el reloj (cada 5 min) miró la edad del dato
  atrasadas INTEGER NOT NULL DEFAULT 0  -- de esas, cuántas con el dato de más de 30 minutos
);

-- Archivo de alertas: una fila por alerta desde la primera vez que se ve; no se borra cuando la fuente la retira.
-- De aquí salen las páginas /alerta/<slug>, /archivo y el sitemap de alertas (ver worker/archivo.ts).
CREATE TABLE IF NOT EXISTS alertas (
  id TEXT PRIMARY KEY,                  -- identificador de la alerta (los episodios repetidos llevan el día en que empezaron)
  slug TEXT NOT NULL,                   -- parte final de la dirección de su página
  fuente TEXT NOT NULL,
  categoria TEXT NOT NULL,
  sev INTEGER NOT NULL,                 -- severidad de la última lectura: 0 crítica … 4 informativa
  sev_max INTEGER NOT NULL,             -- la más grave que llegó a tener
  paises TEXT NOT NULL DEFAULT '',      -- ',MX,US,' para buscar por país
  publicada TEXT NOT NULL,              -- fecha que da la fuente
  primera TEXT NOT NULL,                -- cuándo la vio Network Alert por primera vez
  actualizada TEXT NOT NULL,            -- última lectura en que cambió
  cerrada TEXT,                         -- lectura en que dejó de aparecer; NULL = sigue activa
  titulo TEXT NOT NULL,
  huella TEXT NOT NULL,                 -- resumen del contenido, para no reescribir lo que no cambió
  datos TEXT NOT NULL                   -- JSON de la alerta como se vio la última vez
);
CREATE INDEX IF NOT EXISTS alertas_slug ON alertas (slug);
CREATE INDEX IF NOT EXISTS alertas_primera ON alertas (primera);
CREATE INDEX IF NOT EXISTS alertas_abiertas ON alertas (cerrada) WHERE cerrada IS NULL;

-- Protocolo DPM (worker/dpm.ts): una fila por dato y minuto con las lecturas que de verdad ocurrieron. De aquí sale
-- lo que se le reporta al pulso y lo que contesta la comprobación pública. Se borra a los dos días.
CREATE TABLE IF NOT EXISTS dpm_minutos (
  dato TEXT NOT NULL,
  minuto INTEGER NOT NULL,               -- inicio del minuto, en milisegundos
  refrescos INTEGER NOT NULL,            -- lecturas buenas dentro del minuto
  primero INTEGER NOT NULL,
  ultimo INTEGER NOT NULL,
  intervalo_max_ms INTEGER NOT NULL,     -- el mayor espacio entre dos lecturas seguidas del mismo minuto
  observaciones INTEGER NOT NULL,        -- datos nuevos que trajeron esas lecturas
  enviado INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dato, minuto)
);
CREATE TABLE IF NOT EXISTS dpm_apuntes (k TEXT PRIMARY KEY, v TEXT NOT NULL);
-- La memoria de la lectura por minuto (worker/minuto.ts): la etiqueta y la huella de cada dirección vigilada.
CREATE TABLE IF NOT EXISTS minuto_memoria (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, guardada_en INTEGER NOT NULL);

-- Personas distintas por día, para el Protocolo DPM (worker/personas.ts). De cada visita a una página con alertas queda
-- una huella que solo sirve ese día; al cerrarlo se cuentan, y huellas y sal se borran. Queda el número.
CREATE TABLE IF NOT EXISTS dpm_sales (fecha TEXT PRIMARY KEY, sal TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dpm_personas (fecha TEXT NOT NULL, huella TEXT NOT NULL, PRIMARY KEY (fecha, huella)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dpm_personas_dias (fecha TEXT PRIMARY KEY, personas INTEGER NOT NULL, reportado INTEGER NOT NULL DEFAULT 0, intento_en INTEGER);
