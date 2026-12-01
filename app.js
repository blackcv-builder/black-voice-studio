// Black Voice Studio - main app logic (no build step, vanilla JS)

const SAMPLE_RATE = 24000;
const MAX_SAMPLE_SECONDS = 20;
const MAX_CHUNK_CHARS = 200;
const SENTENCE_SILENCE_SEC = 0.15;
const PARAGRAPH_SILENCE_SEC = 0.4;

const $ = (id) => document.getElementById(id);

const els = {
  deviceBadge: $('deviceBadge'),
  modelStatus: $('modelStatus'),
  loadBtn: $('loadBtn'),
  loadProgressWrap: $('loadProgressWrap'),
  loadProgressBar: $('loadProgressBar'),
  loadProgressText: $('loadProgressText'),
  voiceStatus: $('voiceStatus'),
  recordBtn: $('recordBtn'),
  recordTimer: $('recordTimer'),
  uploadInput: $('uploadInput'),
  samplePreview: $('samplePreview'),
  sampleAudio: $('sampleAudio'),
  sampleInfo: $('sampleInfo'),
  scriptInput: $('scriptInput'),
  charCount: $('charCount'),
  langWarning: $('langWarning'),
  exaggeration: $('exaggeration'),
  saveVoiceBtn: $('saveVoiceBtn'),
  guidedBtn: $('guidedBtn'),
  guidedPanel: $('guidedPanel'),
  guidedStepLabel: $('guidedStepLabel'),
  guidedSentence: $('guidedSentence'),
  guidedRecordBtn: $('guidedRecordBtn'),
  guidedStatus: $('guidedStatus'),
  optClone: $('optClone'),
  optAmerican: $('optAmerican'),
  optBritish: $('optBritish'),
  cloneControls: $('cloneControls'),
  builtinNote: $('builtinNote'),
  exVal: $('exVal'),
  generateBtn: $('generateBtn'),
  genProgressWrap: $('genProgressWrap'),
  genProgressBar: $('genProgressBar'),
  genProgressText: $('genProgressText'),
  result: $('result'),
  resultAudio: $('resultAudio'),
  resultInfo: $('resultInfo'),
  downloadMp3: $('downloadMp3'),
  downloadWav: $('downloadWav'),
  errorBox: $('errorBox'),
  genHint: $('genHint'),
};

// ---------- Worker wrapper ----------
const worker = new Worker('worker.js', { type: 'module' });
const waiters = new Map(); // type -> {resolve, reject}

worker.addEventListener('message', (e) => {
  const { type, data } = e.data;
  if (type === 'load:progress') return onLoadProgress(data);
  if (type === 'load:device') return onDeviceInfo(data);
  if (type === 'error') {
    const w = [...waiters.values()][0];
    waiters.clear();
    const err = new Error(data.message || 'Unknown engine error');
    if (w) w.reject(err);
    else showError(err.message);
    return;
  }
  const w = waiters.get(type);
  if (w) {
    waiters.delete(type);
    w.resolve(data);
  }
});

worker.addEventListener('error', (e) => {
  showError('Engine worker failed: ' + (e.message || 'unknown error'));
});

function send(type, data, transfer) {
  return new Promise((resolve, reject) => {
    const doneType = type + ':complete';
    waiters.set(doneType, { resolve, reject });
    worker.postMessage({ type, data }, transfer || []);
  });
}

// ---------- State ----------
let engineReady = false;
let engineLoading = false;
let lastLoadPct = 0;
let samplePCM = null; // Float32Array @ 24kHz mono - the ACTIVE sample
let myVoicePCM = null; // the user's own recorded/uploaded sample (stock voices never clobber it)
let stockPCM = null;   // currently loaded built-in stock voice
let activeVoice = 'clone'; // 'clone' | 'american' | 'british'
let sampleDuration = 0;
let lastWavBlob = null;
let lastMp3Blob = null;
let lastDuration = 0;

// ---------- Error / status ----------
function showError(msg) {
  els.errorBox.textContent = String(msg);
  els.errorBox.classList.remove('hidden');
}
function clearError() {
  els.errorBox.classList.add('hidden');
  els.errorBox.textContent = '';
}
function setPill(el, text, ok) {
  el.textContent = text;
  el.classList.toggle('pill-ok', !!ok);
  el.classList.toggle('pill-warn', !ok);
}
function refreshGenerateEnabled() {
  const ready = !!(engineReady && samplePCM && els.scriptInput.value.trim().length > 0 && !hasUnsupportedScript(els.scriptInput.value));
  // The button is always tappable; when something is missing the click handler says what and scrolls to it.
  els.generateBtn.classList.toggle('btn-dim', !ready);
  updateGenHint();
}

