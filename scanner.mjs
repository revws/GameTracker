import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, loadGames, saveGames, slugify } from './store.mjs';

const execFileAsync = promisify(execFile);

const SKIP_STEAM_APPIDS = new Set([228980, 1070560, 1391110, 1493710, 1628350, 1826330, 2180100]);

const SKIP_EXE_REGEX = /^(unins\d*|setup|install|vcredist|vc_redist|dxsetup|dotnet|crash|ue\d*prereq|redist|easyanticheat|battleye|bootstrap|updater|helper|cef|subprocess|webhelper|overlay|console)/i;

const NON_GAME_SHORTCUT_REGEX = /(aniflow|antigravity|anydesk|3utools|brave|chrome|click|codenotch|core temp|discord|^ea$|epic games|free download|freellmapi|fxsound|google chrome|iloader|itunes|ivms|ldmultiplayer|ldplayer|manhua2yt|manhwa|minimal adb|obs|openiv|rockstar games|roomy|clipkontrast|^steam$|stove|tele2drive|telegram|this pc|tunnelbear|visual studio|vlc|vmware|windhawk|winrar|xoutput|^game$)/i;

const TITLE_ALIASES = {
  'acodyssey': "Assassin's Creed Odyssey",
  'cosmic invesion': 'MARVEL Cosmic Invasion',
  'beastofreincarnation': 'Beast of Reincarnation',
  'fightcade2': 'Fightcade 2'
};

function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[™®©:'’\-_.!]/g, ' ')
    .replace(/\b(game of the year|goty|definitive edition|enhanced|remastered|steam edition|unlimited match|complete edition|shortcut|exe|play)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactTitle(s) {
  return normalizeTitle(s).replace(/\s+/g, '');
}

export async function lookupSteamGame(term) {
  try {
    const res = await fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=english&cc=US`);
    const data = await res.json();
    const top = data?.items?.[0];
    if (!top?.id) return null;
    const detRes = await fetch(`https://store.steampowered.com/api/appdetails?appids=${top.id}&filters=basic`);
    const det = await detRes.json();
    const info = det?.[String(top.id)]?.data;
    return {
      steamAppId: top.id,
      name: info?.name || top.name,
      headerImage: info?.header_image || top.tiny_image || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${top.id}/header.jpg`,
      storeUrl: `https://store.steampowered.com/app/${top.id}/`
    };
  } catch {
    return null;
  }
}

export async function lookupSteamByAppId(appId) {
  try {
    const detRes = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=basic`);
    const det = await detRes.json();
    const info = det?.[String(appId)]?.data;
    if (!info) return null;
    return {
      steamAppId: Number(appId),
      name: info.name,
      headerImage: info.header_image || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`,
      storeUrl: `https://store.steampowered.com/app/${appId}/`
    };
  } catch {
    return null;
  }
}

function findExesInDir(dir, maxDepth = 3, depth = 0) {
  const results = [];
  if (depth > maxDepth || !fs.existsSync(dir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isFile() && ent.name.toLowerCase().endsWith('.exe')) {
      if (!SKIP_EXE_REGEX.test(ent.name)) {
        results.push(ent.name.toLowerCase());
      }
    } else if (ent.isDirectory() && !/^(engine|redist|_commonredist|directx|__overlay)$/i.test(ent.name)) {
      results.push(...findExesInDir(full, maxDepth, depth + 1));
    }
  }
  return results;
}

function parseVdfPaths(vdfText) {
  const paths = [];
  const matches = vdfText.matchAll(/"path"\s+"([^"]+)"/g);
  for (const m of matches) {
    paths.push(m[1].replace(/\\\\/g, '\\'));
  }
  return paths;
}

function parseAcfField(text, key) {
  const m = text.match(new RegExp(`"${key}"\\s+"([^"]*)"`, 'i'));
  return m ? m[1] : '';
}

