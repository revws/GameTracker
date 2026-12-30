import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  BASE_DIR, loadConfig, saveGames, loadGames, loadSessions, saveSessions,
  writeJsonAtomic, CONFIG_PATH, slugify, computeVaultStats
} from './store.mjs';
import { ensureSeeded } from './seed.mjs';
import { scanAllSources, matchRunningProcess, looksLikeGamePath, lookupSteamGame, watchInstallFolders } from './scanner.mjs';
import { syncToVault, pullFromVault, readBroadcast, publishBroadcast } from './vault_sync.mjs';

function getGitHubToken() {
  return new Promise(resolve => {
    let stdout = '';
    const child = spawn('git', ['credential', 'fill'], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true
    });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve('');
    }, 5000);
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', () => {
      clearTimeout(timer);
      const line = stdout.split(/\r?\n/).find(l => l.startsWith('password='));
      resolve(line ? line.slice('password='.length).trim() : '');
    });
    child.stdin.end('protocol=https\nhost=github.com\n\n');
  });
}

const PUBLIC_INDEX = path.join(BASE_DIR, 'public', 'index.html');

ensureSeeded();

let activeSession = null; // { gameSlug, title, exeName, startedAtMs, lastSeenMs, accumulatedSeconds }
let syncStatus = { lastSyncAt: null, message: 'Ready', ok: true, pendingDeltaSeconds: 0 };
let isScanning = false;
let isSyncing = false;
const unknownCheckCache = new Set();

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function runSync(force = false) {
  if (isSyncing) return { ok: false, message: 'Sync already in progress' };
  const cfg = loadConfig();
  if (!force && !cfg.autoSyncVault) return { ok: true, message: 'Auto-sync disabled' };
  isSyncing = true;
  try {
    const result = await syncToVault({ push: cfg.autoPushGit });
    syncStatus = {
      lastSyncAt: new Date().toISOString(),
      message: result.message || result.error || 'Synced',
      ok: Boolean(result.ok),
      pendingDeltaSeconds: 0
    };
    return result;
  } finally {
    isSyncing = false;
  }
}

async function closeActiveSession() {
  if (!activeSession) return;
  const closed = activeSession;
  activeSession = null;
  if (closed.accumulatedSeconds >= 10) {
    const sessions = loadSessions();
    sessions.unshift({
      id: `${closed.gameSlug}-${closed.startedAtMs}`,
      slug: closed.gameSlug,
      title: closed.title,
      exeName: closed.exeName,
      startedAt: new Date(closed.startedAtMs).toISOString(),
      endedAt: new Date(closed.lastSeenMs).toISOString(),
      durationSeconds: Math.round(closed.accumulatedSeconds)
    });
    saveSessions(sessions.slice(0, 500));

    const games = loadGames();
    for (const g of games) {
      if (g.slug === closed.gameSlug) {
        g.sessionCount = (g.sessionCount || 0) + 1;
      }
    }
    saveGames(games);
  }

  const cfg = loadConfig();
  syncStatus.pendingDeltaSeconds += closed.accumulatedSeconds;
  if (cfg.autoSyncVault && syncStatus.pendingDeltaSeconds >= (cfg.syncMinDeltaSeconds || 60)) {
    runSync(false).catch(() => {});
  }
}