function updateGenHint() {
  const h = els.genHint;
  if (hasUnsupportedScript(els.scriptInput.value)) {
    h.textContent = '\u26A0 The free engine reads English letters only - Arabic will not work. Write the script in English.';
    return;
  }
  if (!engineReady) {
    h.textContent = engineLoading
      ? '\u23F3 Engine is downloading (' + lastLoadPct + '%) - one time only. This button turns on by itself when it finishes.'
      : '\u2B07 The engine is not loaded yet. It downloads once (~1.5 GB) and starts by itself when you record a voice or write a script - or tap "Load engine" above.';
    return;
  }
  if (!samplePCM) { h.textContent = '\u2B05 Step 1: record your voice (or pick a stock accent) first.'; return; }
  if (!els.scriptInput.value.trim()) { h.textContent = '\u2B05 Step 2: write your script above, then tap Generate.'; return; }
  h.textContent = '';
}

// ---------- Engine loading ----------
function onDeviceInfo(data) {
  els.deviceBadge.classList.remove('hidden');
  els.deviceBadge.textContent = data.device === 'webgpu'
    ? '⚡ WebGPU acceleration'
    : '🐢 CPU mode (WebGPU unavailable' + (data.reason ? ': ' + data.reason : '') + ')';
}

const fileProgress = new Map();
function onLoadProgress(p) {
  if (!p) return;
  if (p.status === 'progress' && p.file) {
    fileProgress.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    let loaded = 0, total = 0;
    for (const v of fileProgress.values()) { loaded += v.loaded; total += v.total; }
    if (total > 0) {
      const pct = Math.min(100, Math.round((loaded / total) * 100));
      lastLoadPct = pct;
      updateGenHint();
      els.loadProgressBar.style.width = pct + '%';
      els.loadProgressText.textContent =
        'Downloading engine… ' + pct + '% (' + fmtMB(loaded) + ' / ' + fmtMB(total) + ') — ' + p.file;
    } else {
      els.loadProgressText.textContent = 'Downloading engine… ' + p.file;
    }
  } else if (p.status === 'initiate' && p.file) {
    els.loadProgressText.textContent = 'Downloading engine… ' + p.file;
  } else if (p.status === 'done' && p.file) {
    fileProgress.set(p.file, { loaded: (fileProgress.get(p.file) || {}).total || 0, total: (fileProgress.get(p.file) || {}).total || 0 });
  } else if (p.status === 'ready') {
    // model assembled
  }
}

function fmtMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(0) + ' MB';
}

async function startEngineLoad() {
  if (engineReady || engineLoading) return;
  engineLoading = true;
  clearError();
  els.loadBtn.disabled = true;
  els.loadProgressWrap.classList.remove('hidden');
  setPill(els.modelStatus, 'Loading…', false);
  updateGenHint();
  try {
    const res = await send('load', {});
    engineReady = true;
    setPill(els.modelStatus, 'Ready (' + (res.device === 'webgpu' ? 'WebGPU' : 'CPU') + ')', true);
    els.loadProgressBar.style.width = '100%';
    els.loadProgressText.textContent = 'Engine ready.';
    els.loadBtn.classList.add('hidden');
  } catch (err) {
    setPill(els.modelStatus, 'Load failed', false);
    els.loadBtn.disabled = false;
    showError('Engine failed to load: ' + err.message + '\nCheck your connection and try again (the download is ~1.5 GB the first time).');
  }
  engineLoading = false;
  refreshGenerateEnabled();
}
els.loadBtn.addEventListener('click', startEngineLoad);

// The engine starts by itself the moment the user has a voice or a script.
function ensureEngineAuto() { startEngineLoad(); }
function scrollToScript() {
  setTimeout(() => els.scriptInput.scrollIntoView({ behavior: 'smooth', block: 'center' }), 450);
}

// ---------- Voice source selector (clone / American / British) ----------
const BUILTIN_VOICES = {
  american: { url: 'american.wav', label: 'American built-in voice' },
  british: { url: 'british.wav', label: 'British built-in voice' },
};