function findMatchingGame(games, { steamAppId, title, exeName, installDir }) {
  if (steamAppId) {
    const byId = games.find(g => g.steamAppId === Number(steamAppId) && g.section !== 'favorite');
    if (byId) return byId;
    const favById = games.find(g => g.steamAppId === Number(steamAppId));
    if (favById) return favById;
  }
  const norm = normalizeTitle(title);
  if (norm) {
    const byTitle = games.find(g => normalizeTitle(g.title) === norm && g.section !== 'favorite');
    if (byTitle) return byTitle;
    const favByTitle = games.find(g => normalizeTitle(g.title) === norm);
    if (favByTitle) return favByTitle;
  }
  if (exeName) {
    const low = exeName.toLowerCase();
    const byExe = games.find(g => (g.exeNames || []).includes(low) && g.section !== 'favorite');
    if (byExe) return byExe;
  }
  if (installDir) {
    const lowDir = installDir.toLowerCase();
    const byDir = games.find(g => (g.installDirs || []).some(d => lowDir.startsWith(d.toLowerCase())));
    if (byDir) return byDir;
  }
  return null;
}

function mergeArray(arr, additions) {
  const set = new Set((arr || []).map(x => String(x).toLowerCase()));
  for (const a of additions) {
    if (a) set.add(String(a).toLowerCase());
  }
  return [...set];
}

