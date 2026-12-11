/* ═══════════════════════════════════════════════════════════════
   PERSIST — looks (full visual state) and session restore.

   A "look" is everything visual: analyser, mode, theme, overlay
   styling, background settings, layers, FX, bindings, beat and
   BPM-clock settings. It never contains song details (title,
   artist, BPM), so one look can be reused on any track.

   The session (look + song details + export settings + images) is
   saved automatically and restored when the page is reopened.

   Images are stored as Blobs in IndexedDB (localStorage is far too
   small for them). Keys:
     session:<slot>          image currently in use
     look:<name>:<slot>      image saved with a named look
   where <slot> is bg | radial | artist.
═══════════════════════════════════════════════════════════════ */

/* ── IndexedDB image store ─────────────────────────────────── */
const ImageStore = (() => {
  const DB_NAME = 'audio-viz', STORE = 'images';
  let _db = null;

  function db() {
    if (!_db) {
      _db = new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror   = () => reject(req.error);
      });
    }
    return _db;
  }

  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx  = d.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  return {
    get(key) {
      return run('readonly', s => s.get(key)).catch(() => null);
    },
    /* put(key, null) deletes */
    put(key, blob) {
      const op = blob ? s => s.put(blob, key) : s => s.delete(key);
      return run('readwrite', op).catch(err => {
        console.warn('[ImageStore] write failed:', err);
        showToast('Could not save image: browser storage may be full', 'warn');
      });
    },
    del(key) {
      return run('readwrite', s => s.delete(key)).catch(() => {});
    },
  };
})();

/* Image slots — the loaders keep state.sourceBlob in sync */
const IMAGE_SLOTS = {
  bg:     { state: () => bgState,          load: b => loadBackgroundFromFile(b),  clear: () => clearBackground()  },
  radial: { state: () => radialImageState, load: b => loadRadialImageFromFile(b), clear: () => clearRadialImage() },
  artist: { state: () => artistCardState,  load: b => loadArtistImageFromFile(b), clear: () => clearArtistImage() },
};
const LOOK_IMAGE_SLOTS = ['bg', 'radial'];   /* the artist photo belongs to the artist, not the look */

function currentImageBlob(slot) {
  return IMAGE_SLOTS[slot].state().sourceBlob || null;
}


/* ── Look capture / apply ──────────────────────────────────── */
const LOOK_PARAM_KEYS = [
  'fftSize', 'smoothing', 'gain', 'freqScale',
  'motionAmount', 'trailAlpha', 'mirror', 'fill', 'barCount',
  'theme', 'themeName',
  'overlayEnabled', 'overlayText', 'overlayFontSize', 'overlayFontFamily',
  'overlayColor', 'overlayOpacity', 'overlayStyle', 'overlayDuration',
  'bgOpacity', 'bgBlend', 'bgFit', 'bgGradient',
  'radialImgOpacity', 'radialShape',
  'bloomIntensity', 'particleDensity', 'scopeMonoDelay', 'terrainSpeed',
  'progressBar', 'showTimer',
  'artistCardEnabled', 'artistCardOpacity', 'artistCardTimerEnabled', 'artistCardTimerDuration',
  'fxMode', 'fxIntensity',
  'beatEnabled', 'beatSensitivity',
  'bpmEnabled', 'bpmSubdivision',
  'layersEnabled',
];

const LOOK_VERSION = 2;
let LOOK_DEFAULTS = null;

function captureLook() {
  const look = { version: LOOK_VERSION, mode: getCurrentMode() };
  for (const k of LOOK_PARAM_KEYS) look[k] = params[k];
  look.bindings = JSON.parse(JSON.stringify(params.bindings));
  look.layers   = getLayerManager().layers.map(l => ({
    mode: l.mode, opacity: l.opacity, blendMode: l.blendMode,
    themeIndex: l.themeIndex, visible: l.visible,
  }));
  return look;
}

/* Snapshot the start-up state: anything a look leaves out falls back to it */
function captureLookDefaults() {
  LOOK_DEFAULTS = captureLook();
  LOOK_DEFAULTS.mode = 'bars';
}

/* Copy a look's values into params (no UI / theme / mode side effects).
   Missing or wrongly-typed values fall back to the defaults, so a
   partial look (built-in preset, old v1 preset, shared link) always
   leaves the app in a known state. */