function selectVoiceOption(which) {
  for (const [key, btn] of Object.entries({ clone: els.optClone, american: els.optAmerican, british: els.optBritish })) {
    btn.classList.toggle('voice-opt-active', key === which);
  }
  els.cloneControls.classList.toggle('hidden', which !== 'clone');
  els.builtinNote.classList.toggle('hidden', which === 'clone');
  activeVoice = which;
  if (which === 'clone') {
    // Coming back to his own voice: his recording is never lost.
    samplePCM = myVoicePCM;
    setPill(els.voiceStatus, myVoicePCM ? 'Voice ready \u2713' : 'No voice yet', !!myVoicePCM);
    refreshGenerateEnabled();
  }
}

const stockCache = {};
async function useBuiltinVoice(which) {
  selectVoiceOption(which);
  clearError();
  const v = BUILTIN_VOICES[which];
  try {
    setPill(els.voiceStatus, 'Loading voice…', false);
    let blob = stockCache[which];
    if (!blob) {
      const res = await fetch(v.url);
      if (!res.ok) throw new Error('could not load ' + v.url);
      blob = await res.blob();
      stockCache[which] = blob;
    }
    const pcm = await decodeToPCM(blob);
    stockPCM = pcm;
    samplePCM = pcm;
    sampleDuration = pcm.length / SAMPLE_RATE;
    showSampleUI(pcm, v.label);
    setPill(els.voiceStatus, 'Voice ready \u2713', true);
    refreshGenerateEnabled();
    ensureEngineAuto();
    scrollToScript();
  } catch (err) {
    setPill(els.voiceStatus, 'No voice yet', false);
    showError('Could not load the built-in voice: ' + err.message);
  }
}

els.optClone.addEventListener('click', () => selectVoiceOption('clone'));
els.optAmerican.addEventListener('click', () => useBuiltinVoice('american'));
els.optBritish.addEventListener('click', () => useBuiltinVoice('british'));

// ---------- Voice sample: shared recorder ----------
let mediaRecorder = null;
let recordChunks = [];
let recordStart = 0;
let recordInterval = null;
let recordOnStop = null;
let recordBtnEl = null;
let recordBtnIdleText = '● Record';

function isRecording() {
  return mediaRecorder && mediaRecorder.state === 'recording';
}

async function startRecording(btnEl, idleText, onStop) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  recordChunks = [];
  recordOnStop = onStop;
  recordBtnEl = btnEl;
  recordBtnIdleText = idleText;
  mediaRecorder = new MediaRecorder(stream);
  mediaRecorder.addEventListener('dataavailable', (e) => {
    if (e.data && e.data.size) recordChunks.push(e.data);
  });
  mediaRecorder.addEventListener('stop', async () => {
    stream.getTracks().forEach((t) => t.stop());
    stopRecordUI();
    const blob = new Blob(recordChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
    const cb = recordOnStop;
    recordOnStop = null;
    if (cb) {
      try { await cb(blob); } catch (err) { showError('Could not use the recording: ' + err.message); }
    }
  });
  mediaRecorder.start();
  recordStart = Date.now();
  btnEl.textContent = '■ Stop';
  btnEl.classList.add('recording');
  els.recordTimer.classList.remove('hidden');
  recordInterval = setInterval(() => {
    const s = Math.floor((Date.now() - recordStart) / 1000);
    els.recordTimer.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    if (s >= MAX_SAMPLE_SECONDS) mediaRecorder.stop();
  }, 250);
}

function stopRecordUI() {
  clearInterval(recordInterval);
  if (recordBtnEl) {
    recordBtnEl.textContent = recordBtnIdleText;
    recordBtnEl.classList.remove('recording');
  }
  recordBtnEl = null;
  els.recordTimer.classList.add('hidden');
}

els.recordBtn.addEventListener('click', async () => {
  clearError();
  if (isRecording()) { mediaRecorder.stop(); return; }
  try {
    await startRecording(els.recordBtn, '● Record', async (blob) => {
      await acceptSampleBlob(blob, 'my recording', true);
    });
  } catch (err) {
    showError('Microphone not available: ' + err.message + ' — or upload an audio file instead.');
  }
});

// ---------- Guided studio: read 3 short sentences, we build the sample ----------
const GUIDED_SENTENCES = [
  'The quick brown fox jumps over the lazy dog, and runs into the bright morning light.',
  'I make videos for my channel, and I want my voice to sound clear, warm, and strong.',
  'Counting is easy: one, two, three, four, five. Welcome to Black Voice Studio.',
];
let guidedIdx = 0;
let guidedParts = [];

function guidedShowSentence() {
  els.guidedStepLabel.textContent = 'Sentence ' + (guidedIdx + 1) + ' of ' + GUIDED_SENTENCES.length;
  els.guidedSentence.textContent = '\u201C' + GUIDED_SENTENCES[guidedIdx] + '\u201D';
}

