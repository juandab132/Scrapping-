// ─────────────────────────────────────────────────────────────────────────────
//  PASO 1 — Login manual (una sola vez, o cuando caduque la sesión).
//
//  Abre un Chromium visible, TÚ inicias sesión a mano en AccuLynx (incluyendo
//  el reto de Cloudflare si aparece), y cuando estés dentro presionas ENTER en
//  la terminal. El script guarda tus cookies en session/storageState.json para
//  que el scraper las reutilice sin volver a loguearte.
//
//  Uso:  npm run login
// ─────────────────────────────────────────────────────────────────────────────

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { CONFIG } from './config.js';

function waitForEnter(msg: string): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) =>
    rl.question(msg, () => {
      rl.close();
      resolve();
    }),
  );
}

async function main() {
  mkdirSync(dirname(CONFIG.storageStatePath), { recursive: true });

  // headless:false → navegador visible para que inicies sesión tú mismo.
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    // Un user-agent normal ayuda a no verse como bot.
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
    viewport: { width: 1360, height: 900 },
  });
  const page = await context.newPage();

  await page.goto(`${CONFIG.baseUrl}/`, { waitUntil: 'domcontentloaded' });

  console.log('\n────────────────────────────────────────────────────────');
  console.log('  Inicia sesión EN LA VENTANA que se abrió.');
  console.log('  Resuelve el Cloudflare si aparece y entra al dashboard.');
  console.log('  Cuando ya estés DENTRO de AccuLynx, vuelve aquí y');
  console.log('  presiona ENTER para guardar la sesión.');
  console.log('────────────────────────────────────────────────────────\n');

  await waitForEnter('👉 Presiona ENTER cuando ya estés logueado... ');

  await context.storageState({ path: CONFIG.storageStatePath });
  console.log(`\n✅ Sesión guardada en ${CONFIG.storageStatePath}`);
  console.log('   Ya puedes correr:  npm run scrape\n');

  await browser.close();
}

main().catch((e) => {
  console.error('Error en login:', e);
  process.exit(1);
});
