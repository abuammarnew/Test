// daw_addon.js — ملحق احترافي لـ audio_studio_pro_full.html
// الإصدار 2.2: بدون لاق، موجة صوتية، سحب مؤشر، قص ذكي، اختصارات، سحب وإفلات.
(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const MAX_HISTORY = 4;          // نسخ أقل = ذاكرة أقل على الجوال
  const ANALYSIS_WIN = 0.02;      // نافذة تحليل الصمت (ثانية)

  // ---------- الحالة ----------
  let ctx = null;
  let buffer = null;
  let history = [];
  let regions = [];
  let peaks = null;               // قمم الموجة محسوبة مسبقاً
  let peaksWidth = 0;

  let source = null;
  let dryGain = null;
  let wetGain = null;
  let playing = false;
  let scrubbing = false;
  let startCtxTime = 0;
  let startOffset = 0;
  let rafId = 0;
  let lastBlobUrl = null;
  let resizeTimer = 0;

  // ---------- أدوات ----------
  async function ensureCtx() {
    if (!ctx && AudioCtx) {
      ctx = window.__dawSharedCtx || new AudioCtx();
      window.__dawSharedCtx = ctx; // مشاركة سياق واحد لتخفيف الحمل
    }
    if (ctx && ctx.state === 'suspended') {
      try { await ctx.resume(); } catch (_) {}
    }
    return ctx;
  }

  function setStatus(msg) {
    const el = byId('addonStatus');
    if (el) el.textContent = msg;
    window.dispatchEvent(new CustomEvent('daw:status', { detail: { message: msg, source: 'daw_addon' } }));
  }

  function fmt(sec) {
    sec = Math.max(0, sec || 0);
    const m = Math.floor(sec / 60);
    const s = (sec % 60).toFixed(2).padStart(5, '0');
    return `${String(m).padStart(2, '0')}:${s}`;
  }

  function rate() {
    return Math.pow(2, parseFloat(byId('addonPitchRange')?.value || 0) / 12);
  }

  function currentPos() {
    if (!buffer) return 0;
    if (!playing || scrubbing || !ctx) return startOffset;
    const p = startOffset + (ctx.currentTime - startCtxTime) * rate();
    return Math.min(buffer.duration, p);
  }

  // ---------- الواجهة ----------
  function mount() {
    if (byId('dawAddonBar')) return;
    const host = byId('proExpansionCard') || document.querySelector('.app') || document.body;

    if (!byId('dawAddonStyle')) {
      const style = document.createElement('style');
      style.id = 'dawAddonStyle';
      style.textContent = `
        #dawAddonBar{margin-top:12px}
        #dawAddonBar .row{margin-bottom:8px}
        #addonWaveWrap{position:relative;width:100%;height:110px;border:1px solid var(--border,#27344f);
          border-radius:12px;background:var(--ruler-bg,#0e1420);overflow:hidden;direction:ltr;touch-action:none;cursor:pointer}
        #addonWave{position:absolute;inset:0;width:100%;height:100%}
        #addonHead{position:absolute;top:0;bottom:0;left:0;width:2px;background:#f43f5e;pointer-events:none;will-change:transform}
        .addonReg{position:absolute;top:0;bottom:0;background:var(--ai-bg,rgba(245,158,11,.25));pointer-events:none}
        #addonDrop.drag{outline:2px dashed var(--accent,#38bdf8)}
        #dawAddonBar input[type=range]{min-width:110px}
      `;
      document.head.appendChild(style);
    }

    const bar = document.createElement('div');
    bar.id = 'dawAddonBar';
    bar.className = 'export-box';
    bar.innerHTML = `
      <div class="card-title"><span>🧩 الملحق الاحترافي</span>
        <span class="muted" id="addonTime">00:00.00 / 00:00.00</span></div>
      <div class="row" id="addonDrop">
        <label class="chip">📂 رفع <input id="addonFileInput" type="file" accept="audio/*" hidden /></label>
        <button id="addonDemoBtn" type="button">🎼 مقطع تجريبي</button>
        <button id="addonPlayBtn" class="primary" type="button" disabled>▶️ تشغيل</button>
        <button id="addonStopBtn" type="button" disabled>⏹️ إيقاف</button>
        <button id="addonUndoBtn" type="button" disabled>↩️ تراجع</button>
      </div>
      <div id="addonWaveWrap"><canvas id="addonWave"></canvas><div id="addonHead"></div></div>
      <div class="row">
        <label class="muted">تنعيم الحواف
          <input id="addonFadeRange" type="range" min="0" max="120" step="5" value="20" />
          <span id="addonFadeVal">20 ms</span></label>
        <label class="muted">الطبقة
          <input id="addonPitchRange" type="range" min="-12" max="12" step="0.1" value="0" />
          <span id="addonPitchVal">0.0 st</span></label>
        <label class="muted">بصمة المعاينة
          <input id="addonScrubRange" type="range" min="0" max="100" step="1" value="0" />
          <span id="addonScrubVal">0%</span></label>
        <label class="muted">عتبة الصمت
          <input id="addonSilRange" type="range" min="-65" max="-20" step="1" value="-42" />
          <span id="addonSilVal">-42 dB</span></label>
      </div>
      <div class="row">
        <button id="addonAiDetectBtn" type="button" disabled>🔍 رصد الصمت</button>
        <button id="addonApplyAiBtn" class="danger" type="button" disabled>✂️ حذف الصمت</button>
        <button id="addonNormBtn" type="button" disabled>📈 تسوية المستوى</button>
        <button id="addonSendMainBtn" class="primary" type="button" disabled>⬆️ إرسال للاستوديو الرئيسي</button>
        <button id="addonExportWavBtn" class="success" type="button" disabled>💾 تصدير WAV</button>
      </div>
      <div class="muted" id="addonStatus">جاهز. اختصارات: المسافة = تشغيل/إيقاف، Ctrl+Z = تراجع.</div>
      <div id="addonDlBox" style="display:none">
        <audio id="addonDlAudio" controls style="width:100%"></audio>
        <a id="addonDlLink" class="btn" download="addon_export.wav">⬇️ تحميل WAV</a>
      </div>
    `;
    host.appendChild(bar);
  }

  function syncButtons() {
    const has = !!buffer;
    const dis = (id, v) => { const el = byId(id); if (el) el.disabled = v; };
    dis('addonPlayBtn', !has);
    dis('addonStopBtn', !has);
    dis('addonUndoBtn', history.length === 0);
    dis('addonAiDetectBtn', !has);
    dis('addonApplyAiBtn', regions.length === 0);
    dis('addonNormBtn', !has);
    dis('addonSendMainBtn', !has);
    dis('addonExportWavBtn', !has);
  }

  // ---------- الموجة (مرسومة مرة واحدة، والمؤشر يتحرك بـ CSS فقط) ----------
  function computePeaks(width) {
    if (!buffer || width < 1) { peaks = null; return; }
    const ch = buffer.getChannelData(0);
    const per = Math.max(1, Math.floor(ch.length / width));
    const out = new Float32Array(width * 2);
    for (let x = 0; x < width; x++) {
      let mn = 1, mx = -1;
      const s = x * per;
      const e = Math.min(ch.length, s + per);
      const step = Math.max(1, Math.floor((e - s) / 64));
      for (let i = s; i < e; i += step) {
        const v = ch[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      out[x * 2] = mn > mx ? 0 : mn;
      out[x * 2 + 1] = mn > mx ? 0 : mx;
    }
    peaks = out;
    peaksWidth = width;
  }

  function drawWave() {
    const cv = byId('addonWave');
    const wrap = byId('addonWaveWrap');
    if (!cv || !wrap) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(wrap.clientWidth * dpr));
    const h = Math.max(1, Math.floor(wrap.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!buffer) return;
    if (!peaks || peaksWidth !== w) computePeaks(w);
    const color = getComputedStyle(document.body).getPropertyValue('--wave').trim() || '#22d3ee';
    g.fillStyle = color;
    const mid = h / 2;
    for (let x = 0; x < w; x++) {
      const mn = peaks[x * 2], mx = peaks[x * 2 + 1];
      const y1 = mid - mx * mid * 0.95;
      const y2 = mid - mn * mid * 0.95;
      g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }
    drawRegions();
  }

  function drawRegions() {
    const wrap = byId('addonWaveWrap');
    if (!wrap) return;
    wrap.querySelectorAll('.addonReg').forEach((n) => n.remove());
    if (!buffer) return;
    const d = buffer.duration;
    const frag = document.createDocumentFragment();
    for (const [s, e] of regions) {
      const el = document.createElement('div');
      el.className = 'addonReg';
      el.style.left = `${(s / d) * 100}%`;
      el.style.width = `${((e - s) / d) * 100}%`;
      frag.appendChild(el);
    }
    wrap.appendChild(frag);
  }

  function updateHead() {
    const wrap = byId('addonWaveWrap');
    const head = byId('addonHead');
    const tm = byId('addonTime');
    if (!wrap || !head) return;
    const pos = currentPos();
    const dur = buffer ? buffer.duration : 0;
    const x = dur ? (pos / dur) * wrap.clientWidth : 0;
    head.style.transform = `translate3d(${x}px,0,0)`;
    if (tm) tm.textContent = `${fmt(pos)} / ${fmt(dur)}`;
  }

  function loop() {
    updateHead();
    if (playing && !scrubbing) rafId = requestAnimationFrame(loop);
  }

  // ---------- التشغيل ----------
  function killSource() {
    if (source) {
      source.onended = null;
      try { source.stop(); } catch (_) {}
      try { source.disconnect(); } catch (_) {}
      source = null;
    }
    try { dryGain?.disconnect(); wetGain?.disconnect(); } catch (_) {}
    dryGain = wetGain = null;
  }

  function applyScrubGains() {
    if (!dryGain || !wetGain) return;
    const s = parseFloat(byId('addonScrubRange')?.value || 0) / 100;
    dryGain.gain.value = 1 - s * 0.65;
    wetGain.gain.value = s * 0.65;
  }

  async function play(from) {
    const c = await ensureCtx();
    if (!c || !buffer) return;
    killSource();
    cancelAnimationFrame(rafId);

    if (typeof from === 'number') startOffset = Math.max(0, Math.min(buffer.duration, from));
    if (startOffset >= buffer.duration - 0.05) startOffset = 0;

    const src = c.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate();

    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1100;
    filter.Q.value = 1.4;

    dryGain = c.createGain();
    wetGain = c.createGain();
    src.connect(dryGain).connect(c.destination);
    src.connect(filter).connect(wetGain).connect(c.destination);
    applyScrubGains();

    src.onended = () => {
      if (source !== src || scrubbing) return;
      playing = false;
      startOffset = 0;
      updateHead();
    };
    src.start(0, startOffset);
    source = src;
    startCtxTime = c.currentTime;
    playing = true;
    loop();
  }

  function pause(reset) {
    if (playing) startOffset = currentPos();
    playing = false;
    killSource();
    cancelAnimationFrame(rafId);
    if (reset) startOffset = 0;
    updateHead();
  }

  function togglePlay() {
    if (!buffer) return;
    playing ? pause(false) : play();
  }

  // ---------- التحرير ----------
  async function pushHistory() {
    if (!buffer) return;
    const c = await ensureCtx();
    if (!c) return;
    const copy = c.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      copy.getChannelData(ch).set(buffer.getChannelData(ch));
    }
    history.push(copy);
    if (history.length > MAX_HISTORY) history.shift();
  }

  function setBuffer(buf, keepHistory) {
    pause(true);
    buffer = buf;
    regions = [];
    peaks = null;
    if (!keepHistory) history = [];
    drawWave();
    updateHead();
    syncButtons();
  }

  function detectSilence() {
    if (!buffer) return;
    const sr = buffer.sampleRate;
    const win = Math.max(64, Math.floor(sr * ANALYSIS_WIN));
    const db = parseFloat(byId('addonSilRange')?.value || -42);
    const thresh = Math.pow(10, db / 20);
    const minLen = 0.35;
    const pad = 0.06;
    const nCh = buffer.numberOfChannels;
    const chans = [];
    for (let c = 0; c < nCh; c++) chans.push(buffer.getChannelData(c));
    const len = buffer.length;

    const found = [];
    let start = null;
    for (let i = 0; i < len; i += win) {
      const end = Math.min(len, i + win);
      let maxRms = 0;
      for (let c = 0; c < nCh; c++) {
        const d = chans[c];
        let sum = 0;
        for (let j = i; j < end; j++) sum += d[j] * d[j];
        const rms = Math.sqrt(sum / (end - i));
        if (rms > maxRms) maxRms = rms;
      }
      const t = i / sr;
      if (maxRms < thresh) {
        if (start === null) start = t;
      } else if (start !== null) {
        found.push([start, t]);
        start = null;
      }
    }
    if (start !== null) found.push([start, len / sr]);

    regions = found
      .filter(([s, e]) => e - s >= minLen)
      .map(([s, e]) => [s + pad, e - pad])
      .filter(([s, e]) => e - s > 0.05);

    drawRegions();
    syncButtons();
    setStatus(regions.length
      ? `تم رصد ${regions.length} منطقة صمت.`
      : 'لم يتم رصد صمت. جرّب رفع عتبة الصمت.');
  }

  async function cutRegions() {
    if (!buffer || !regions.length) return;
    const c = await ensureCtx();
    if (!c) return;
    const sr = buffer.sampleRate;
    const nCh = buffer.numberOfChannels;
    const len = buffer.length;

    const sorted = regions.map(([s, e]) => [Math.max(0, Math.floor(s * sr)), Math.min(len, Math.floor(e * sr))])
      .sort((a, b) => a[0] - b[0]);
    const keep = [];
    let cursor = 0;
    for (const [s, e] of sorted) {
      if (s > cursor) keep.push([cursor, s]);
      cursor = Math.max(cursor, e);
    }
    if (cursor < len) keep.push([cursor, len]);

    const total = keep.reduce((a, [s, e]) => a + (e - s), 0);
    if (total < sr * 0.05) { setStatus('النتيجة قصيرة جداً، تم الإلغاء.'); return; }

    await pushHistory();
    const out = c.createBuffer(nCh, total, sr);
    const fadeMs = parseFloat(byId('addonFadeRange')?.value || 20);
    const fadeBase = Math.floor((fadeMs / 1000) * sr);

    for (let ch = 0; ch < nCh; ch++) {
      const src = buffer.getChannelData(ch);
      const dst = out.getChannelData(ch);
      let pos = 0;
      keep.forEach(([s, e], idx) => {
        dst.set(src.subarray(s, e), pos);
        const segLen = e - s;
        const f = Math.min(fadeBase, Math.floor(segLen / 2));
        if (idx > 0) for (let i = 0; i < f; i++) dst[pos + i] *= i / f;
        if (idx < keep.length - 1) for (let i = 0; i < f; i++) dst[pos + segLen - 1 - i] *= i / f;
        pos += segLen;
      });
    }
    setBuffer(out, true);
    setStatus(`تم حذف الصمت. المدة الجديدة ${fmt(out.duration)}.`);
  }

  async function normalize() {
    if (!buffer) return;
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i += 2) {
        const a = Math.abs(d[i]);
        if (a > peak) peak = a;
      }
    }
    if (peak < 0.0001) { setStatus('الصوت صامت تقريباً.'); return; }
    await pushHistory();
    const gain = 0.95 / peak;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] *= gain;
    }
    peaks = null;
    drawWave();
    syncButtons();
    setStatus('تمت تسوية مستوى الصوت.');
  }

  function undo() {
    if (!history.length) return;
    const prev = history.pop();
    setBuffer(prev, true);
    setStatus('تم التراجع.');
  }

  // ---------- التصدير ----------
  function exportWav() {
    if (!buffer) return;
    const nCh = buffer.numberOfChannels;
    const sr = buffer.sampleRate;
    const len = buffer.length;
    const dataSize = len * nCh * 2;
    const wav = new ArrayBuffer(44 + dataSize);
    const v = new DataView(wav);
    const wStr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };

    wStr(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true);
    wStr(8, 'WAVE'); wStr(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, nCh, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * nCh * 2, true);
    v.setUint16(32, nCh * 2, true); v.setUint16(34, 16, true);
    wStr(36, 'data'); v.setUint32(40, dataSize, true);

    const chans = [];
    for (let c = 0; c < nCh; c++) chans.push(buffer.getChannelData(c));
    let p = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < nCh; c++) {
        const s = Math.max(-1, Math.min(1, chans[c][i]));
        v.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        p += 2;
      }
    }

    if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
    lastBlobUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    byId('addonDlAudio').src = lastBlobUrl;
    byId('addonDlLink').href = lastBlobUrl;
    byId('addonDlBox').style.display = 'block';
    setStatus('تم تجهيز ملف WAV.');
  }

  // ---------- التحميل ----------
  async function loadFile(f) {
    if (!f) return;
    const c = await ensureCtx();
    if (!c) return;
    setStatus('جاري قراءة الملف...');
    try {
      const buf = await c.decodeAudioData(await f.arrayBuffer());
      setBuffer(buf, false);
      setStatus(`تم تحميل: ${f.name} (${fmt(buf.duration)})`);
    } catch (_) {
      setStatus('تعذّر قراءة الملف. تأكد أنه ملف صوتي سليم.');
    }
  }

  async function loadDemo() {
    const c = await ensureCtx();
    if (!c) return;
    const sr = 44100;
    const b = c.createBuffer(1, sr * 4, sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) {
      const t = i / sr;
      const gate = (t > 1.0 && t < 1.9) ? 0.002 : 1;
      d[i] = Math.sin(2 * Math.PI * 220 * t) * 0.25 * gate;
    }
    setBuffer(b, false);
    setStatus('تم تحميل مقطع تجريبي.');
  }

  // ---------- الأحداث ----------
  function bind() {
    byId('addonFileInput')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) loadFile(f);
      e.target.value = '';
    });
    byId('addonDemoBtn')?.addEventListener('click', loadDemo);
    byId('addonPlayBtn')?.addEventListener('click', togglePlay);
    byId('addonStopBtn')?.addEventListener('click', () => pause(true));
    byId('addonUndoBtn')?.addEventListener('click', undo);
    byId('addonAiDetectBtn')?.addEventListener('click', detectSilence);
    byId('addonApplyAiBtn')?.addEventListener('click', cutRegions);
    byId('addonNormBtn')?.addEventListener('click', normalize);
    byId('addonExportWavBtn')?.addEventListener('click', exportWav);
    byId('addonSendMainBtn')?.addEventListener('click', () => {
      if (!buffer) return;
      window.dispatchEvent(new CustomEvent('daw:mixReady', { detail: { buffer } }));
      setStatus('تم إرسال المقطع إلى الاستوديو الرئيسي.');
    });

    const drop = byId('addonDrop');
    ['dragenter', 'dragover'].forEach((ev) => drop?.addEventListener(ev, (e) => {
      e.preventDefault(); drop.classList.add('drag');
    }));
    ['dragleave', 'drop'].forEach((ev) => drop?.addEventListener(ev, (e) => {
      e.preventDefault(); drop.classList.remove('drag');
    }));
    drop?.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) loadFile(f);
    });

    const wrap = byId('addonWaveWrap');
    if (wrap) {
      const seekFromEvent = (e) => {
        if (!buffer) return;
        const r = wrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
        startOffset = ratio * buffer.duration;
        updateHead();
      };

      wrap.addEventListener('pointerdown', (e) => {
        if (!buffer) return;
        scrubbing = true;
        cancelAnimationFrame(rafId);
        try { wrap.setPointerCapture(e.pointerId); } catch (_) {}
        seekFromEvent(e);
      });

      wrap.addEventListener('pointermove', (e) => {
        if (!scrubbing || !buffer) return;
        seekFromEvent(e);
      });

      const finishScrub = (e) => {
        if (!scrubbing) return;
        scrubbing = false;
        try { wrap.releasePointerCapture(e.pointerId); } catch (_) {}
        if (playing) play(startOffset);
      };
      wrap.addEventListener('pointerup', finishScrub);
      wrap.addEventListener('pointercancel', finishScrub);
    }

    byId('addonFadeRange')?.addEventListener('input', (e) => {
      byId('addonFadeVal').textContent = `${e.target.value} ms`;
    });
    byId('addonSilRange')?.addEventListener('input', (e) => {
      byId('addonSilVal').textContent = `${e.target.value} dB`;
    });
    byId('addonPitchRange')?.addEventListener('input', (e) => {
      const n = parseFloat(e.target.value || 0);
      byId('addonPitchVal').textContent = `${n.toFixed(1)} st`;
      if (playing && source && ctx) {
        startOffset = currentPos();
        startCtxTime = ctx.currentTime;
        source.playbackRate.value = Math.pow(2, n / 12);
      }
    });
    byId('addonScrubRange')?.addEventListener('input', (e) => {
      byId('addonScrubVal').textContent = `${e.target.value}%`;
      applyScrubGains();
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (history.length) {
          e.preventDefault();
          undo();
        }
        return;
      }

      if (!buffer) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      }
    });

    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        peaks = null;
        drawWave();
        updateHead();
      }, 120);
    });

    window.addEventListener('pagehide', () => {
      clearTimeout(resizeTimer);
      pause(false);
    });
  }

  function init() {
    mount();
    bind();
    syncButtons();
    updateHead();
    window.__dawAddon = {
      redraw: () => { peaks = null; drawWave(); updateHead(); },
      getBuffer: () => buffer,
      setBuffer: (buf) => setBuffer(buf, false)
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