els.guidedBtn.addEventListener('click', () => {
  clearError();
  if (isRecording()) { mediaRecorder.stop(); return; }
  guidedIdx = 0;
  guidedParts = [];
  els.guidedPanel.classList.remove('hidden');
  els.guidedStatus.textContent = 'Read the sentence out loud, clearly, at your normal speed. Then record the next one.';
  guidedShowSentence();
});

els.guidedRecordBtn.addEventListener('click', async () => {
  clearError();
  if (isRecording()) { mediaRecorder.stop(); return; }
  try {
    await startRecording(els.guidedRecordBtn, '● Record this sentence', async (blob) => {
      const pcm = await decodeToPCM(blob);
      if (pcm.length < SAMPLE_RATE * 0.8) throw new Error('That take was too short — say the whole sentence.');
      guidedParts.push(pcm);
      const secs = (pcm.length / SAMPLE_RATE).toFixed(1);
      guidedIdx++;
      if (guidedIdx < GUIDED_SENTENCES.length) {
        els.guidedStatus.textContent = '\u2713 Sentence ' + guidedIdx + ' recorded (' + secs + 's). One more:';
        guidedShowSentence();
      } else {
        els.guidedStatus.textContent = '\u2713 All ' + GUIDED_SENTENCES.length + ' sentences recorded. Building your voice sample\u2026';
        const gap = new Float32Array(Math.round(0.3 * SAMPLE_RATE));
        const total = guidedParts.reduce((s, a) => s + a.length + gap.length, 0);
        const full = new Float32Array(total);
        let off = 0;
        for (const p of guidedParts) { full.set(p, off); off += p.length; full.set(gap, off); off += gap.length; }
        acceptPCM(full, 'guided studio recording', true);
        els.guidedStatus.textContent = '\u2713 Done! Your voice sample is ready below.';
      }
    });
  } catch (err) {
    showError('Microphone not available: ' + err.message + ' — or upload an audio file instead.');
  }
});

// ---------- Voice sample: upload ----------
els.uploadInput.addEventListener('change', async () => {
  clearError();
  const file = els.uploadInput.files && els.uploadInput.files[0];
  if (!file) return;
  try {
    await acceptSampleBlob(file, file.name, true);
  } catch (err) {
    showError('Could not use that file: ' + err.message);
  }
  els.uploadInput.value = '';
});

async function acceptSampleBlob(blob, label, mine) {
  setPill(els.voiceStatus, 'Processing…', false);
  const pcm = await decodeToPCM(blob);
  acceptPCM(pcm, label, mine);
}

// ---------- Voice profile persistence (IndexedDB + downloadable voice file) ----------
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('black-voice-studio', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSet(key, value) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveVoiceProfile(pcm, label) {
  try {
    await idbSet('voiceProfile', { pcm: pcm.buffer.slice(0), label, savedAt: Date.now() });
  } catch (e) { /* storage full or blocked: non-fatal */ }
}

async function restoreVoiceProfile() {
  try {
    const rec = await idbGet('voiceProfile');
    if (rec && rec.pcm && rec.pcm.byteLength > 0) {
      const cleanLabel = (rec.label || 'saved voice').replace(/ \(restored\)+$/, '');
      acceptPCM(new Float32Array(rec.pcm), cleanLabel + ' (restored)', true);
    }
  } catch (e) { /* no saved voice */ }
}

els.saveVoiceBtn.addEventListener('click', () => {
  clearError();
  if (!samplePCM) return;
  downloadBlob(encodeWAV(samplePCM, SAMPLE_RATE), 'my-black-voice.wav');
});

function acceptPCM(pcm, label, mine) {
  const capped = pcm.length > MAX_SAMPLE_SECONDS * SAMPLE_RATE
    ? pcm.slice(0, MAX_SAMPLE_SECONDS * SAMPLE_RATE)
    : pcm;
  if (capped.length < SAMPLE_RATE * 2) {
    setPill(els.voiceStatus, 'No voice yet', false);
    throw new Error('Sample is too short — record or upload at least ~3 seconds of speech.');
  }
  if (mine) myVoicePCM = capped;
  if (mine && activeVoice !== 'clone') selectVoiceOption('clone');
  samplePCM = mine ? myVoicePCM : capped;
  sampleDuration = samplePCM.length / SAMPLE_RATE;

  showSampleUI(samplePCM, label);
  setPill(els.voiceStatus, 'Voice ready ✓', true);
  if (mine) saveVoiceProfile(samplePCM, label);
  refreshGenerateEnabled();
  ensureEngineAuto();
  scrollToScript();
}

function showSampleUI(pcm, label) {
  const dur = pcm.length / SAMPLE_RATE;
  const wav = encodeWAV(pcm, SAMPLE_RATE);
  els.sampleAudio.src = URL.createObjectURL(wav);
  els.samplePreview.classList.remove('hidden');
  els.sampleInfo.textContent = label + ' · ' + dur.toFixed(1) + 's (first ' + MAX_SAMPLE_SECONDS + 's used)';
  els.saveVoiceBtn.classList.remove('hidden');
}

async function decodeToPCM(blob) {
  const ab = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  try {
    const decoded = await ac.decodeAudioData(ab);
    const frames = Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE));
    const off = new OfflineAudioContext(1, frames, SAMPLE_RATE);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start(0);
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  } finally {
    ac.close && ac.close();
  }
}

