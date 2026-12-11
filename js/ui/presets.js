
const BUILT_IN_PRESETS = [
  { version:1, name:'Classic Bars',  mode:'bars',        fftSize:8192,  smoothing:0.80, gain:1.0, motionAmount:0.5, mirror:false, fill:true,  barCount:128, theme:0, themeName:'Midnight'  },
  { version:1, name:'Deep Waveform', mode:'waveform',    fftSize:4096,  smoothing:0.85, gain:1.0, motionAmount:0.5, mirror:false, fill:true,  barCount:128, theme:3, themeName:'Neon'       },
  { version:1, name:'Heat Map',      mode:'spectrogram', fftSize:16384, smoothing:0.80, gain:1.0, motionAmount:0.5, mirror:false, fill:true,  barCount:128, theme:1, themeName:'Ember'      },
  { version:1, name:'Mirror Dance',  mode:'bars',        fftSize:8192,  smoothing:0.80, gain:1.0, motionAmount:0.8, mirror:true,  fill:true,  barCount:64,  theme:5, themeName:'Sunrise'    },
  { version:1, name:'Forensic',      mode:'spectrogram', fftSize:32768, smoothing:0.50, gain:1.0, motionAmount:0.5, mirror:false, fill:true,  barCount:128, theme:4, themeName:'Monochrome' },
  { version:1, name:'Minimal Wave',  mode:'waveform',    fftSize:8192,  smoothing:0.80, gain:1.0, motionAmount:0.3, mirror:false, fill:false, barCount:128, theme:4, themeName:'Monochrome' },
  { version:1, name:'Forest Pulse',  mode:'bars',        fftSize:8192,  smoothing:0.80, gain:1.0, motionAmount:0.5, mirror:true,  fill:true,  barCount:128, theme:2, themeName:'Forest'     },
  { version:1, name:'Neon Storm',    mode:'bars',        fftSize:8192,  smoothing:0.65, gain:1.0, motionAmount:1.0, mirror:false, fill:true,  barCount:256, theme:3, themeName:'Neon'       },
  { version:1, name:'Radial Pulse',  mode:'radial',      fftSize:8192,  smoothing:0.80, gain:1.0, motionAmount:0.5, mirror:false, fill:true,  barCount:128, theme:0, themeName:'Midnight'  },
  { version:1, name:'Radial Mirror', mode:'radial',      fftSize:8192,  smoothing:0.80, gain:1.0, motionAmount:0.6, mirror:true,  fill:true,  barCount:128, theme:3, themeName:'Neon'      },
];

function encodePreset(p) {
  try {
    const json = JSON.stringify(p);
    const b64 = btoa(unescape(encodeURIComponent(json)));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  } catch (_) { return ''; }
}

function decodePreset(s) {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '=='.slice(0, (4 - b64.length % 4) % 4);
    const json = decodeURIComponent(escape(atob(pad)));
    const obj = JSON.parse(json);
    if (obj && (obj.version === 1 || obj.version === 2)) return obj;
  } catch (_) {}
  return null;
}

let activePresetName = null;
function clearActivePresetName() { activePresetName = null; }
function getActivePresetName()   { return activePresetName; }
function setActivePresetName(n)  { activePresetName = n; refreshPresetGrid(); }

const LS_KEY = 'audio-viz-presets-v1';

function loadSavedPresets() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) { return []; }
}

function persistSavedPresets(list) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(list)); } catch (_) {}
}

/* These callbacks are set by main.js to avoid circular imports */
let _applyThemeCb   = null;
let _switchModeCb   = null;
let _syncControlsCb = null;
let _markModifiedCb = null;

function initPresets({ applyTheme, switchMode, syncControlsToParams, markModified }) {
  _applyThemeCb   = applyTheme;
  _switchModeCb   = switchMode;
  _syncControlsCb = syncControlsToParams;
  _markModifiedCb = markModified;
}

function refreshPresetGrid() {
  const grid = document.getElementById('preset-grid');
  if (!grid) return;
  grid.innerHTML = '';

  const saved = loadSavedPresets();
  const all = [
    ...BUILT_IN_PRESETS.map(p => ({ ...p, _saved: false })),
    ...saved.map(p => ({ ...p, _saved: true })),
  ];

  all.forEach(preset => {
    const themeColor = (THEMES[preset.theme] || THEMES[0]).highlightColor;
    const isActive   = preset.name === activePresetName;

    const card = document.createElement('div');
    card.className = 'preset-card' + (isActive ? ' active' : '');
    card.innerHTML =
      `<span class="preset-dot" style="background:${themeColor}"></span>` +
      `<span class="preset-name"></span>` +
      (preset._saved ? `<button class="preset-delete" title="Delete">&#x2715;</button>` : '');

    card.querySelector('.preset-name').textContent = preset.name;

    card.addEventListener('click', e => {
      if (e.target.closest('.preset-delete')) return;
      applyPreset(preset);
    });

    if (preset._saved) {
      card.querySelector('.preset-delete').addEventListener('click', e => {
        e.stopPropagation();
        if (!confirm(`Delete the look "${preset.name}"?`)) return;
        const updated = loadSavedPresets().filter(p => p.name !== preset.name);
        persistSavedPresets(updated);
        deleteLookImages(preset.name);
        if (activePresetName === preset.name) activePresetName = null;
        refreshPresetGrid();
      });
    }

    grid.appendChild(card);
  });
}