function applyLookParams(look) {
  const d = LOOK_DEFAULTS;
  for (const k of LOOK_PARAM_KEYS) {
    const v = look[k];
    params[k] = (v !== undefined && v !== null && typeof v === typeof d[k]) ? v : d[k];
  }

  /* v1 presets nested the artist card settings */
  if (look.artistCard) {
    if (typeof look.artistCard.enabled === 'boolean') params.artistCardEnabled = look.artistCard.enabled;
    if (typeof look.artistCard.opacity === 'number')  params.artistCardOpacity = look.artistCard.opacity;
  }

  /* v1 presets stored song details inside the look. Use them only to
     fill empty song fields, and stop the old lower-third title being
     treated as free overlay text. */
  if ((look.version || 1) < 2) {
    const legacyTitle  = look.overlayStyle === 'lower-third' ? look.overlayText : look.artistCard?.trackTitle;
    const legacyArtist = look.overlaySubtext || look.artistCard?.artistName;
    if (!params.songTitle.trim()  && typeof legacyTitle  === 'string') params.songTitle  = legacyTitle.trim();
    if (!params.songArtist.trim() && typeof legacyArtist === 'string') params.songArtist = legacyArtist.trim();
    if (look.overlayStyle === 'lower-third') params.overlayText = '';
  }

  if (!THEMES[params.theme]) params.theme = 0;
  params.themeName = THEMES[params.theme].name;

  /* bindings: defaults merged with whatever the look carries */
  const b = {};
  for (const key of Object.keys(d.bindings)) {
    b[key] = { ...d.bindings[key], ...((look.bindings && look.bindings[key]) || {}) };
  }
  params.bindings = b;

  /* layers */
  const lm = getLayerManager();
  lm.layers = (Array.isArray(look.layers) ? look.layers : []).slice(0, 4)
    .filter(l => l && MODES.includes(l.mode))
    .map(l => {
      const layer = new Layer({
        mode:       l.mode,
        opacity:    typeof l.opacity === 'number' ? l.opacity : 1,
        blendMode:  typeof l.blendMode === 'string' ? l.blendMode : 'source-over',
        themeIndex: Number.isInteger(l.themeIndex) && THEMES[l.themeIndex] ? l.themeIndex : null,
      });
      layer.visible = l.visible !== false;
      return layer;
    });
  if (lm.layers.length === 0) params.layersEnabled = false;
}

function lookMode(look) {
  return MODES.includes(look.mode) ? look.mode : 'bars';
}


/* ── Session save / restore ────────────────────────────────── */
const SESSION_KEY = 'audio-viz-session-v1';
const SESSION_SAVE_MS = 1000;

const _savedImageRefs = { bg: null, radial: null, artist: null };
let _lastSessionJson  = '';
let _autosaveTimer    = null;

function buildSession() {
  return {
    version: 1,
    look: captureLook(),
    song: {
      title:  params.songTitle,
      artist: params.songArtist,
      bpm:    params.bpm,
    },
    output: {
      recordResolution: params.recordResolution,
      recordFps:        params.recordFps,
    },
    activePreset: getActivePresetName(),
    images: {
      bg:     !!currentImageBlob('bg'),
      radial: !!currentImageBlob('radial'),
      artist: !!currentImageBlob('artist'),
    },
  };
}

function saveSessionNow() {
  if (isExporting()) return;   /* export temporarily changes the view; nothing to save */

  /* Images: write only the slots whose blob changed */
  for (const slot of Object.keys(IMAGE_SLOTS)) {
    const cur = currentImageBlob(slot);
    if (cur !== _savedImageRefs[slot]) {
      _savedImageRefs[slot] = cur;
      ImageStore.put(`session:${slot}`, cur);
    }
  }

  let json;
  try { json = JSON.stringify(buildSession()); } catch (_) { return; }
  if (json === _lastSessionJson) return;
  _lastSessionJson = json;
  try { localStorage.setItem(SESSION_KEY, json); } catch (_) {}
}

function startSessionAutosave() {
  if (_autosaveTimer) return;
  _autosaveTimer = setInterval(saveSessionNow, SESSION_SAVE_MS);
  window.addEventListener('pagehide', saveSessionNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveSessionNow();
  });
}

/* Restore the last session. Returns true if one was found. */
async function restoreSession() {
  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (_) {}
  if (!session || session.version !== 1 || !session.look) return false;

  const song = session.song || {};
  if (typeof song.title  === 'string') params.songTitle  = song.title;
  if (typeof song.artist === 'string') params.songArtist = song.artist;
  if (typeof song.bpm    === 'number') params.bpm        = Math.max(40, Math.min(250, song.bpm));

  const out = session.output || {};
  if (['1080p', '1440p', '2160p', 'native'].includes(out.recordResolution)) params.recordResolution = out.recordResolution;
  if (out.recordFps === 30 || out.recordFps === 60) params.recordFps = out.recordFps;

  applyPreset(session.look, { images: 'keep', writeToHash: false });
  setActivePresetName(session.activePreset || null);

  /* Images, from IndexedDB */
  const flags = session.images || {};
  await Promise.all(Object.keys(IMAGE_SLOTS).map(async slot => {
    if (!flags[slot]) return;
    const blob = await ImageStore.get(`session:${slot}`);
    if (!blob) return;
    _savedImageRefs[slot] = blob;
    IMAGE_SLOTS[slot].load(blob);
  }));

  return true;
}


/* ── Song title from a file name ───────────────────────────── */
/* "My_Song (Remastered) - v2.mp3" → "My Song (Remastered) - v2" */
function songTitleFromFilename(name) {
  return String(name || '')
    .replace(/\.[^.]+$/, '')     /* extension */
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
