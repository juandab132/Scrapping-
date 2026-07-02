// ─────────────────────────────────────────────────────────────────────────────
//  Configuración del scraper. Ajusta acá y no toques el resto.
// ─────────────────────────────────────────────────────────────────────────────

export const CONFIG = {
  // Dominio base de AccuLynx.
  baseUrl: 'https://my.acculynx.com',

  // Archivo donde se guarda tu sesión (cookies) tras el login manual.
  // Lo genera `npm run login`. NO lo subas a git (tiene tu sesión).
  storageStatePath: './session/storageState.json',

  // ── Filtro por fecha ────────────────────────────────────────────────────────
  // Solo procesa jobs con actividad (o creación) dentro de los últimos N meses.
  // Pon 6 para "últimos 6 meses" o 12 para "último año".
  monthsBack: 6,

  // Qué fecha del job usar para el filtro:
  //  'lastTouched' → jobs con actividad reciente (recomendado; agarra jobs viejos
  //                  que siguen recibiendo mensajes).
  //  'created'     → solo jobs CREADOS en la ventana.
  dateField: 'lastTouched' as 'lastTouched' | 'created',

  // ── Qué recorrer ──────────────────────────────────────────────────────────
  // El /api/joblist devuelve Jobs y Leads. Por defecto ambos (los dos tienen
  // communications). Pon false para saltar los Leads.
  includeLeads: true,

  // Tipos de comunicación a guardar (por si quieres filtrar). El detalle igual
  // se baja completo (HTML incluido = opción C). Deja vacío [] para TODO.
  //   1 = Job Message (nota interna) · 2 = Email
  onlyTypes: [] as number[],

  // ── Ritmo / robustez ────────────────────────────────────────────────────────
  // Pausas (ms) para no saturar ni disparar Cloudflare. Súbelas si te bloquean.
  pauseBetweenThreadsMs: 1200,
  pauseBetweenJobsMs: 2500,
  pauseBetweenListPagesMs: 2500,

  // Reintentos por request antes de rendirse con ese ítem.
  maxRetries: 3,

  // ── Salida ────────────────────────────────────────────────────────────────
  outDir: './out',
  // Un registro JSON por línea (reanudable). Cada línea = un THREAD completo.
  threadsFile: './out/communications.jsonl',
  // Lista de jobs ya terminados (para reanudar sin repetir).
  checkpointFile: './out/done-jobs.json',
  // Índice de jobs detectados en la ventana (para saber cuántos son).
  jobsIndexFile: './out/jobs-index.json',

  // Timezone que AccuLynx manda en el header (deja el tuyo).
  deviceTimeZone: 'America/Bogota',
};