export async function scanAllSources() {
  const games = loadGames();
  const cfg = loadConfig();
  const ignoredSet = new Set((cfg.ignoredProcesses || []).map(x => x.toLowerCase()));
  let added = 0;
  let updated = 0;

  const upsertGame = async ({ title, steamAppId, exeNames = [], installDirs = [] }) => {
    const cleanExeNames = exeNames
      .map(x => x.toLowerCase())
      .filter(x => !ignoredSet.has(x) && !SKIP_EXE_REGEX.test(x));

    const resolvedTitle = TITLE_ALIASES[normalizeTitle(title)] || title;

    let meta = null;
    if (steamAppId) meta = await lookupSteamByAppId(steamAppId);
    else if (resolvedTitle) {
      // Only query Steam if we don't already have a local match
      const preMatch = games.some(g =>
        normalizeTitle(g.title) === normalizeTitle(resolvedTitle) ||
        compactTitle(g.title) === compactTitle(resolvedTitle)
      );
      if (!preMatch) meta = await lookupSteamGame(resolvedTitle);
    }

    const effectiveAppId = meta?.steamAppId || steamAppId || null;
    const finalTitle = meta?.name || resolvedTitle;

    // Update all matching entries (e.g. if game is in both Favorite and Active Play Log)
    const matches = games.filter(g => {
      if (effectiveAppId && g.steamAppId === Number(effectiveAppId)) return true;
      if (resolvedTitle && (normalizeTitle(g.title) === normalizeTitle(resolvedTitle) || compactTitle(g.title) === compactTitle(resolvedTitle))) return true;
      if (finalTitle && (normalizeTitle(g.title) === normalizeTitle(finalTitle) || compactTitle(g.title) === compactTitle(finalTitle))) return true;
      return false;
    });

    if (matches.length > 0) {
      for (const m of matches) {
        const beforeExe = JSON.stringify(m.exeNames || []);
        const beforeDir = JSON.stringify(m.installDirs || []);
        m.exeNames = mergeArray(m.exeNames, cleanExeNames);
        m.installDirs = mergeArray(m.installDirs, installDirs);
        if (JSON.stringify(m.exeNames) !== beforeExe || JSON.stringify(m.installDirs) !== beforeDir) {
          updated++;
        }
      }
      return;
    }

    const baseSlug = slugify(finalTitle);
    games.unshift({
      id: `${baseSlug}-${Date.now().toString(36).slice(-4)}`,
      slug: baseSlug,
      title: finalTitle,
      section: 'active',
      platform: 'PC',
      rating: '',
      status: 'IN PROGRESS',
      note: '',
      noteHtml: '',
      steamAppId: effectiveAppId,
      headerImage: meta?.headerImage || '',
      storeUrl: meta?.storeUrl || '',
      fallbackLabel: finalTitle.toUpperCase(),
      storeButton: effectiveAppId ? 'Steam ↗' : 'PC Game',
      exeNames: cleanExeNames,
      installDirs: mergeArray([], installDirs),
      playtimeSeconds: 0,
      sessionCount: 0,
      lastPlayedAt: null,
      autoDetected: true,
      ignored: false
    });
    added++;
  };

  // 1. Scan Steam Libraries
  const steamDirsWatched = [];
  const steamCandidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam', 'steamapps', 'libraryfolders.vdf'),
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Steam', 'steamapps', 'libraryfolders.vdf')
  ];
  try {
    const { stdout: regOut } = await execFileAsync('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
    const m = regOut.match(/SteamPath\s+REG_SZ\s+(.+)/i);
    if (m) steamCandidates.unshift(path.join(m[1].trim(), 'steamapps', 'libraryfolders.vdf'));
  } catch {}
  const vdfPath = steamCandidates.find(p => fs.existsSync(p));
  if (vdfPath) {
    const libs = parseVdfPaths(fs.readFileSync(vdfPath, 'utf8'));
    for (const lib of libs) {
      const steamapps = path.join(lib, 'steamapps');
      if (!fs.existsSync(steamapps)) continue;
      steamDirsWatched.push(steamapps);
      let files = [];
      try {
        files = fs.readdirSync(steamapps).filter(f => /^appmanifest_\d+\.acf$/i.test(f));
      } catch {
        continue;
      }
      for (const file of files) {
        const text = fs.readFileSync(path.join(steamapps, file), 'utf8');
        const appId = Number(parseAcfField(text, 'appid'));
        const name = parseAcfField(text, 'name');
        const installdir = parseAcfField(text, 'installdir');
        if (!appId || !name || SKIP_STEAM_APPIDS.has(appId)) continue;
        const fullInstall = installdir ? path.join(steamapps, 'common', installdir) : '';
        const exes = fullInstall ? findExesInDir(fullInstall, 3) : [];
        await upsertGame({
          title: name,
          steamAppId: appId,
          exeNames: exes,
          installDirs: fullInstall ? [fullInstall] : []
        });
      }
    }
  }

  // 1b. Scan Epic Games Installed Manifests
  const epicManifestDir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  if (fs.existsSync(epicManifestDir)) {
    try {
      for (const f of fs.readdirSync(epicManifestDir)) {
        if (!f.toLowerCase().endsWith('.item')) continue;
        const raw = fs.readFileSync(path.join(epicManifestDir, f), 'utf8').replace(/\0/g, '').trim();
        if (!raw.startsWith('{')) continue;
        let item;
        try { item = JSON.parse(raw); } catch { continue; }
        if (!item?.DisplayName || item.bIsIncompleteInstall) continue;
        const instDir = item.InstallLocation || '';
        const exes = instDir ? findExesInDir(instDir, 3) : [];
        if (item.LaunchExecutable) {
          const launchExe = path.basename(item.LaunchExecutable).toLowerCase();
          if (!SKIP_EXE_REGEX.test(launchExe) && !exes.includes(launchExe)) exes.unshift(launchExe);
        }
        await upsertGame({
          title: item.DisplayName,
          exeNames: exes,
          installDirs: instDir ? [instDir] : []
        });
      }
    } catch {}
  }

  // 1c. Scan Custom / Drive "Games" folders
  const autoGameRoots = ['C:\\Games', 'D:\\Games', 'E:\\Games', 'F:\\Games', 'G:\\Games', ...(cfg.customScanDirs || [])];
  for (const root of [...new Set(autoGameRoots)]) {
    if (!root || !fs.existsSync(root)) continue;
    try {
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const gameDir = path.join(root, ent.name);
        const exes = findExesInDir(gameDir, 2);
        if (exes.length > 0) {
          await upsertGame({
            title: ent.name,
            exeNames: exes,
            installDirs: [gameDir]
          });
        }
      }
    } catch {}
  }

  // 2. Scan Desktop .url & .lnk shortcuts
  const userDesktop = path.join(os.homedir(), 'Desktop');
  const publicDesktop = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
  const desktopDirs = [userDesktop, publicDesktop];
  for (const dir of desktopDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.url')) continue;
      const base = f.replace(/\.url$/i, '');
      if (NON_GAME_SHORTCUT_REGEX.test(base) || /demo$/i.test(base)) continue;
      const content = fs.readFileSync(path.join(dir, f), 'utf8');
      const m = content.match(/steam:\/\/rungameid\/(\d+)/i);
      if (m) {
        await upsertGame({ title: base, steamAppId: Number(m[1]) });
      }
    }
  }

  try {
    const psCmd = `
      $sh = New-Object -ComObject WScript.Shell;
      $dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'));
      $out = foreach ($d in $dirs) {
        if (Test-Path $d) {
          Get-ChildItem $d -Filter *.lnk | ForEach-Object {
            $s = $sh.CreateShortcut($_.FullName);
            [PSCustomObject]@{ name = $_.BaseName; target = $s.TargetPath; workdir = $s.WorkingDirectory }
          }
        }
      };
      $out | ConvertTo-Json -Compress
    `;
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psCmd]);
    const list = JSON.parse(stdout || '[]');
    const items = Array.isArray(list) ? list : [list];
    for (const item of items) {
      if (!item?.name || !item?.target) continue;
      const cleanName = item.name.replace(/\s*-\s*Shortcut$/i, '').replace(/\.exe$/i, '').trim();
      if (NON_GAME_SHORTCUT_REGEX.test(cleanName)) continue;

      const targetLower = item.target.toLowerCase();
      if (targetLower.endsWith('.bat') && fs.existsSync(item.target)) {
        const batText = fs.readFileSync(item.target, 'utf8');
        const exeM = batText.match(/([A-Za-z0-9_\-. ]+\.exe)/i);
        const dirM = item.workdir || path.dirname(item.target);
        if (exeM) {
          const titleGuess = cleanName.replace(/^play[- ]*/i, '').trim() || path.basename(exeM[1], '.exe');
          await upsertGame({
            title: titleGuess,
            exeNames: [path.basename(exeM[1]).toLowerCase()],
            installDirs: dirM ? [dirM] : []
          });
        }
        continue;
      }

      if (!targetLower.endsWith('.exe')) continue;
      const exeBase = path.basename(targetLower);
      if (ignoredSet.has(exeBase) || SKIP_EXE_REGEX.test(exeBase)) continue;
      const titleGuess = cleanName.replace(/^play\s+/i, '').trim();
      await upsertGame({
        title: titleGuess,
        exeNames: [exeBase],
        installDirs: [path.dirname(item.target)]
      });
    }
  } catch {
    // Ignore shortcut COM errors
  }

  saveGames(games);
  return { total: games.length, added, updated };
}