// ---------- Script ----------
const NON_LATIN = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0590-\u05FF\u0900-\u097F\u0E00-\u0E7F\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF\u4E00-\u9FFF]/;

function hasUnsupportedScript(text) {
  return NON_LATIN.test(text);
}

els.scriptInput.addEventListener('input', () => {
  const len = els.scriptInput.value.length;
  els.charCount.textContent = len + ' chars';
  els.langWarning.classList.toggle('hidden', !hasUnsupportedScript(els.scriptInput.value));
  refreshGenerateEnabled();
  if (els.scriptInput.value.trim()) ensureEngineAuto();
});

els.exaggeration.addEventListener('input', () => {
  els.exVal.textContent = els.exaggeration.value;
});

// ---------- Text chunking (sentence-aware) ----------
function splitTextIntoChunks(text, maxChars = MAX_CHUNK_CHARS) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [{ text: trimmed, type: 'paragraph_start' }];

  const paragraphs = trimmed.split(/\n\s*\n/).filter((p) => p.trim());
  const chunks = [];
  for (const paragraph of paragraphs) {
    const sentences = splitIntoSentences(paragraph.trim());
    let first = true;
    for (const sentence of sentences) {
      const type = first ? 'paragraph_start' : 'sentence';
      first = false;
      if (sentence.length <= maxChars) {
        chunks.push({ text: sentence, type });
      } else {
        splitLong(sentence, maxChars).forEach((clause, i) => {
          chunks.push({ text: clause, type: i === 0 ? type : 'sentence' });
        });
      }
    }
  }
  return chunks;
}