function _legacyImageKey(slot, name) {
  return slot === 'bg' ? `audio-viz-bg-${name}` : `audio-viz-radial-img-${name}`;
}

function deleteLookImages(name) {
  for (const slot of LOOK_IMAGE_SLOTS) {
    ImageStore.del(`look:${name}:${slot}`);
    localStorage.removeItem(_legacyImageKey(slot, name));
  }
}

let _applyToken = 0;

/* Apply a look / preset.
   images: 'saved' — load the look's own background + radial images (or clear them)
           'clear' — clear them (built-in presets)
           'keep'  — leave the current images alone (shared links, session restore) */
function applyPreset(preset, { images = preset._saved ? 'saved' : 'clear', writeToHash = true } = {}) {
  const token = ++_applyToken;

  /* Clearing an image resets its opacity / blend params, so do it before
     the look's params are applied. Loading one doesn't touch params. */
  if (images === 'clear') {
    clearBackground();
    clearRadialImage();
  } else if (images === 'saved' && preset.name) {
    for (const slot of LOOK_IMAGE_SLOTS) {
      const legacy = localStorage.getItem(_legacyImageKey(slot, preset.name));
      const hasIdb = !!(preset.images && preset.images[slot]);
      if (!hasIdb && !legacy) { IMAGE_SLOTS[slot].clear(); continue; }
      (async () => {
        let blob = hasIdb ? await ImageStore.get(`look:${preset.name}:${slot}`) : null;
        if (!blob && legacy) {
          try { blob = await (await fetch(legacy)).blob(); } catch (_) {}
        }
        if (token !== _applyToken) return;   /* another look was picked meanwhile */
        if (blob) IMAGE_SLOTS[slot].load(blob);
      })();
    }
  }

  applyLookParams(preset);

  AudioEngine.setFftSize(params.fftSize);
  AudioEngine.setSmoothing(params.smoothing);
  AudioEngine.setGain(params.gain);
  barHeights.fill(0);
  resetOverlayTimer();
  if (params.overlayEnabled && params.overlayStyle === 'lower-third') triggerLowerThird();

  _applyThemeCb(params.theme);
  _switchModeCb(lookMode(preset));
  _syncControlsCb();

  activePresetName = preset.name || null;

  if (writeToHash && preset.name) {
    const encoded = encodePreset({ ...captureLook(), name: preset.name });
    if (encoded) history.replaceState(null, '', '#' + encoded);
  }

  refreshPresetGrid();
}

function _saveCurrentLook(name) {
  const isBuiltIn = BUILT_IN_PRESETS.some(p => p.name.toLowerCase() === name.toLowerCase());
  if (isBuiltIn) {
    showToast(`"${name}" is a built-in preset name. Pick another name.`, 'warn');
    return false;
  }

  const preset = { ...captureLook(), name, images: {} };
  for (const slot of LOOK_IMAGE_SLOTS) {
    const blob = currentImageBlob(slot);
    preset.images[slot] = !!blob;
    ImageStore.put(`look:${name}:${slot}`, blob);
    localStorage.removeItem(_legacyImageKey(slot, name));
  }

  const list = loadSavedPresets();
  const idx  = list.findIndex(p => p.name === name);
  if (idx >= 0) list[idx] = preset; else list.push(preset);
  persistSavedPresets(list);

  activePresetName = name;
  const encoded = encodePreset({ ...preset, images: undefined });
  if (encoded) history.replaceState(null, '', '#' + encoded);
  refreshPresetGrid();
  showToast(idx >= 0 ? `Look "${name}" updated` : `Look "${name}" saved`, 'info');
  return true;
}

function initSavePresetButton() {
  const input = document.getElementById('ctrl-preset-name');
  const save  = () => {
    const name = input.value.trim();
    if (!name) {
      showToast('Type a name for the look first', 'warn');
      input.focus();
      return;
    }
    if (_saveCurrentLook(name)) input.value = '';
  };
  document.getElementById('btn-save-preset').addEventListener('click', save);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });

  document.getElementById('btn-reset-look').addEventListener('click', () => {
    if (!confirm('Reset every look setting to its default and clear the background and radial images?\n\nSong details (title, artist, BPM) are kept.')) return;
    applyPreset({ ...LOOK_DEFAULTS }, { images: 'clear', writeToHash: false });
    _markModifiedCb();
    showToast('Look reset to defaults', 'info');
  });
}
