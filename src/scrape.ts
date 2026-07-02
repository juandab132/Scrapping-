// ─────────────────────────────────────────────────────────────────────────────
//  PASO 2 — Scraper de Communications de AccuLynx (con lista reanudable).
//
//  Estrategia anti-Cloudflare: NO llamamos la API "a pelo". Cargamos tu sesión
//  y ejecutamos los fetch DENTRO del navegador ya logueado (page.evaluate), así
//  Cloudflare lo ve como tráfico legítimo.
//
//  Novedades de robustez:
//   - La LISTA de jobs se intenta traer en UNA sola petición (loadAll=true).
//     Si no, cae a paginado REANUDABLE (retoma desde la última página, no de 1).
//   - Una vez la lista está completa, NO se vuelve a pedir (queda en disco).
//   - El bajado de mensajes ya era reanudable (done-jobs.json).
//
//  Uso:  npm run scrape   (antes: npm run login)
// ─────────────────────────────────────────────────────────────────────────────

import { chromium, type Page } from 'playwright';
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { CONFIG } from './config.js';

// Opciones nuevas con valor por defecto (así tu config.ts actual sirve igual).
const USE_LOAD_ALL: boolean = (CONFIG as any).useLoadAll ?? true;
const LIST_PROGRESS_FILE: string =
  (CONFIG as any).listProgressFile ?? './out/list-progress.json';

// ── Tipos mínimos ─────────────────────────────────────────────────────────────
interface JobListItem {
  Id: string;
  Type: string; // "Job" | "Lead"
  Name: string;
  JobNameWithJobNumber?: string;
  FullAddress?: string;
  CreatedDate?: string;
  LastTouchedUTC?: string;
}

interface Preview {
  PreviewId: string;
  ThreadId: string;
  Type: { Name: string; Value: number };
  Timestamp: string;
  MessageCount: number;
  HasAttachments: boolean;
  Data?: { Subject?: string; BodyPreview?: string };
}

interface ListProgress {
  lastPage: number; // última página paginada completada
  complete: boolean; // true = la lista ya está entera en disco
  startedPaged: boolean; // true = ya estamos en modo paginado (no reintentar loadAll)
}

// ── Helpers de disco ──────────────────────────────────────────────────────────
function ensureDirs() {
  mkdirSync(CONFIG.outDir, { recursive: true });
  mkdirSync(dirname(CONFIG.storageStatePath), { recursive: true });
}

