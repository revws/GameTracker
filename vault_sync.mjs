import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, loadGames, saveGames, slugify, computeVaultStats } from './store.mjs';

const execFileAsync = promisify(execFile);

const SECTION_HEADINGS = new Map([
  ['favorite game', 'favorite'],
  ['active play log', 'active'],
  ['uninstalled log', 'uninstalled'],
  ['retired & history log', 'retired'],
  ['completion archive', 'completed'],
  ['planning to play', 'planned']
]);

function decodeHtml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parsePlaytimeLabel(label) {
  const s = String(label || '').trim().toLowerCase();
  const hrM = s.match(/([\d.]+)\s*hrs?/);
  if (hrM) return Math.round(parseFloat(hrM[1]) * 3600);
  const minM = s.match(/([\d.]+)\s*m\b/);
  if (minM) return Math.round(parseFloat(minM[1]) * 60);
  return 0;
}

function resolveBroadcastPath(repo) {
  const direct = path.join(repo, 'static', 'broadcast.json');
  if (fs.existsSync(direct)) return direct;
  const themesDir = path.join(repo, 'themes');
  if (fs.existsSync(themesDir)) {
    try {
      for (const d of fs.readdirSync(themesDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const cand = path.join(themesDir, d.name, 'static', 'broadcast.json');
        const staticDir = path.join(themesDir, d.name, 'static');
        if (fs.existsSync(cand) || fs.existsSync(staticDir)) return cand;
      }
    } catch {}
  }
  return direct;
}

export function parseVaultDocument(raw) {
  const entries = [];
  const tokenRegex = /(?:^##\s+([^\r\n]+)|<h2[^>]*>\s*([^<\r\n]+)|<div class="game-card">.*?<\/div><\/div><\/div>)/gms;
  let currentSection = null;
  for (const m of raw.matchAll(tokenRegex)) {
    if (m[1] || m[2]) {
      const heading = (m[1] || m[2]).trim().toLowerCase();
      if (SECTION_HEADINGS.has(heading)) currentSection = SECTION_HEADINGS.get(heading);
      else if (heading === 'recently played') currentSection = null;
      continue;
    }
    const card = m[0];
    if (!currentSection) continue;

    const titleM = card.match(/<div class="game-title"><a [^>]*>([^<]+)<\/a><\/div>/);
    const urlM = card.match(/class="game-store-btn" href="([^"]+)"/);
    const imgM = card.match(/<img class="game-thumb" src="([^"]+)"/);
    const fallbackM = card.match(/class="game-thumb-link game-thumb-fallback"[^>]*><span>([^<]+)<\/span>/);
    const noteM = card.match(/<p class="game-note">(.*?)<\/p>/);
    const pills = [...card.matchAll(/<span class="game-pill([^"]*)">([^<]+)<\/span>/g)];

    let platform = '';
    let rating = '';
    let status = '';
    let playtimeSeconds = 0;
    for (const p of pills) {
      const cls = p[1];
      const val = decodeHtml(p[2]);
      if (cls.includes('game-rating')) rating = val;
      else if (cls.includes('game-status')) status = val;
      else if (cls.includes('game-playtime')) playtimeSeconds = parsePlaytimeLabel(val);
      else platform = val;
    }

    const title = decodeHtml(titleM?.[1] || '');
    if (!title) continue;
    const storeUrl = decodeHtml(urlM?.[1] || '');
    const headerImage = decodeHtml(imgM?.[1] || '');
    const fallbackLabel = decodeHtml(fallbackM?.[1] || title.toUpperCase());
    const appIdM = storeUrl.match(/store\.steampowered\.com\/app\/(\d+)/);
    const steamAppId = appIdM ? Number(appIdM[1]) : null;
    const baseSlug = slugify(title);

    entries.push({
      id: `${currentSection === 'favorite' ? 'fav-' : ''}${baseSlug}`,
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
      fallbackLabel,
      storeButton: steamAppId ? 'Steam ↗' : (card.match(/class="game-store-btn"[^>]*>([^<]+)<\/a>/)?.[1] || 'Official Site ↗'),
      playtimeSeconds
    });
  }
  return entries;
}