function splitIntoSentences(text) {
  const out = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    cur += text[i];
    if ('.!?'.includes(text[i]) && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
      out.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

function splitLong(text, maxChars) {
  const words = text.split(/\s+/);
  const parts = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > maxChars) {
      parts.push(cur.trim());
      cur = w;
    } else {
      cur = cur ? cur + ' ' + w : w;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

// ---------- WAV ----------
function encodeWAV(float32Array, sampleRate) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = float32Array.length * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

// ---------- MP3 (lamejs, resampled to 44.1kHz, 128 kbps mono) ----------
async function encodeMP3(float32Array, sampleRate) {
  const targetRate = 44100;
  const frames = Math.ceil((float32Array.length / sampleRate) * targetRate);
  const off = new OfflineAudioContext(1, frames, targetRate);
  const buf = off.createBuffer(1, float32Array.length, sampleRate);
  buf.getChannelData(0).set(float32Array);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start(0);
  const rendered = await off.startRendering();
  const data = rendered.getChannelData(0);

  const samples = new Int16Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const s = Math.max(-1, Math.min(1, data[i]));
    samples[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }

  const encoder = new lamejs.Mp3Encoder(1, targetRate, 128);
  const mp3Data = [];
  const blockSize = 1152;
  for (let i = 0; i < samples.length; i += blockSize) {
    const chunk = samples.subarray(i, i + blockSize);
    const bufOut = encoder.encodeBuffer(chunk);
    if (bufOut.length > 0) mp3Data.push(new Int8Array(bufOut));
  }
  const end = encoder.flush();
  if (end.length > 0) mp3Data.push(new Int8Array(end));
  return new Blob(mp3Data, { type: 'audio/mpeg' });
}

// ---------- Generate ----------
els.generateBtn.addEventListener('click', async () => {
  clearError();
  els.result.classList.add('hidden');
  const text = els.scriptInput.value.trim();
  // Missing something? Say exactly what and scroll to it instead of silently doing nothing.
  if (hasUnsupportedScript(els.scriptInput.value)) {
    els.scriptInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateGenHint();
    return;
  }
  if (!engineReady) {
    ensureEngineAuto();
    document.getElementById('modelCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateGenHint();
    return;
  }
  if (!samplePCM) {
    els.voiceStatus.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateGenHint();
    return;
  }
  if (!text) {
    els.scriptInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    els.scriptInput.focus();
    updateGenHint();
    return;
  }

  els.generateBtn.disabled = true;
  els.genProgressWrap.classList.remove('hidden');
  els.genProgressBar.style.width = '0%';
  els.genProgressText.textContent = 'Analyzing your voice sample…';

  try {
    // (Re)encode the speaker for each run: cheap and always in sync.
    const buf = samplePCM.buffer.slice(samplePCM.byteOffset, samplePCM.byteOffset + samplePCM.byteLength);
    await send('encode_speaker', { id: 'voice', audioData: buf }, [buf]);

    const chunks = splitTextIntoChunks(text);
    const parts = [];
    const t0 = performance.now();

    for (let i = 0; i < chunks.length; i++) {
      els.genProgressText.textContent = 'Generating speech… part ' + (i + 1) + ' of ' + chunks.length;
      els.genProgressBar.style.width = Math.round((i / chunks.length) * 90) + '%';

      // Same fixed speaker embedding + settings for every part = consistent voice.
      // Retry a failed part once so a long render doesn't break halfway.
      let res = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 2 && !res; attempt++) {
        try {
          res = await send('generate', {
            text: chunks[i].text,
            speakerId: 'voice',
            exaggeration: parseFloat(els.exaggeration.value),
            maxNewTokens: 256,
          });
        } catch (e) { lastErr = e; }
      }
      if (!res) throw lastErr || new Error('part ' + (i + 1) + ' failed');

      const pcm = new Float32Array(res.waveform);
      if (chunks[i].type === 'paragraph_start' && i > 0) {
        parts.push(new Float32Array(Math.round(PARAGRAPH_SILENCE_SEC * SAMPLE_RATE)));
      } else if (i > 0) {
        parts.push(new Float32Array(Math.round(SENTENCE_SILENCE_SEC * SAMPLE_RATE)));
      }
      parts.push(pcm);
    }

    const totalLen = parts.reduce((s, a) => s + a.length, 0);
    const full = new Float32Array(totalLen);
    let off = 0;
    for (const a of parts) { full.set(a, off); off += a.length; }

    const genSec = ((performance.now() - t0) / 1000).toFixed(1);
    lastWavBlob = encodeWAV(full, SAMPLE_RATE);
    lastMp3Blob = null;
    lastDuration = full.length / SAMPLE_RATE;

    els.resultAudio.src = URL.createObjectURL(lastWavBlob);
    els.result.classList.remove('hidden');
    els.resultInfo.textContent =
      'Duration: ' + lastDuration.toFixed(1) + 's · generated in ' + genSec + 's · sample rate ' + SAMPLE_RATE + ' Hz';
    els.genProgressBar.style.width = '100%';
    els.genProgressText.textContent = 'Done ✓ — listen, then download.';
  } catch (err) {
    showError('Generation failed: ' + err.message);
    els.genProgressText.textContent = '';
  } finally {
    els.generateBtn.disabled = false;
    refreshGenerateEnabled();
  }
});

// ---------- Downloads ----------
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

els.downloadMp3.addEventListener('click', async () => {
  clearError();
  if (!lastWavBlob) return;
  els.downloadMp3.disabled = true;
  els.downloadMp3.textContent = 'Encoding MP3…';
  try {
    if (!lastMp3Blob) {
      const pcm = await decodeToPCM(lastWavBlob);
      lastMp3Blob = await encodeMP3(pcm, SAMPLE_RATE);
    }
    downloadBlob(lastMp3Blob, 'black-voice-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.mp3');
  } catch (err) {
    showError('MP3 encoding failed: ' + err.message + ' — try the WAV download instead.');
  } finally {
    els.downloadMp3.disabled = false;
    els.downloadMp3.textContent = '⬇ Download MP3 (high quality)';
  }
});

els.downloadWav.addEventListener('click', () => {
  if (lastWavBlob) downloadBlob(lastWavBlob, 'black-voice.wav');
});

// ---------- Boot ----------
refreshGenerateEnabled();
restoreVoiceProfile();