function loadCheckpoint(): Set<string> {
  if (!existsSync(CONFIG.checkpointFile)) return new Set();
  try {
    const arr = JSON.parse(readFileSync(CONFIG.checkpointFile, 'utf8'));
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveCheckpoint(done: Set<string>) {
  writeFileSync(CONFIG.checkpointFile, JSON.stringify([...done], null, 2));
}

function loadJobsIndex(): JobListItem[] {
  if (!existsSync(CONFIG.jobsIndexFile)) return [];
  try {
    const arr = JSON.parse(readFileSync(CONFIG.jobsIndexFile, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveJobsIndex(items: JobListItem[]) {
  // Dedup por Id (por si una página se guardó dos veces al reanudar).
  const map = new Map<string, JobListItem>();
  for (const it of items) map.set(it.Id, it);
  writeFileSync(
    CONFIG.jobsIndexFile,
    JSON.stringify([...map.values()], null, 2),
  );
}

function loadListProgress(): ListProgress {
  if (!existsSync(LIST_PROGRESS_FILE)) {
    return { lastPage: 0, complete: false, startedPaged: false };
  }
  try {
    const p = JSON.parse(readFileSync(LIST_PROGRESS_FILE, 'utf8'));
    return {
      lastPage: p.lastPage ?? 0,
      complete: !!p.complete,
      startedPaged: !!p.startedPaged,
    };
  } catch {
    return { lastPage: 0, complete: false, startedPaged: false };
  }
}

function saveListProgress(p: ListProgress) {
  writeFileSync(LIST_PROGRESS_FILE, JSON.stringify(p, null, 2));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Fetch DENTRO de la página (pasa Cloudflare) ───────────────────────────────
async function apiFetch<T>(
  page: Page,
  path: string,
  init: { method: string; body?: unknown },
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= CONFIG.maxRetries; attempt++) {
    try {
      const result = await page.evaluate(
        async ({ path, init, tz }) => {
          const res = await fetch(path, {
            method: init.method,
            headers: {
              'accept': 'application/json, text/plain, */*',
              'content-type': 'application/json',
              'x-device-time-zone': tz,
            },
            body: init.body ? JSON.stringify(init.body) : undefined,
            credentials: 'include',
          });
          const text = await res.text();
          return { ok: res.ok, status: res.status, text };
        },
        { path, init, tz: CONFIG.deviceTimeZone },
      );

      if (!result.ok) {
        if (result.status === 401 || result.status === 403) {
          throw new Error(
            `HTTP ${result.status} — sesión caduca o Cloudflare bloqueó. ` +
              `Vuelve a correr "npm run login".`,
          );
        }
        throw new Error(`HTTP ${result.status} en ${path}`);
      }
      return JSON.parse(result.text) as T;
    } catch (e) {
      lastErr = e;
      const backoff = 800 * attempt;
      console.warn(
        `   ⚠️  intento ${attempt}/${CONFIG.maxRetries} falló (${path}). ` +
          `Reintento en ${backoff}ms…`,
      );
      await sleep(backoff);
    }
  }
  throw lastErr;
}

// ── Payload de filtros para /previews (sin filtrar = trae TODO) ───────────────
function previewsBody(page: number) {
  return {
    Page: page,
    Filters: [
      {
        Name: 'Search',
        Type: 3,
        Properties: [
          { Name: 'subject', Nested: false },
          { Name: 'plainTextContent', Nested: false },
          { Name: 'attachments.name', Nested: false },
        ],
        OptionsLabel: '',
        LabelPrefix: '',
        Options: [],
        SelectedOptions: [],
      },
      {
        Name: 'Tags',
        Type: 2,
        Properties: [{ Name: 'tags.name.keyword', Nested: false }],
        OptionsLabel: 'Tags',
        LabelPrefix: '',
        Options: [],
        SelectedOptions: [],
      },
      {
        Name: 'Has Attachments',
        Type: 1,
        Properties: [{ Name: 'attachments', Nested: true }],
        OptionsLabel: '',
        LabelPrefix: '',
        Options: [],
        SelectedOptions: [],
      },
      {
        Name: 'Date Range',
        Type: 4,
        Properties: [{ Name: 'createdDate', Nested: false }],
        OptionsLabel: '',
        LabelPrefix: '',
        Options: [],
        SelectedOptions: [],
      },
      {
        Name: 'Sent From',
        Type: 2,
        Properties: [{ Name: 'creator.id', Nested: false }],
        OptionsLabel: 'People',
        LabelPrefix: 'From',
        Options: [],
        SelectedOptions: [],
      },
      {
        Name: 'Sent To',
        Type: 2,
        Properties: [
          { Name: 'recipients.id', Nested: true },
          { Name: 'recipients.email.keyword', Nested: true },
          { Name: 'recipients.phoneNumber', Nested: true },
        ],
        OptionsLabel: 'People',
        LabelPrefix: 'To',
        Options: [],
        SelectedOptions: [],
      },
    ],
  };
}

// ── ¿El job entra en la ventana de fecha? ─────────────────────────────────────
function makeInWindow() {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - CONFIG.monthsBack);
  return (it: JobListItem): boolean => {
    if (!CONFIG.includeLeads && it.Type === 'Lead') return false;
    const dateStr =
      CONFIG.dateField === 'created' ? it.CreatedDate : it.LastTouchedUTC;
    const d = dateStr ? new Date(dateStr) : null;
    return d ? d >= cutoff : false;
  };
}

// ── 1) Lista de jobs en la ventana (REANUDABLE) ───────────────────────────────
async function fetchJobsInWindow(page: Page): Promise<JobListItem[]> {
  const progress = loadListProgress();
  const inWindow = makeInWindow();

  // (A) Si ya la teníamos completa, la reusamos SIN pedir nada a la red.
  if (progress.complete) {
    const cached = loadJobsIndex();
    if (cached.length) {
      console.log(
        `\n📋 Lista ya completa en disco: ${cached.length} jobs. ` +
          `(No se vuelve a pedir.)\n`,
      );
      return cached;
    }
  }

  // (B) Intento en UNA sola petición con loadAll=true (evita 170 páginas).
  if (USE_LOAD_ALL && !progress.startedPaged && progress.lastPage === 0) {
    console.log('\n📋 Intentando traer TODA la lista en una sola petición…');
    try {
      const qs =
        `loadAll=true&onlyBalanceDue=false&onlyWatchList=false` +
        `&page=1&query=&sort=milestoneStart%7Cdesc&type=2`;
      const data = await apiFetch<{
        TotalRecords: number;
        results: JobListItem[];
      }>(page, `/api/joblist?${qs}`, { method: 'GET' });

      const results = data.results ?? [];
      // Si trajo bastantes de una (no solo 20), asumimos que loadAll funcionó.
      if (results.length > 40) {
        const picked = results.filter(inWindow);
        saveJobsIndex(picked);
        saveListProgress({ lastPage: 0, complete: true, startedPaged: false });
        console.log(
          `✅ loadAll funcionó: ${results.length} totales, ` +
            `${picked.length} en la ventana. Índice guardado.\n`,
        );
        return loadJobsIndex();
      }
      console.log(
        `   loadAll devolvió solo ${results.length}; uso modo paginado.`,
      );
    } catch (e) {
      console.warn(
        `   loadAll falló (${(e as Error).message}); uso modo paginado.`,
      );
    }
  }

  // (C) Paginado REANUDABLE: retoma desde la última página completada.
  let picked = loadJobsIndex(); // lo ya rescatado en corridas previas
  let pageNum = progress.lastPage + 1;
  let totalRecords = Infinity;

  console.log(
    `\n📋 Lista paginada (últimos ${CONFIG.monthsBack} meses, ` +
      `por ${CONFIG.dateField}). Retomo desde la página ${pageNum}.`,
  );

  // Marcamos que ya estamos en modo paginado (para no reintentar loadAll).
  saveListProgress({
    lastPage: progress.lastPage,
    complete: false,
    startedPaged: true,
  });

  while (true) {
    const qs =
      `loadAll=false&onlyBalanceDue=false&onlyWatchList=false` +
      `&page=${pageNum}&query=&sort=milestoneStart%7Cdesc&type=2`;
    const data = await apiFetch<{
      TotalRecords: number;
      results: JobListItem[];
    }>(page, `/api/joblist?${qs}`, { method: 'GET' });

    totalRecords = data.TotalRecords ?? 0;
    const results = data.results ?? [];
    if (results.length === 0) break;

    let pageAllOld = true;
    for (const it of results) {
      if (inWindow(it)) {
        picked.push(it);
        pageAllOld = false;
      }
    }

    // Guardamos progreso DESPUÉS de cada página (reanudable de verdad).
    saveJobsIndex(picked);
    saveListProgress({ lastPage: pageNum, complete: false, startedPaged: true });

    console.log(
      `   página ${pageNum}: ${results.length} items, ` +
        `${picked.length} en ventana (de ${totalRecords} totales)`,
    );

    // Si toda la página quedó fuera (orden por actividad desc) → cortamos.
    if (pageAllOld && CONFIG.dateField === 'lastTouched' && pageNum > 1) {
      console.log('   ⏹️  Página completa fuera de ventana → fin de la lista.');
      break;
    }

    // ¿Ya recorrimos todos los registros?
    if (pageNum * 20 >= totalRecords) break;

    pageNum++;
    await sleep(CONFIG.pauseBetweenListPagesMs);
  }

  saveJobsIndex(picked);
  saveListProgress({ lastPage: pageNum, complete: true, startedPaged: true });
  const finalPicked = loadJobsIndex();
  console.log(
    `✅ Lista completa: ${finalPicked.length} jobs/leads en la ventana. ` +
      `Índice → ${CONFIG.jobsIndexFile}\n`,
  );
  return finalPicked;
}

// ── 2) Previews (threads) de un job, paginado ─────────────────────────────────
async function fetchPreviews(page: Page, jobId: string): Promise<Preview[]> {
  const all: Preview[] = [];
  let p = 1;
  while (true) {
    const data = await apiFetch<{
      Previews: Preview[];
      Paging: { HasMoreRecords: boolean };
    }>(page, `/api/v4/jobs/${jobId}/communications/previews`, {
      method: 'POST',
      body: previewsBody(p),
    });
    const previews = data.Previews ?? [];
    all.push(...previews);
    if (!data.Paging?.HasMoreRecords) break;
    p++;
    await sleep(CONFIG.pauseBetweenThreadsMs);
  }
  return all;
}

// ── 3) Detalle completo de un thread (HTML incluido) + meta ───────────────────
async function fetchThread(page: Page, jobId: string, prev: Preview) {
  const body = {
    CommunicationType: { Name: prev.Type.Name, Value: prev.Type.Value },
    SearchTerm: '',
  };
  const detail = await apiFetch<unknown>(
    page,
    `/api/v4/jobs/${jobId}/communications/thread/${prev.ThreadId}`,
    { method: 'POST', body },
  );

  let meta: unknown = null;
  try {
    meta = await apiFetch<unknown>(
      page,
      `/api/v4/jobs/${jobId}/communications/thread/${prev.ThreadId}/meta`,
      { method: 'POST', body: { SearchTerm: '' } },
    );
  } catch {
    meta = null;
  }

  return { detail, meta };
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  ensureDirs();

  if (!existsSync(CONFIG.storageStatePath)) {
    console.error(
      `\n❌ No hay sesión guardada (${CONFIG.storageStatePath}).\n` +
        `   Corre primero:  npm run login\n`,
    );
    process.exit(1);
  }

  const done = loadCheckpoint();
  console.log(`\n🔁 Reanudable: ${done.size} jobs ya completados se saltarán.`);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    storageState: CONFIG.storageStatePath,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
    viewport: { width: 1360, height: 900 },
  });
  const page = await context.newPage();

  await page.goto(`${CONFIG.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' });
  await sleep(2000);

  if (/login|signin/i.test(page.url())) {
    console.error(
      '\n❌ Parece que la sesión caducó (estás en login). ' +
        'Corre "npm run login" de nuevo.\n',
    );
    await browser.close();
    process.exit(1);
  }

  // 1) Lista de jobs (reanudable). Si se corta acá, al reanudar sigue donde iba.
  let jobs: JobListItem[];
  try {
    jobs = await fetchJobsInWindow(page);
  } catch (e) {
    console.error(
      `\n🛑 Se cortó armando la lista: ${(e as Error).message}\n` +
        `   El progreso de la lista quedó guardado. Espera un rato, corre ` +
        `"npm run login" y luego "npm run scrape" — RETOMA la lista donde iba.\n`,
    );
    await browser.close();
    process.exit(1);
  }

  let totalThreads = 0;
  let processedJobs = 0;

  for (const job of jobs) {
    if (done.has(job.Id)) continue;

    processedJobs++;
    const label = job.JobNameWithJobNumber || job.Name || job.Id;
    console.log(
      `\n[${processedJobs}/${jobs.length}] ${label} (${job.Type}) — ${job.Id}`,
    );

    try {
      const previews = await fetchPreviews(page, job.Id);
      console.log(`   ${previews.length} threads`);

      for (const prev of previews) {
        if (
          CONFIG.onlyTypes.length > 0 &&
          !CONFIG.onlyTypes.includes(prev.Type.Value)
        ) {
          continue;
        }

        const { detail, meta } = await fetchThread(page, job.Id, prev);

        const record = {
          job: {
            id: job.Id,
            type: job.Type,
            name: job.Name,
            label,
            address: job.FullAddress ?? null,
          },
          preview: prev,
          detail,
          meta,
          scrapedAt: new Date().toISOString(),
        };
        appendFileSync(CONFIG.threadsFile, JSON.stringify(record) + '\n');
        totalThreads++;

        await sleep(CONFIG.pauseBetweenThreadsMs);
      }

      done.add(job.Id);
      saveCheckpoint(done);
    } catch (e) {
      console.error(
        `   ❌ Error en el job ${job.Id}: ${(e as Error).message}. ` +
          `NO lo marco como hecho; se reintenta al reanudar.`,
      );
      if (/401|403|caduc|Cloudflare/i.test((e as Error).message)) {
        console.error(
          '\n🛑 Bloqueo/expiración detectado. Guardo progreso y salgo. ' +
            'Espera un rato, corre "npm run login" y luego "npm run scrape".\n',
        );
        break;
      }
    }

    await sleep(CONFIG.pauseBetweenJobsMs);
  }

  console.log(
    `\n✅ Corrida terminada. Jobs procesados: ${processedJobs}. ` +
      `Threads guardados esta vez: ${totalThreads}.`,
  );
  console.log(`   Datos → ${CONFIG.threadsFile}`);
  console.log(`   Reanudable vía → ${CONFIG.checkpointFile}\n`);

  await browser.close();
}

main().catch((e) => {
  console.error('Error fatal:', e);
  process.exit(1);
});