function canonicalSlug(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/-(goty|game-of-the-year|definitive|enhanced|revenge|complete|ultimate|deluxe|standard)(-edition)?$/g, '')
    .replace(/-shadows-die-twice-goty-edition$/g, '')
    .replace(/-(win64-shipping|x64)$/g, '');
}

export async function pullFromVault() {
  const cfg = loadConfig();
  let raw = '';
  let source = '';

  const ghMatch = String(cfg.vaultRepo || '').trim().match(/^https?:\/\/github\.com\/([^/]+)\/([^/.?#]+)/i);

  if (cfg.vaultRepo && !ghMatch && fs.existsSync(cfg.vaultRepo)) {
    try {
      await execFileAsync('git', ['-C', cfg.vaultRepo, 'pull', '--rebase', 'origin', 'main']);
    } catch {}
    const targetMd = path.join(cfg.vaultRepo, 'content', 'my-games.md');
    if (fs.existsSync(targetMd)) {
      raw = fs.readFileSync(targetMd, 'utf8');
      source = 'Git repo (content/my-games.md)';
    }
  } else if (ghMatch) {
    for (const branch of ['main', 'master']) {
      try {
        const res = await fetch(`https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${branch}/content/my-games.md`);
        if (res.ok) {
          raw = await res.text();
          source = `GitHub (${ghMatch[1]}/${ghMatch[2]})`;
          break;
        }
      } catch {}
    }
  }

  if (!raw && cfg.livePageUrl) {
    try {
      const res = await fetch(cfg.livePageUrl);
      if (res.ok) {
        raw = await res.text();
        source = cfg.livePageUrl;
      }
    } catch (e) {
      return { ok: false, error: `Could not reach ${cfg.livePageUrl}: ${e.message}` };
    }
  }

  if (!raw) return { ok: false, error: 'No Vault repo or livePageUrl configured' };

  const remoteEntries = parseVaultDocument(raw);
  const games = loadGames();
  let added = 0;
  let updated = 0;

  for (const r of remoteEntries) {
    const rCanon = canonicalSlug(r.slug);
    const match = games.find(g => {
      const sameSec = g.section === r.section || (r.section !== 'favorite' && g.section !== 'favorite');
      if (!sameSec) return false;
      if (g.slug === r.slug) return true;
      if (r.steamAppId && g.steamAppId && Number(g.steamAppId) === Number(r.steamAppId)) return true;
      const gCanon = canonicalSlug(g.slug);
      return Boolean(rCanon && gCanon && (gCanon === rCanon || (r.section !== 'favorite' && g.autoDetected && gCanon.startsWith(rCanon))));
    });
    if (match) {
      let dirty = false;
      if ((r.playtimeSeconds || 0) > (match.playtimeSeconds || 0)) {
        match.playtimeSeconds = r.playtimeSeconds;
        dirty = true;
      }
      if (r.title && match.autoDetected && match.title !== r.title) { match.title = r.title; match.slug = r.slug; match.autoDetected = false; dirty = true; }
      if (r.section && match.section !== r.section && (r.section !== 'favorite' && match.section !== 'favorite')) { match.section = r.section; dirty = true; }
      if (r.rating && match.rating !== r.rating) { match.rating = r.rating; dirty = true; }
      if (r.status && match.status !== r.status) { match.status = r.status; dirty = true; }
      if (r.note && match.note !== r.note) { match.note = r.note; match.noteHtml = r.noteHtml; dirty = true; }
      if (r.headerImage && !match.headerImage) { match.headerImage = r.headerImage; dirty = true; }
      if (r.storeUrl && !match.storeUrl) { match.storeUrl = r.storeUrl; dirty = true; }
      if (r.steamAppId && !match.steamAppId) { match.steamAppId = r.steamAppId; dirty = true; }
      if (dirty) updated++;
    } else {
      games.push({
        ...r,
        exeNames: [],
        installDirs: [],
        sessionCount: 0,
        lastPlayedAt: null,
        autoDetected: false,
        ignored: false
      });
      added++;
    }
  }

  saveGames(games);
  return { ok: true, source, pulled: remoteEntries.length, added, updated, message: `Pulled from ${source} (+${added} new, ${updated} updated)` };
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatPlaytime(seconds) {
  const sec = Number(seconds || 0);
  if (sec < 60) return '';
  if (sec < 3600) return `${Math.round(sec / 60)}m played`;
  return `${(sec / 3600).toFixed(1)} hrs`;
}

function formatLocalIso(d = new Date()) {
  const ms = d.getTime() - d.getTimezoneOffset() * 60000;
  return new Date(ms).toISOString().slice(0, 19);
}

function renderCards(items) {
  return `<div class="games-grid">\n` + items.map(item => {
    const url = item.storeUrl || (item.steamAppId ? `https://store.steampowered.com/app/${item.steamAppId}/` : '#');
    const thumb = item.headerImage
      ? `<a class="game-thumb-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img class="game-thumb" src="${esc(item.headerImage)}" alt="${esc(item.title)}" loading="lazy" width="460" height="215" /></a>`
      : `<a class="game-thumb-link game-thumb-fallback" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span>${esc(item.fallbackLabel || item.title.toUpperCase())}</span></a>`;

    const metaParts = [];
    if (item.platform) metaParts.push(`<span class="game-pill">${esc(item.platform)}</span>`);
    if (item.rating) metaParts.push(`<span class="game-pill game-rating">${esc(item.rating)}</span>`);
    if (item.status) metaParts.push(`<span class="game-pill game-status">${esc(item.status)}</span>`);
    const pt = formatPlaytime(item.playtimeSeconds);
    if (pt) metaParts.push(`<span class="game-pill game-playtime">${esc(pt)}</span>`);

    const metaHtml = metaParts.length ? `<div class="game-meta">${metaParts.join('')}</div>` : '';
    const noteBody = item.noteHtml || (item.note ? esc(item.note) : '');
    const noteHtml = noteBody ? `<p class="game-note">${noteBody}</p>` : '';
    const btnText = item.storeButton || (item.steamAppId ? 'Steam ↗' : 'Official Site ↗');

    return `<div class="game-card">${thumb}<div class="game-body"><div class="game-title"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a></div>${metaHtml}${noteHtml}<div class="game-actions"><a class="game-store-btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(btnText)}</a></div></div></div>`;
  }).join('\n') + `\n</div>`;
}

export function buildMyGamesMarkdown(games) {
  const visible = games.filter(g => !g.ignored);
  const bySection = sec => visible.filter(g => g.section === sec);

  const { uniqueGames, totalHours } = computeVaultStats(visible);
  const recentlyPlayed = uniqueGames
    .filter(g => g.lastPlayedAt && (g.playtimeSeconds || 0) >= 60)
    .sort((a, b) => new Date(b.lastPlayedAt) - new Date(a.lastPlayedAt))
    .slice(0, 8);

  const recentlyPlayedSection = recentlyPlayed.length
    ? `\n## Recently Played\n\n${renderCards(recentlyPlayed)}\n\n---\n`
    : '';

  return `---
title: "Gaming Vault"
description: "Hardware specs, active titles, favorite games, playtime, and completion logs."
date: 2026-08-09
lastmod: ${formatLocalIso()}
draft: false
tags: ["Gaming", "Hardware", "Backlog", "Steam"]
images: ["/img/my-games-social.jpg"]
showToc: true
TocOpen: false
---

<style>
.post:has(.games-grid) {
  max-width: 1120px !important;
}
.specs-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: 1rem;
  margin: 1.25rem 0 2rem;
}
.spec-card {
  display: flex;
  align-items: center;
  gap: 0.9rem;
  padding: 1rem 1.1rem;
  border-radius: 12px;
  border: 1px solid rgba(59, 149, 227, 0.25);
  background: linear-gradient(145deg, rgba(22, 30, 46, 0.92), rgba(13, 18, 28, 0.95));
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}
.spec-card:hover {
  transform: translateY(-2px);
  border-color: #3b95e3;
  box-shadow: 0 10px 26px rgba(59, 149, 227, 0.2);
}
.spec-icon {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(59, 149, 227, 0.14);
  color: #7cc4fa;
  border: 1px solid rgba(59, 149, 227, 0.3);
}
.spec-info {
  min-width: 0;
}
.spec-label {
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #94a3b8;
  margin-bottom: 0.15rem;
}
.spec-value {
  font-size: 0.98rem;
  font-weight: 700;
  color: #f8fafc;
  line-height: 1.25;
}
.spec-sub {
  font-size: 0.76rem;
  color: #6ee7b7;
  margin-top: 0.18rem;
}
.games-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(230px, 100%), 1fr));
  gap: 1.1rem;
  margin: 1.25rem 0 2rem;
}
.game-card {
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.03);
  transition: transform 0.2s ease, border-color 0.2s ease;
}
.game-card:hover {
  transform: translateY(-2px);
  border-color: #3b95e3;
}
.game-thumb-link {
  display: block;
  width: 100%;
  aspect-ratio: 460 / 215;
  overflow: hidden;
  background: #14171f;
  text-decoration: none;
}
.game-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  margin: 0;
}
.game-thumb-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #1b2230 0%, #0f141d 100%);
  color: #8fb8e8;
  font-weight: 700;
  font-size: 0.85rem;
  letter-spacing: 0.06em;
  text-align: center;
  padding: 0.75rem;
}
.game-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 0.75rem 0.85rem;
  gap: 0.45rem;
}
.game-title {
  font-weight: 700;
  font-size: 0.96rem;
  line-height: 1.3;
}
.game-title a {
  text-decoration: none;
  color: inherit;
}
.game-title a:hover {
  color: #3b95e3;
}
.game-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.game-pill {
  font-size: 0.72rem;
  font-weight: 600;
  padding: 0.15rem 0.45rem;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}
.game-rating {
  background: rgba(59, 149, 227, 0.18);
  color: #7cc4fa;
}
.game-status {
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
}
.game-playtime {
  background: rgba(245, 158, 11, 0.18);
  color: #fcd34d;
}
.game-note {
  font-size: 0.8rem;
  line-height: 1.4;
  opacity: 0.85;
  margin: 0;
}
.game-actions {
  margin-top: auto;
  padding-top: 0.35rem;
}
.game-store-btn {
  display: inline-block;
  font-size: 0.78rem;
  font-weight: 600;
  padding: 0.3rem 0.65rem;
  border-radius: 6px;
  border: 1px solid rgba(59, 149, 227, 0.45);
  color: #7cc4fa !important;
  text-decoration: none !important;
  transition: background 0.2s ease, color 0.2s ease;
}
.game-store-btn:hover {
  background: #3b95e3;
  color: #ffffff !important;
}
@media (max-width: 540px) {
  .games-grid {
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 0.75rem;
  }
}
.vault-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
  margin: 0.75rem 0 1.25rem;
}
.vault-view-toggle {
  display: inline-flex !important;
  align-items: center !important;
  gap: 3px !important;
  padding: 3px !important;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  box-sizing: border-box;
  line-height: 1 !important;
}
.vault-view-toggle button {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 0.35rem !important;
  margin: 0 !important;
  height: 32px !important;
  min-height: 32px !important;
  max-height: 32px !important;
  background: transparent;
  color: inherit;
  border: 0 !important;
  border-radius: 999px !important;
  padding: 0 14px !important;
  font-size: 0.8rem !important;
  font-weight: 600 !important;
  line-height: 1 !important;
  cursor: pointer;
  transition: background 0.18s ease, color 0.18s ease;
}
.vault-view-toggle button svg {
  display: block;
  flex-shrink: 0;
}
.vault-view-toggle button.active {
  background: #3b95e3;
  color: #ffffff;
}
.post-content.vault-list-mode .games-grid {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.post-content.vault-list-mode .game-card {
  flex-direction: row;
  align-items: center;
  padding: 0.45rem 0.75rem;
  gap: 0.85rem;
}
.post-content.vault-list-mode .game-thumb-link {
  width: 112px;
  flex-shrink: 0;
  border-radius: 6px;
}
.post-content.vault-list-mode .game-body {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  padding: 0;
  gap: 0.5rem 0.85rem;
}
.post-content.vault-list-mode .game-title {
  min-width: 160px;
}
.post-content.vault-list-mode .game-actions {
  margin-top: 0;
  margin-left: auto;
  padding-top: 0;
}
.suggest-box {
  border: 1px solid rgba(59, 149, 227, 0.35);
  border-radius: 12px;
  padding: 1rem 1.15rem;
  background: rgba(59, 149, 227, 0.06);
  margin: 1rem 0 1.5rem;
}
.suggest-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
  align-items: center;
  margin-bottom: 1rem;
}
.suggest-btn {
  display: inline-block;
  padding: 0.5rem 0.95rem;
  border: 0;
  border-radius: 8px;
  background: #3b95e3;
  color: #ffffff !important;
  font-weight: 700;
  font-size: 0.88rem;
  font-family: inherit;
  cursor: pointer;
  text-decoration: none !important;
}
.suggest-btn:hover {
  filter: brightness(1.1);
}
.gh-suggest-item {
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 0.7rem 0.85rem;
  margin-bottom: 0.6rem;
  background: rgba(255, 255, 255, 0.03);
}
.gh-suggest-head {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.8rem;
  opacity: 0.9;
  margin-bottom: 0.3rem;
}
.gh-suggest-head img {
  border-radius: 50%;
  margin: 0;
}
.gh-suggest-title {
  font-weight: 700;
  font-size: 0.95rem;
}
.gh-suggest-body {
  font-size: 0.82rem;
  opacity: 0.82;
  white-space: pre-line;
  margin-top: 0.25rem;
}
@media (max-width: 600px) {
  .post-content.vault-list-mode .game-thumb-link {
    width: 84px;
  }
  .post-content.vault-list-mode .game-actions {
    margin-left: 0;
  }
}
</style>

> *"The controller stays on until the final boss falls."*

<div class="vault-bar">
<div><strong>Tracked Library:</strong> <code>${uniqueGames.length}</code> games • <strong>Total Playtime:</strong> <code>${totalHours} hrs</code> • Auto-synced via <a href="https://github.com/revws/GameTracker" target="_blank" rel="noopener noreferrer">GameTracker</a> (<a href="https://github.com/revws/GameTracker" target="_blank" rel="noopener noreferrer">⭐ Star on GitHub</a>)</div>
<div class="vault-view-toggle"><button type="button" id="vgBtnGrid" class="active" onclick="setVaultView('grid')"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1.2"/><rect x="9" y="1.5" width="5.5" height="5.5" rx="1.2"/><rect x="1.5" y="9" width="5.5" height="5.5" rx="1.2"/><rect x="9" y="9" width="5.5" height="5.5" rx="1.2"/></svg> Grid</button><button type="button" id="vgBtnList" onclick="setVaultView('list')"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="1.5" y="2.2" width="2.6" height="2.6" rx="0.8"/><rect x="5.5" y="2.5" width="9" height="2" rx="1"/><rect x="1.5" y="6.7" width="2.6" height="2.6" rx="0.8"/><rect x="5.5" y="7" width="9" height="2" rx="1"/><rect x="1.5" y="11.2" width="2.6" height="2.6" rx="0.8"/><rect x="5.5" y="11.5" width="9" height="2" rx="1"/></svg> List</button></div>
</div>
<script>
function setVaultView(mode){var c=document.querySelector('.post-content');if(!c)return;var isList=mode==='list';c.classList.toggle('vault-list-mode',isList);var gb=document.getElementById('vgBtnGrid'),lb=document.getElementById('vgBtnList');if(gb)gb.classList.toggle('active',!isList);if(lb)lb.classList.toggle('active',isList);try{localStorage.setItem('vault_view_mode',mode);}catch(e){}}
(function(){try{var m=localStorage.getItem('vault_view_mode');if(m==='list')setVaultView('list');}catch(e){}})();
</script>
${recentlyPlayedSection}
## Favorite Game

${renderCards(bySection('favorite'))}

---

## System Specs

<div class="specs-grid">
<div class="spec-card"><div class="spec-icon"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2" ry="2"></rect><rect x="9" y="9" width="6" height="6"></rect><line x1="9" y1="1" x2="9" y2="4"></line><line x1="15" y1="1" x2="15" y2="4"></line><line x1="9" y1="20" x2="9" y2="23"></line><line x1="15" y1="20" x2="15" y2="23"></line><line x1="20" y1="9" x2="23" y2="9"></line><line x1="20" y1="15" x2="23" y2="15"></line><line x1="1" y1="9" x2="4" y2="9"></line><line x1="1" y1="15" x2="4" y2="15"></line></svg></div><div class="spec-info"><div class="spec-label">Processor</div><div class="spec-value">AMD Ryzen 5 5600G</div><div class="spec-sub">6 Cores / 12 Threads</div></div></div>
<div class="spec-card"><div class="spec-icon"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect><rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg></div><div class="spec-info"><div class="spec-label">Graphics Card</div><div class="spec-value">Intel Arc A380</div><div class="spec-sub">6 GB GDDR6 VRAM</div></div></div>
<div class="spec-card"><div class="spec-icon"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 19v-3"></path><path d="M10 19v-3"></path><path d="M14 19v-3"></path><path d="M18 19v-3"></path><path d="M8 11V9b0-2.2 1.8-4 4-4s4 1.8 4 4v2"></path><rect x="2" y="11" width="20" height="5" rx="2"></rect></svg></div><div class="spec-info"><div class="spec-label">Memory</div><div class="spec-value">16 GB RAM</div><div class="spec-sub">Dual-Channel DDR4</div></div></div>
<div class="spec-card"><div class="spec-icon"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg></div><div class="spec-info"><div class="spec-label">Platform</div><div class="spec-value">Windows 11 PC</div><div class="spec-sub">1080p Gaming Setup</div></div></div>
</div>

---

## Active Play Log

${renderCards(bySection('active'))}

---

## Uninstalled Log

${renderCards(bySection('uninstalled'))}

---

## Retired & History Log

${renderCards(bySection('retired'))}

---

## Completion Archive

${renderCards(bySection('completed'))}

---

## Planning to Play

${renderCards(bySection('planned'))}

---

## Suggest Games &amp; Site Comments

<div id="gh-comments-box" class="gh-comments-panel">
<div class="gh-comments-head">
<div>
<strong id="gh-comments-count" style="font-size:1.02rem">💬 Comments &amp; Game Suggestions</strong>
<div style="font-size:0.82rem;opacity:0.78">Post directly by name. Suggest a game or leave a comment below!</div>
</div>
<div class="gh-comments-head-actions">
<button type="button" id="gc-refresh-btn" class="gh-refresh-btn">↻ Refresh</button>
</div>
</div>
<form id="site-comment-form" style="margin-bottom:1rem">
<div class="gh-composer-grid">
<input type="text" id="sc-name" class="suggest-input" placeholder="Your Name *" maxlength="60" required />
<div class="sc-picker-wrap">
<input type="text" id="sc-game-search" class="suggest-input" placeholder="Select a game from dropdown (optional)..." autocomplete="off" />
<input type="hidden" id="sc-game-id" value="" />
<div id="sc-game-dropdown" class="sc-game-dropdown" role="listbox" aria-label="Game dropdown"></div>
</div>
</div>
<div id="sc-selected-game" class="sc-selected-game" style="display:none"></div>
<input type="text" id="sc-website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px" aria-hidden="true" />
<textarea id="sc-message" class="suggest-input" rows="2" placeholder="Write your comment *" maxlength="600" required style="margin-bottom:0.6rem;resize:vertical"></textarea>
<div class="suggest-actions" style="margin-bottom:0">
<button type="submit" id="sc-submit-btn" class="suggest-btn">Post Comment</button>
<span id="sc-status" class="gh-composer-status"></span>
</div>
</form>
<div id="gh-comments-feed">Loading comments...</div>
</div>
`;
}

export async function syncToVault({ push = true } = {}) {
  const cfg = loadConfig();
  const repo = cfg.vaultRepo;
  if (!repo) {
    return { ok: true, changed: false, pushed: false, message: 'Hugo/Git repo sync not configured' };
  }
  const targetMd = path.join(repo, 'content', 'my-games.md');
  if (!fs.existsSync(repo)) {
    return { ok: false, error: `Repo not found: ${repo}` };
  }

  await pullFromVault().catch(() => {});

  const games = loadGames();
  const newContent = buildMyGamesMarkdown(games);

  const oldContent = fs.existsSync(targetMd) ? fs.readFileSync(targetMd, 'utf8') : '';
  const stripLastmod = s => s.replace(/^lastmod:.*$/m, '');
  if (stripLastmod(oldContent) === stripLastmod(newContent)) {
    return { ok: true, changed: false, pushed: false, message: 'Already up to date' };
  }

  fs.writeFileSync(targetMd, newContent, 'utf8');

  if (!push || !cfg.autoPushGit) {
    return { ok: true, changed: true, pushed: false, message: 'Updated content/my-games.md locally' };
  }

  try {
    await execFileAsync('git', ['-C', repo, 'add', 'content/my-games.md']);
    await execFileAsync('git', ['-C', repo, 'commit', '-m', 'chore(my-games): sync gameplay tracker and playtime']);
    await execFileAsync('git', ['-C', repo, 'push', 'origin', 'main']);
    return { ok: true, changed: true, pushed: true, message: 'Synced and pushed to GitHub' };
  } catch (err) {
    return { ok: false, changed: true, pushed: false, error: err.stderr || err.message };
  }
}

export function readBroadcast() {
  const cfg = loadConfig();
  if (!cfg.vaultRepo) return { active: false, message: '', style: 'info', updatedAt: null };
  const file = resolveBroadcastPath(cfg.vaultRepo);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return { active: false, message: '', style: 'info', updatedAt: null };
}

export async function publishBroadcast({ active = true, message = '', style = 'info' } = {}) {
  const cfg = loadConfig();
  const repo = cfg.vaultRepo;
  if (!repo || !fs.existsSync(repo)) {
    return { ok: false, error: 'Hugo/Git repo path not configured in Settings' };
  }
  const file = resolveBroadcastPath(repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = {
    active: Boolean(active && String(message).trim()),
    message: String(message || '').trim(),
    style: ['info', 'live', 'alert'].includes(style) ? style : 'info',
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');

  if (!cfg.autoPushGit) {
    return { ok: true, pushed: false, broadcast: payload, message: 'Broadcast saved locally (Auto-Push off)' };
  }
  try {
    const rel = path.relative(repo, file).replace(/\\/g, '/');
    await execFileAsync('git', ['-C', repo, 'add', rel]);
    await execFileAsync('git', ['-C', repo, 'commit', '-m', payload.active ? 'chore(broadcast): update site broadcast banner' : 'chore(broadcast): clear site broadcast banner']);
    await execFileAsync('git', ['-C', repo, 'push', 'origin', 'main']);
    return { ok: true, pushed: true, broadcast: payload, message: payload.active ? 'Broadcast published to live site' : 'Broadcast cleared on live site' };
  } catch (err) {
    return { ok: false, pushed: false, broadcast: payload, error: err.stderr || err.message };
  }
}
