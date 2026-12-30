import fs from 'node:fs';
import path from 'node:path';
import { GAMES_PATH, loadConfig, loadGames, saveGames, slugify } from './store.mjs';

const SECTION_MAP = new Map([
  ['favorite game', 'favorite'],
  ['active play log', 'active'],
  ['uninstalled log', 'uninstalled'],
  ['retired & history log', 'retired'],
  ['completion archive', 'completed'],
  ['planning to play', 'planned']
]);

const KNOWN_EXES = {
  'the-finals': ['discovery.exe'],
  'the-king-of-fighters-xv': ['kofxv-win64-shipping.exe', 'kofxv.exe'],
  'fatal-fury-city-of-the-wolves': ['cotw-win64-shipping.exe', 'fatalfurycotw.exe'],
  'tomb-raider': ['tombraider.exe'],
  'shadow-of-the-tomb-raider': ['sottr.exe'],
  'sekiro-shadows-die-twice': ['sekiro.exe'],
  'wuchang-fallen-feathers': ['project_plague-win64-shipping.exe', 'wuchang.exe'],
  'lords-of-the-fallen': ['lotf2-win64-shipping.exe', 'lotf2.exe'],
  'mortal-shell-ii': ['mortalshell2-win64-shipping.exe', 'mortalshell2.exe'],
  'red-dead-redemption-2': ['rdr2.exe'],
  'stardew-valley': ['stardew valley.exe'],
  'marvel-cosmic-invasion': ['cosmicinvasion.exe'],
  'peak': ['peak.exe'],
  'r-e-p-o': ['repo.exe'],
  'content-warning': ['content warning.exe'],
  'palworld': ['palworld-win64-shipping.exe'],
  'roblox': ['robloxplayerbeta.exe'],
  'minecraft': ['minecraft.windows.exe', 'javaw.exe'],
  'rubber-bandits': ['rubber bandits.exe'],
  'dragon-ball-sparking-zero': ['sparkingzero-win64-shipping.exe'],
  'assassin-s-creed-odyssey': ['acodyssey.exe'],
  'assassin-s-creed-shadows': ['acshadows.exe'],
  'wo-long-fallen-dynasty': ['wolong.exe'],
  'lies-of-p': ['lop-win64-shipping.exe'],
  'elden-ring': ['eldenring.exe'],
  'grand-theft-auto-v': ['gta5.exe', 'gta5_enhanced.exe'],
  'dragon-ball-fighterz': ['dbfz.exe', 'red-win64-shipping.exe'],
  'guilty-gear-strive': ['ggst-win64-shipping.exe'],
  'street-fighter-6': ['streetfighter6.exe']
};

function decodeHtml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function parseMyGamesMarkdown() {
  const cfg = loadConfig();
  if (!cfg.vaultRepo) return [];
  const mdPath = path.join(cfg.vaultRepo, 'content', 'my-games.md');
  if (!fs.existsSync(mdPath)) return [];

  const raw = fs.readFileSync(mdPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  let currentSection = null;
  const parsed = [];

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      currentSection = SECTION_MAP.get(h2[1].trim().toLowerCase()) || null;
      continue;
    }
    if (!currentSection || !line.startsWith('<div class="game-card">')) continue;

    const titleM = line.match(/<div class="game-title"><a [^>]*>([^<]+)<\/a><\/div>/);
    const urlM = line.match(/class="game-store-btn" href="([^"]+)"/);
    const imgM = line.match(/<img class="game-thumb" src="([^"]+)"/);
    const fallbackM = line.match(/class="game-thumb-link game-thumb-fallback"[^>]*><span>([^<]+)<\/span>/);
    const noteM = line.match(/<p class="game-note">(.*?)<\/p>/);

    const pills = [...line.matchAll(/<span class="game-pill([^"]*)">([^<]+)<\/span>/g)];
    let platform = '';
    let rating = '';
    let status = '';
    for (const p of pills) {
      const cls = p[1];
      const val = decodeHtml(p[2]);
      if (cls.includes('game-rating')) rating = val;
      else if (cls.includes('game-status')) status = val;
      else if (!cls.includes('game-playtime')) platform = val;
    }

    const title = decodeHtml(titleM?.[1] || 'Unknown Game');
    const storeUrl = decodeHtml(urlM?.[1] || '');
    const headerImage = decodeHtml(imgM?.[1] || '');
    const fallbackLabel = decodeHtml(fallbackM?.[1] || '');
    const appIdM = storeUrl.match(/store\.steampowered\.com\/app\/(\d+)/);
    const steamAppId = appIdM ? Number(appIdM[1]) : null;
    const baseSlug = slugify(title);
    const id = `${currentSection === 'favorite' ? 'fav-' : ''}${baseSlug}`;

    parsed.push({
      id,
      slug: baseSlug,
      title,
      section: currentSection,
      platform,
      rating,
      status,
      note: noteM ? decodeHtml(noteM[1].replace(/<[^>]+>/g, '')) : '',
      noteHtml: noteM ? noteM[1] : '',
      steamAppId,
      headerImage,
      storeUrl,
      fallbackLabel: fallbackLabel || title.toUpperCase(),
      storeButton: steamAppId ? 'Steam ↗' : (line.match(/class="game-store-btn"[^>]*>([^<]+)<\/a>/)?.[1] || 'Official Site ↗'),
      exeNames: KNOWN_EXES[baseSlug] || [],
      installDirs: [],
      playtimeSeconds: 0,
      sessionCount: 0,
      lastPlayedAt: null,
      autoDetected: false,
      ignored: false
    });
  }
  return parsed;
}

export function ensureSeeded() {
  const existing = loadGames();
  if (existing.length > 0) return existing;
  const seeded = parseMyGamesMarkdown();
  if (seeded.length > 0) saveGames(seeded);
  return seeded;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const res = ensureSeeded();
  console.log(`Seeded ${res.length} entries into ${GAMES_PATH}`);
}