export function matchRunningProcess(exeName, exePath = '', windowTitle = '') {
  const cfg = loadConfig();
  const lowExe = String(exeName || '').toLowerCase();
  if (!lowExe) return null;
  const ignored = new Set((cfg.ignoredProcesses || []).map(x => x.toLowerCase()));
  if (ignored.has(lowExe) || SKIP_EXE_REGEX.test(lowExe)) return null;

  const games = loadGames();
  // Prefer non-ignored entries
  const activeCandidates = games.filter(g => !g.ignored);

  let match = activeCandidates.find(g => (g.exeNames || []).includes(lowExe));
  if (!match && exePath) {
    const lowPath = exePath.toLowerCase();
    match = activeCandidates.find(g => (g.installDirs || []).some(d => d && lowPath.startsWith(d.toLowerCase())));
  }
  if (!match && windowTitle) {
    const normWin = normalizeTitle(windowTitle);
    if (normWin.length >= 4) {
      match = activeCandidates.find(g => normalizeTitle(g.title) === normWin);
    }
  }

  return { match, lowExe, exePath, windowTitle };
}

export function watchInstallFolders(onChange) {
  const watchers = [];
  let debounceTimer = null;
  const trigger = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => onChange(), 4000);
  };

  const dirsToWatch = [
    path.join(os.homedir(), 'Desktop'),
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')
  ];

  const steamCandidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam', 'steamapps', 'libraryfolders.vdf'),
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Steam', 'steamapps', 'libraryfolders.vdf')
  ];
  const vdfPath = steamCandidates.find(p => fs.existsSync(p));
  if (vdfPath) {
    for (const lib of parseVdfPaths(fs.readFileSync(vdfPath, 'utf8'))) {
      dirsToWatch.push(path.join(lib, 'steamapps'));
    }
  }

  for (const d of [...new Set(dirsToWatch)]) {
    if (!fs.existsSync(d)) continue;
    try {
      watchers.push(fs.watch(d, { persistent: false }, trigger));
    } catch {}
  }
  return watchers;
}

export function looksLikeGamePath(exePath, exeName) {
  const p = String(exePath || '').toLowerCase();
  const e = String(exeName || '').toLowerCase();
  if (!p || !e) return false;
  if (p.startsWith('c:\\windows\\') || p.startsWith('c:\\program files\\windowsapps\\')) return false;
  if (/-win64-shipping\.exe$/i.test(e)) return true;
  return /\\(steamapps\\common|games|epic games|ea games|riot games|ubisoft|xboxgames|gog galaxy\\games)\\/i.test(p);
}
