import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(BASE_DIR, 'data');
export const GAMES_PATH = path.join(DATA_DIR, 'games.json');
export const SESSIONS_PATH = path.join(DATA_DIR, 'sessions.json');
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

export const DEFAULT_CONFIG = {
  port: 3847,
  autoSyncVault: false,
  autoPushGit: false,
  syncMinDeltaSeconds: 60,
  scanIntervalMinutes: 5,
  vaultRepo: '',
  livePageUrl: '',
  commentsRepo: '',
  hiddenCommentIds: [],
  customScanDirs: [],
  ignoredProcesses: [
    'explorer.exe', 'svchost.exe', 'dwm.exe', 'csrss.exe', 'smss.exe',
    'winlogon.exe', 'services.exe', 'lsass.exe', 'conhost.exe', 'taskhostw.exe',
    'sihost.exe', 'ctfmon.exe', 'searchhost.exe', 'shellexperiencehost.exe',
    'startmenuexperiencehost.exe', 'runtimebroker.exe', 'applicationframehost.exe',
    'systemsettings.exe', 'taskmgr.exe', 'mmc.exe', 'regedit.exe',
    'chrome.exe', 'brave.exe', 'msedge.exe', 'firefox.exe', 'opera.exe',
    'code.exe', 'antigravity.exe', 'electron.exe', 'node.exe', 'python.exe',
    'pythonw.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe', 'windowsterminal.exe',
    'wt.exe', 'git.exe', 'ssh.exe', 'hugo.exe', 'csc.exe', 'msbuild.exe',
    'discord.exe', 'telegram.exe', 'whatsapp.exe', 'slack.exe', 'obs64.exe',
    'obs32.exe', 'steam.exe', 'steamservice.exe', 'steamwebhelper.exe',
    'gameoverlayui.exe', 'eadesktop.exe', 'eabackgroundservice.exe',
    'epicgameslauncher.exe', 'epicwebhelper.exe', 'launcher.exe',
    'rockstarservice.exe', 'socialclubhelper.exe', 'riotclientservices.exe',
    'riotclientux.exe', 'vgc.exe', 'stove.exe', 'stoveclient.exe',
    'anydesk.exe', '3utools.exe', 'itunes.exe', 'winrar.exe', '7zfm.exe',
    'fxsound.exe', 'windhawk.exe', 'core temp.exe', 'tunnelbear.exe',
    'fdm.exe', 'iloader.exe', 'adb.exe', 'cmd-here.exe', 'dnplayer.exe',
    'ivms-4200.framework.c.exe', 'tele2drive public.exe', 'antigravity ide.exe',
    'vlc.exe', 'vmware.exe',
    'openiv.exe', 'xoutput.exe', 'aniflow.exe', 'roomy.exe',
    'gametrackertray.exe', 'crashreportclient.exe', 'crashpad_handler.exe',
    'ue4prereqsetup_x64.exe', 'ueprereqsetup_x64.exe', 'vcredist_x64.exe',
    'dxsetup.exe', 'unins000.exe', 'setup.exe', 'installer.exe',
    'nvidia share.exe', 'nvcontainer.exe', 'igcctray.exe', 'igcc.exe',
    'amdrsserv.exe', 'radeonsoftware.exe', 'wallpaper32.exe', 'wallpaper64.exe'
  ]
};

export function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  ensureDirs();
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'game';
}

export function computeVaultStats(games) {
  const visible = (Array.isArray(games) ? games : []).filter(g => g && !g.ignored);
  const bySlug = new Map();
  for (const g of visible) {
    const key = g.slug || slugify(g.title || '');
    const prev = bySlug.get(key);
    if (!prev || (g.playtimeSeconds || 0) > (prev.playtimeSeconds || 0)) {
      bySlug.set(key, g);
    }
  }
  const uniqueGames = [...bySlug.values()];
  const totalSeconds = uniqueGames.reduce((sum, g) => sum + (g.playtimeSeconds || 0), 0);
  return {
    uniqueGames,
    gameCount: uniqueGames.length,
    totalSeconds,
    totalHours: (totalSeconds / 3600).toFixed(1)
  };
}

export function loadConfig() {
  const cfg = readJson(CONFIG_PATH, null);
  if (!cfg) {
    writeJsonAtomic(CONFIG_PATH, DEFAULT_CONFIG);
    return structuredClone(DEFAULT_CONFIG);
  }
  return { ...DEFAULT_CONFIG, ...cfg };
}

export function loadGames() {
  return readJson(GAMES_PATH, []);
}

export function saveGames(games) {
  writeJsonAtomic(GAMES_PATH, games);
}

export function loadSessions() {
  return readJson(SESSIONS_PATH, []);
}

export function saveSessions(sessions) {
  writeJsonAtomic(SESSIONS_PATH, sessions);
}