async function handleHeartbeat(payload) {
  const now = Date.now();
  const candidates = [];
  if (payload?.foreground?.exeName) candidates.push({ ...payload.foreground, isForeground: true });
  if (Array.isArray(payload?.candidates)) {
    for (const c of payload.candidates) {
      if (c?.exeName) candidates.push({ ...c, isForeground: false });
    }
  }

  let matchedGame = null;
  let matchedExe = '';

  for (const c of candidates) {
    const res = matchRunningProcess(c.exeName, c.exePath, c.title);
    if (res?.match) {
      matchedGame = res.match;
      matchedExe = res.lowExe;
      break;
    }
  }

  // Auto-discover unknown game if running in foreground or known game path
  if (!matchedGame) {
    for (const c of candidates) {
      const lowExe = String(c.exeName || '').toLowerCase();
      if (!lowExe || unknownCheckCache.has(lowExe)) continue;
      if (c.isForeground && looksLikeGamePath(c.exePath, lowExe)) {
        unknownCheckCache.add(lowExe);
        const cfg = loadConfig();
        if ((cfg.ignoredProcesses || []).includes(lowExe)) continue;
        const folderGuess = c.exePath ? path.basename(path.dirname(c.exePath)) : '';
        const cleanGuess = (c.title && c.title.length > 2 && !/unreal|unity/i.test(c.title))
          ? c.title
          : (folderGuess && !/^(bin|win64|binaries|x64|shipping)$/i.test(folderGuess) ? folderGuess : lowExe.replace(/\.exe$/i, ''));
        const meta = await lookupSteamGame(cleanGuess);
        const games = loadGames();
        const title = meta?.name || cleanGuess;
        const newGame = {
          id: `${slugify(title)}-${Date.now().toString(36).slice(-4)}`,
          slug: slugify(title),
          title,
          section: 'active',
          platform: 'PC',
          rating: '',
          status: 'IN PROGRESS',
          note: '',
          noteHtml: '',
          steamAppId: meta?.steamAppId || null,
          headerImage: meta?.headerImage || '',
          storeUrl: meta?.storeUrl || '',
          fallbackLabel: title.toUpperCase(),
          storeButton: meta?.steamAppId ? 'Steam ↗' : 'PC Game',
          exeNames: [lowExe],
          installDirs: c.exePath ? [path.dirname(c.exePath).toLowerCase()] : [],
          playtimeSeconds: 0,
          sessionCount: 0,
          lastPlayedAt: null,
          autoDetected: true,
          ignored: false
        };
        games.unshift(newGame);
        saveGames(games);
        matchedGame = newGame;
        matchedExe = lowExe;
        break;
      }
    }
  }

  if (!matchedGame) {
    if (activeSession && (now - activeSession.lastSeenMs) > 20000) {
      await closeActiveSession();
    }
    return { activeSession };
  }

  if (activeSession && activeSession.gameSlug !== matchedGame.slug) {
    await closeActiveSession();
  }

  if (!activeSession) {
    activeSession = {
      gameSlug: matchedGame.slug,
      title: matchedGame.title,
      exeName: matchedExe,
      startedAtMs: now,
      lastSeenMs: now,
      accumulatedSeconds: 0
    };
  } else {
    const delta = Math.min(15, Math.max(0, (now - activeSession.lastSeenMs) / 1000));
    activeSession.lastSeenMs = now;
    activeSession.accumulatedSeconds += delta;

    const games = loadGames();
    const isoNow = new Date(now).toISOString();
    for (const g of games) {
      if (g.slug === matchedGame.slug) {
        g.playtimeSeconds = Math.round((g.playtimeSeconds || 0) + delta);
        g.lastPlayedAt = isoNow;
        if (matchedExe && !(g.exeNames || []).includes(matchedExe)) {
          g.exeNames = [...(g.exeNames || []), matchedExe];
        }
      }
    }
    saveGames(games);
  }

  return { activeSession };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const p = url.pathname;

  try {
    if (req.method === 'GET' && p === '/') {
      const html = fs.readFileSync(PUBLIC_INDEX, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && p === '/assets/icon-512.png') {
      const iconPath = path.join(BASE_DIR, 'assets', 'icon-512.png');
      if (fs.existsSync(iconPath)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
        res.end(fs.readFileSync(iconPath));
        return;
      }
    }

    if (req.method === 'GET' && p === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 200, { ok: true, results: [] });
      const results = [];
      const seen = new Set();

      // 1. Steam global catalog search
      try {
        const sr = await fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&l=english&cc=US`);
        const sd = await sr.json();
        for (const item of (sd?.items || []).slice(0, 15)) {
          if (!item?.id || !item?.name) continue;
          const key = item.name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          results.push({
            title: item.name,
            steamAppId: item.id,
            headerImage: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${item.id}/header.jpg`,
            fallbackThumb: item.tiny_image || '',
            storeUrl: `https://store.steampowered.com/app/${item.id}/`,
            source: 'Steam'
          });
        }
      } catch {}

      // 2. Wikipedia fallback for non-Steam / console / upcoming titles
      if (results.length < 6) {
        try {
          const wr = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q + ' video game')}&srlimit=6&format=json`);
          const wd = await wr.json();
          for (const w of (wd?.query?.search || [])) {
            const cleanTitle = w.title.replace(/\s*\((video game|.*game)\)\s*$/i, '').trim();
            const key = cleanTitle.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            results.push({
              title: cleanTitle,
              steamAppId: null,
              headerImage: '',
              fallbackThumb: '',
              storeUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(w.title.replace(/ /g, '_'))}`,
              source: 'Global Catalog'
            });
          }
        } catch {}
      }

      return sendJson(res, 200, { ok: true, results });
    }

    if (req.method === 'GET' && p === '/api/broadcast') {
      return sendJson(res, 200, { ok: true, broadcast: readBroadcast() });
    }

    if (req.method === 'DELETE' && p === '/api/broadcast') {
      const result = await publishBroadcast({ active: false, message: '' });
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (req.method === 'POST' && p === '/api/broadcast') {
      const body = await readBody(req);
      const result = await publishBroadcast({
        active: body.active !== false,
        message: body.message || '',
        style: body.style || 'info'
      });
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (req.method === 'GET' && p === '/api/suggestions') {
      try {
        const cfg = loadConfig();
        const repo = String(cfg.commentsRepo || '').trim();
        const hasValidRepo = /^[^/\s]+\/[^/\s]+$/.test(repo);
        const hiddenSet = new Set((cfg.hiddenCommentIds || []).map(Number));
        let configuredHost = '';
        let liveOrigin = '';
        if (cfg.livePageUrl) {
          try {
            const u = new URL(cfg.livePageUrl);
            liveOrigin = u.origin;
            configuredHost = u.hostname.replace(/^www\./i, '').toLowerCase();
          } catch {}
        }

        if (!hasValidRepo && !liveOrigin) {
          return sendJson(res, 200, { ok: true, configured: false, issues: [], comments: [] });
        }

        let issues = [];
        let comments = [];
        let loadedFromGitHub = false;

        if (hasValidRepo) {
          const token = await getGitHubToken();
          const headers = {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'GameTracker-Admin'
          };
          if (token) headers.Authorization = `Bearer ${token}`;
          const [issRes, comRes] = await Promise.all([
            fetch(`https://api.github.com/repos/${repo}/issues?state=open&per_page=50`, { headers }),
            fetch(`https://api.github.com/repos/${repo}/issues/comments?sort=created&direction=desc&per_page=100`, { headers })
          ]);
          if (issRes.ok && comRes.ok) {
            loadedFromGitHub = true;
            issues = await issRes.json();
            const rawComments = await comRes.json();
            comments = (Array.isArray(rawComments) ? rawComments : []).filter(c => {
              if (!c || hiddenSet.has(Number(c.id))) return false;
              if (configuredHost) {
                const sm = String(c.body || '').match(/^\*\*Site:\*\*\s*(.+)$/im);
                if (sm) {
                  const cSite = sm[1].trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./i, '');
                  if (cSite && cSite !== configuredHost) return false;
                }
              }
              return true;
            });
          }
        }

        if (!loadedFromGitHub && liveOrigin) {
          try {
            const r = await fetch(`${liveOrigin}/api/comments`);
            if (r.ok) {
              const d = await r.json();
              comments = (Array.isArray(d.comments) ? d.comments : [])
                .filter(c => c && !hiddenSet.has(Number(c.id)))
                .map(c => {
                  const lines = [];
                  if (configuredHost) lines.push(`**Site:** ${configuredHost}`);
                  if (c.name) lines.push(`**Name:** ${c.name}`);
                  if (c.suggestedGame) lines.push(`**Suggested Game:** ${c.suggestedGame}`);
                  if (c.gameId) lines.push(`**AppID:** ${c.gameId}`);
                  if (c.gameThumb) lines.push(`**Thumbnail:** ${c.gameThumb}`);
                  if (c.body) lines.push('', c.body);
                  return {
                    id: c.id,
                    user: { login: c.name || 'visitor' },
                    created_at: c.createdAt || new Date().toISOString(),
                    body: lines.join('\n')
                  };
                });
            }
          } catch {}
        }

        return sendJson(res, 200, {
          ok: true,
          configured: true,
          issues: Array.isArray(issues) ? issues.filter(i => !i.pull_request && !/^Site Comments\b/i.test(i.title || '')) : [],
          comments
        });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (req.method === 'POST' && p === '/api/suggestions/moderate') {
      const cfg = loadConfig();
      const repo = String(cfg.commentsRepo || '').trim();
      const body = await readBody(req);
      const token = await getGitHubToken();

      if (body.type === 'comment' && body.id) {
        const cid = Number(body.id);
        const hidden = new Set((cfg.hiddenCommentIds || []).map(Number));
        hidden.add(cid);
        cfg.hiddenCommentIds = [...hidden];
        writeJsonAtomic(CONFIG_PATH, cfg);

        let remoteOk = false;
        if (repo && token) {
          try {
            const r = await fetch(`https://api.github.com/repos/${repo}/issues/comments/${cid}`, {
              method: 'DELETE',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github+json',
                'User-Agent': 'GameTracker-Admin'
              }
            });
            remoteOk = r.ok || r.status === 404;
          } catch {}
        }
        return sendJson(res, 200, {
          ok: true,
          message: remoteOk ? 'Comment deleted locally and from GitHub' : 'Comment deleted locally'
        });
      }

      if (body.type === 'delete_all_comments' && Array.isArray(body.ids)) {
        const hidden = new Set((cfg.hiddenCommentIds || []).map(Number));
        let remoteCount = 0;
        for (const rawId of body.ids) {
          const cid = Number(rawId);
          if (!cid) continue;
          hidden.add(cid);
          if (repo && token) {
            try {
              const r = await fetch(`https://api.github.com/repos/${repo}/issues/comments/${cid}`, {
                method: 'DELETE',
                headers: {
                  Authorization: `Bearer ${token}`,
                  Accept: 'application/vnd.github+json',
                  'User-Agent': 'GameTracker-Admin'
                }
              });
              if (r.ok || r.status === 404) remoteCount++;
            } catch {}
          }
        }
        cfg.hiddenCommentIds = [...hidden];
        writeJsonAtomic(CONFIG_PATH, cfg);
        return sendJson(res, 200, { ok: true, message: `Deleted ${body.ids.length} comments locally` + (remoteCount ? ` & ${remoteCount} on GitHub` : '') });
      }

      if (body.type === 'issue' && body.number) {
        if (!repo) return sendJson(res, 400, { ok: false, error: 'Set Comments GitHub Repo in Settings first' });
        if (!token) return sendJson(res, 401, { ok: false, error: 'GitHub credential unavailable in Git Credential Manager' });
        const r = await fetch(`https://api.github.com/repos/${repo}/issues/${Number(body.number)}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'GameTracker-Admin',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ state: 'closed' })
        });
        if (!r.ok) return sendJson(res, r.status, { ok: false, error: `GitHub API returned ${r.status}` });
        return sendJson(res, 200, { ok: true, message: 'Suggestion closed on GitHub' });
      }
      return sendJson(res, 400, { ok: false, error: 'Invalid moderation request' });
    }

    if (req.method === 'GET' && p === '/api/state') {
      const games = loadGames();
      return sendJson(res, 200, {
        activeSession,
        games,
        stats: computeVaultStats(games),
        sessions: loadSessions().slice(0, 100),
        config: loadConfig(),
        broadcast: readBroadcast(),
        syncStatus,
        isScanning,
        isSyncing
      });
    }

    if (req.method === 'POST' && p === '/api/heartbeat') {
      const body = await readBody(req);
      const result = await handleHeartbeat(body);
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && p === '/api/scan') {
      if (isScanning) return sendJson(res, 200, { ok: true, message: 'Scan already running' });
      isScanning = true;
      try {
        const resScan = await scanAllSources();
        return sendJson(res, 200, { ok: true, ...resScan });
      } finally {
        isScanning = false;
      }
    }

    if (req.method === 'POST' && p === '/api/sync') {
      const result = await runSync(true);
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (req.method === 'POST' && p === '/api/pull') {
      const result = await pullFromVault();
      if (result.ok) {
        syncStatus = {
          ...syncStatus,
          lastSyncAt: new Date().toISOString(),
          message: result.message,
          ok: true
        };
      }
      return sendJson(res, result.ok ? 200 : 500, result);
    }

    if (req.method === 'POST' && p === '/api/games') {
      const body = await readBody(req);
      const titleInput = String(body.title || '').trim();
      if (!titleInput) return sendJson(res, 400, { ok: false, error: 'Title required' });
      const hasPreMeta = body.steamAppId || body.headerImage || body.storeUrl;
      const meta = (!hasPreMeta && body.lookupSteam !== false) ? await lookupSteamGame(titleInput) : null;
      const finalTitle = meta?.name || titleInput;
      const steamAppId = body.steamAppId ? Number(body.steamAppId) : (meta?.steamAppId || null);
      let headerImage = body.headerImage || meta?.headerImage || '';
      if (steamAppId && !headerImage) {
        headerImage = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steamAppId}/header.jpg`;
      }
      const storeUrl = body.storeUrl || meta?.storeUrl || (steamAppId ? `https://store.steampowered.com/app/${steamAppId}/` : '');
      const games = loadGames();
      const targetSlug = slugify(finalTitle);
      if (body.fromComment) {
        const existing = games.find(g => !g.ignored && ((steamAppId && g.steamAppId === steamAppId) || g.slug === targetSlug));
        if (existing) {
          existing.section = body.section || existing.section;
          existing.status = body.status || existing.status;
          if (steamAppId && !existing.steamAppId) existing.steamAppId = steamAppId;
          if (headerImage && !existing.headerImage) existing.headerImage = headerImage;
          if (storeUrl && !existing.storeUrl) existing.storeUrl = storeUrl;
          saveGames(games);
          return sendJson(res, 200, { ok: true, updatedExisting: true, game: existing });
        }
      }
      const exeList = String(body.exeNames || '')
        .split(',')
        .map(x => x.trim().toLowerCase())
        .filter(Boolean);
      const initSec = Math.max(0, Math.round(Number(body.playtimeHours || 0) * 3600));
      const newGame = {
        id: `${slugify(finalTitle)}-${Date.now().toString(36).slice(-4)}`,
        slug: slugify(finalTitle),
        title: finalTitle,
        section: body.section || 'active',
        platform: body.platform || 'PC',
        rating: body.rating || '',
        status: body.status || 'IN PROGRESS',
        note: body.note || '',
        noteHtml: '',
        steamAppId,
        headerImage,
        storeUrl,
        fallbackLabel: finalTitle.toUpperCase(),
        storeButton: steamAppId ? 'Steam ↗' : (storeUrl ? 'Info ↗' : 'PC Game'),
        exeNames: exeList,
        installDirs: [],
        playtimeSeconds: initSec,
        sessionCount: initSec > 0 ? 1 : 0,
        lastPlayedAt: initSec > 0 ? new Date().toISOString() : null,
        autoDetected: false,
        ignored: false
      };
      games.unshift(newGame);
      saveGames(games);
      return sendJson(res, 200, { ok: true, game: newGame });
    }

    if (req.method === 'PATCH' && p.startsWith('/api/games/')) {
      const id = decodeURIComponent(p.slice('/api/games/'.length));
      const body = await readBody(req);
      const games = loadGames();
      const target = games.find(g => g.id === id);
      if (!target) return sendJson(res, 404, { ok: false, error: 'Game not found' });

      if (body.title !== undefined) target.title = String(body.title).trim() || target.title;
      if (body.section !== undefined) target.section = body.section;
      if (body.rating !== undefined) target.rating = String(body.rating).trim();
      if (body.status !== undefined) target.status = String(body.status).trim();
      if (body.note !== undefined) {
        target.note = String(body.note).trim();
        target.noteHtml = '';
      }
      if (body.ignored !== undefined) target.ignored = Boolean(body.ignored);
      if (body.playtimeHours !== undefined && body.playtimeHours !== '') {
        const hrs = Number(body.playtimeHours);
        if (!Number.isNaN(hrs) && hrs >= 0) target.playtimeSeconds = Math.round(hrs * 3600);
      }
      if (body.exeNames !== undefined) {
        target.exeNames = Array.isArray(body.exeNames)
          ? body.exeNames.map(x => String(x).trim().toLowerCase()).filter(Boolean)
          : String(body.exeNames).split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      }
      saveGames(games);
      return sendJson(res, 200, { ok: true, game: target });
    }

    if (req.method === 'DELETE' && p.startsWith('/api/games/')) {
      const id = decodeURIComponent(p.slice('/api/games/'.length));
      const games = loadGames();
      const next = games.filter(g => g.id !== id);
      saveGames(next);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/ignore') {
      const body = await readBody(req);
      const exe = String(body.exeName || '').trim().toLowerCase();
      if (!exe) return sendJson(res, 400, { ok: false, error: 'exeName required' });
      const cfg = loadConfig();
      const set = new Set((cfg.ignoredProcesses || []).map(x => x.toLowerCase()));
      set.add(exe);
      cfg.ignoredProcesses = [...set];
      writeJsonAtomic(CONFIG_PATH, cfg);
      if (activeSession?.exeName === exe) activeSession = null;
      return sendJson(res, 200, { ok: true, config: cfg });
    }

    if (req.method === 'POST' && p === '/api/unignore') {
      const body = await readBody(req);
      const exe = String(body.exeName || '').trim().toLowerCase();
      const cfg = loadConfig();
      cfg.ignoredProcesses = (cfg.ignoredProcesses || []).filter(x => x.toLowerCase() !== exe);
      writeJsonAtomic(CONFIG_PATH, cfg);
      return sendJson(res, 200, { ok: true, config: cfg });
    }

    if (req.method === 'PATCH' && p === '/api/config') {
      const body = await readBody(req);
      const cfg = loadConfig();
      if (body.autoSyncVault !== undefined) cfg.autoSyncVault = Boolean(body.autoSyncVault);
      if (body.autoPushGit !== undefined) cfg.autoPushGit = Boolean(body.autoPushGit);
      if (body.vaultRepo !== undefined) cfg.vaultRepo = String(body.vaultRepo).trim();
      if (body.livePageUrl !== undefined) cfg.livePageUrl = String(body.livePageUrl).trim();
      if (body.commentsRepo !== undefined) cfg.commentsRepo = String(body.commentsRepo).trim();
      if (body.scanIntervalMinutes !== undefined) {
        const mins = Number(body.scanIntervalMinutes);
        if (!Number.isNaN(mins) && mins >= 1) cfg.scanIntervalMinutes = mins;
      }
      if (body.customScanDirs !== undefined) {
        cfg.customScanDirs = Array.isArray(body.customScanDirs)
          ? body.customScanDirs.map(x => String(x).trim()).filter(Boolean)
          : String(body.customScanDirs).split(/[\r\n,]+/).map(x => x.trim()).filter(Boolean);
      }
      writeJsonAtomic(CONFIG_PATH, cfg);
      return sendJson(res, 200, { ok: true, config: cfg });
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

const cfg = loadConfig();
const PORT = cfg.port || 3847;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`GameTracker listening on http://127.0.0.1:${PORT}`);
  // Initial background scan
  isScanning = true;
  scanAllSources().catch(() => {}).finally(() => { isScanning = false; });
  // Instant install watcher for Steam, Epic & Desktop
  watchInstallFolders(() => {
    if (!isScanning) {
      isScanning = true;
      scanAllSources().catch(() => {}).finally(() => { isScanning = false; });
    }
  });
  setInterval(() => {
    if (!isScanning) {
      isScanning = true;
      scanAllSources().catch(() => {}).finally(() => { isScanning = false; });
    }
  }, (cfg.scanIntervalMinutes || 5) * 60 * 1000);
});
