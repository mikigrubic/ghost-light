/**
 * Ghost Light app: UI, storage, speech output, speech recognition and the run engine.
 * Depends on the pure helpers in core.js.
 */
(function () {
  const $ = (s) => document.querySelector(s);
  const KEY = 'ghostlight.web.v1';
  const SAMPLE = `THE LAST TRAIN

A train platform near midnight. One bench. A station clock that runs four minutes fast.

NORA sits with a suitcase. ELI runs on, out of breath.

ELI: You weren't going to say goodbye.
NORA: I left a note on the fridge. Under the magnet shaped like Ohio.
ELI: Nobody reads the fridge, Nora.
NORA: (beat) You did.
ELI: I read it twice. The second time I was already running.
NORA: The train's in six minutes. Two, if you trust that clock.
ELI: I don't trust that clock. I don't trust anything on this platform.
NORA: Then why did you come?
ELI: Because you spelled my name wrong in the note, and I thought you should hear it said right one more time.
NORA: Three letters. I had one job.

(A distant whistle.)

ELI: Stay until the next one. Just one more train.
NORA: There isn't a next one. That's the whole point of the last train.`;

  function defaults() {
    return {
      mode: 'listen',
      cueWords: 1,
      display: 'full',
      hearMine: false,
      readDirs: false,
      rate: 1,
      voices: {},
      scene: 'all',
    };
  }
  function uid() {
    return Math.random().toString(36).slice(2, 10);
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.scripts)) return s;
    } catch (e) {}
    return { scripts: [], currentId: null };
  }
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(store));
    } catch (e) {}
  }
  const store = load();
  if (!store.scripts.length) {
    store.scripts.push({
      id: uid(),
      title: 'The Last Train (sample)',
      raw: SAMPLE,
      roles: ['NORA'],
      settings: defaults(),
      lastRun: null,
    });
    store.currentId = store.scripts[0].id;
    save();
  }
  const cur = () => store.scripts.find((s) => s.id === store.currentId) || null;
  const S = () => {
    const c = cur();
    if (!c.settings) c.settings = defaults();
    return c.settings;
  };

  let parsed = null;
  let editingId = null;
  const esc = (s) =>
    String(s).replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
    );
  function fmtLine(t) {
    return esc(t).replace(/([\(\[][^\)\]]*[\)\]])/g, '<span class="paren">$1</span>');
  }
  const isMine = (it) =>
    it && it.type === 'line' && it.char.split(/\s*&\s*/).some((c) => cur().roles.includes(c));

  function toast(msg, ms = 3200) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('on'), ms);
  }

  /* ---------- speech out (device voices) ----------
   * The reader uses the browser's SpeechSynthesis. Long lines are spoken in
   * sentence-sized chunks because some engines cut off long utterances, and each
   * chunk has a timeout guard because `onend` doesn't always fire on mobile.
   */
  const NOVELTY =
    /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Pipe Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Deranged|Hysterical|Junior|Ralph|Fred|Kathy|Princess)\b/i;
  let devVoices = [];
  function loadVoices() {
    try {
      const all = speechSynthesis.getVoices();
      const pref = (navigator.language || 'en-US').toLowerCase();
      let en = all.filter((v) => /^en([-_]|$)/i.test(v.lang) && !NOVELTY.test(v.name));
      if (!en.length) en = all;
      const seen = new Set();
      devVoices = en
        .filter((v) => {
          if (seen.has(v.name)) return false;
          seen.add(v.name);
          return true;
        })
        .sort((a, b) => {
          const sa =
            (a.lang.toLowerCase().replace('_', '-') === pref ? 4 : 0) +
            (/enhanced|premium|neural|natural/i.test(a.name) ? 2 : 0) +
            (a.localService ? 1 : 0);
          const sb =
            (b.lang.toLowerCase().replace('_', '-') === pref ? 4 : 0) +
            (/enhanced|premium|neural|natural/i.test(b.name) ? 2 : 0) +
            (b.localService ? 1 : 0);
          return sb - sa;
        });
    } catch (e) {
      devVoices = [];
    }
    if (parsed) renderSettings();
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    try {
      speechSynthesis.addEventListener('voiceschanged', loadVoices);
    } catch (e) {}
  }
  function voiceFor(ch) {
    if (!devVoices.length) return null;
    const name = ch && S().voices[ch];
    let v = name && devVoices.find((x) => x.name === name);
    if (!v) {
      const first = String(ch || '').split(/\s*&\s*/)[0];
      const nm = first && S().voices[first];
      v = nm && devVoices.find((x) => x.name === nm);
    }
    if (!v) {
      const others = Object.keys(parsed.chars).filter((n) => !cur().roles.includes(n));
      const k = Math.max(0, others.indexOf(ch));
      v = devVoices[k % devVoices.length];
    }
    return v;
  }
  let speakCancel = null;
  function cancelSpeech() {
    if (speakCancel) {
      const f = speakCancel;
      speakCancel = null;
      f();
    }
    try {
      speechSynthesis && speechSynthesis.cancel();
    } catch (e) {}
  }
  function waitRead(text) {
    return new Promise((res) => {
      const ms = Math.max(900, (words(text).length * 380) / S().rate);
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        speakCancel = null;
        res();
      }
      speakCancel = done;
    });
  }
  function speak(text, ch) {
    text = spokenText(text);
    if (!text) return Promise.resolve();
    if (!('speechSynthesis' in window)) return waitRead(text);
    const voice = voiceFor(ch);
    const parts = [];
    (text.match(/[^.!?…]+[.!?…]*["”’)]*\s*|.+$/g) || [text]).forEach((p) => {
      p = p.trim();
      if (!p) return;
      if (parts.length && parts[parts.length - 1].length + p.length < 160)
        parts[parts.length - 1] += ' ' + p;
      else parts.push(p);
    });
    return new Promise((res) => {
      let stopped = false,
        i = 0,
        guard = null;
      const finish = () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(guard);
        speakCancel = null;
        res();
      };
      speakCancel = finish;
      const next = () => {
        if (stopped) return;
        if (i >= parts.length) return finish();
        const u = new SpeechSynthesisUtterance(parts[i++]);
        if (voice) {
          u.voice = voice;
          u.lang = voice.lang;
        } else u.lang = 'en-US';
        u.rate = S().rate;
        let moved = false;
        const go = () => {
          if (moved) return;
          moved = true;
          clearTimeout(guard);
          next();
        };
        u.onend = go;
        u.onerror = go;
        guard = setTimeout(go, (words(u.text).length * 650) / S().rate + 4000);
        try {
          speechSynthesis.speak(u);
        } catch (e) {
          go();
        }
      };
      next();
    });
  }
  function unlockAudio() {
    try {
      if ('speechSynthesis' in window) {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        speechSynthesis.speak(u);
      }
    } catch (e) {}
  }

  /* ---------- listening ----------
   * Half-duplex: a fresh SpeechRecognition session starts at each of the actor's
   * lines and is aborted as soon as the line is done. This keeps the mic from
   * transcribing the reader's voice, and on iOS it avoids the microphone and the
   * speaker fighting over the audio session.
   *
   * iOS sometimes refuses to start recognition outside a tap. The first start
   * happens inside the Start click (primeMic) to get permission. If a later
   * automatic start is refused, the line falls back to a "Tap to listen" button
   * instead of failing.
   */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const L = { unavailable: false, primed: false, primeP: null, fails: [] };
  const isStandalone = () =>
    navigator.standalone === true ||
    (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const recLang = () => (/^en/i.test(navigator.language || '') ? navigator.language : 'en-US');
  function listenPossible() {
    return !!SR && !L.unavailable;
  }
  function effMode() {
    const m = S().mode;
    if (m === 'listen' && !listenPossible()) return 'tap';
    return m;
  }
  function blockedMsg() {
    return isStandalone()
      ? "This phone won't let the home-screen icon use the mic. Open the page in Safari instead. For now, tap Done after each line."
      : 'Microphone access is blocked. Allow it for this site in your browser settings, then reload. For now, tap Done after each line.';
  }
  function micUnavailable(msg) {
    if (L.unavailable) return;
    L.unavailable = true;
    toast(msg, 6000);
    const p = run.pending;
    if (p && p.mode === 'listen') {
      stopRec(p);
      p.mode = 'tap';
      p.needTap = false;
    }
    renderSettings();
    renderStatus();
  }
  function primeMic() {
    // runs inside the Start click so the permission prompt is allowed
    if (L.primed || !SR || L.unavailable || L.primeP) return;
    L.primeP = new Promise((res) => {
      let r,
        done = false;
      const fin = () => {
        if (done) return;
        done = true;
        L.primeP = null;
        res();
      };
      try {
        r = new SR();
      } catch (e) {
        L.unavailable = true;
        return fin();
      }
      r.lang = recLang();
      r.onstart = () => {
        L.primed = true;
        setTimeout(() => {
          try {
            r.abort();
          } catch (e) {
            fin();
          }
        }, 150);
      };
      r.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed')
          micUnavailable(blockedMsg());
        else if (e.error === 'audio-capture')
          micUnavailable('No microphone found. Tap Done after each line.');
        fin();
      };
      r.onend = fin;
      try {
        r.start();
      } catch (e) {
        fin();
      }
      setTimeout(fin, 20000);
    });
  }
  function recStart(p) {
    if (run.pending !== p || p.mode !== 'listen' || L.unavailable) return;
    let r;
    try {
      r = new SR();
    } catch (e) {
      micUnavailable("This browser can't do speech recognition. Tap Done after each line.");
      return;
    }
    r.continuous = true;
    r.interimResults = true;
    r.lang = recLang();
    r.maxAlternatives = 1;
    p.rec = r;
    p.session = '';
    const started = Date.now();
    r.onstart = () => {
      if (p.rec !== r) return;
      p.open = true;
      p.needTap = false;
      renderStatus();
    };
    r.onresult = (e) => {
      if (p.rec !== r || !p.open) return;
      let t = '';
      for (let i = 0; i < e.results.length; i++) t += ' ' + e.results[i][0].transcript;
      p.session = t;
      evaluate(p);
    };
    r.onerror = (e) => {
      if (p.rec !== r) return;
      const c = e.error;
      if (c === 'not-allowed' || c === 'service-not-allowed') {
        r._blocked = true;
        if (p.fromTap) micUnavailable(blockedMsg());
        else {
          p.needTap = true;
          p.open = false;
          renderStatus();
        }
      } else if (c === 'audio-capture') {
        r._blocked = true;
        micUnavailable('No microphone found. Tap Done after each line.');
      } else if (c === 'network') toast('Speech recognition needs an internet connection.');
    };
    r.onend = () => {
      if (p.rec !== r) return;
      p.buf += ' ' + p.session;
      p.session = '';
      p.open = false;
      if (run.pending !== p || p.mode !== 'listen' || r._blocked) {
        renderStatus();
        return;
      }
      const now = Date.now();
      L.fails = L.fails.filter((t) => now - t < 8000);
      if (now - started < 1500) L.fails.push(now);
      if (L.fails.length >= 4) {
        p.needTap = true;
        renderStatus();
        return;
      }
      setTimeout(() => {
        if (run.pending === p && p.rec === r) {
          p.rec = null;
          recStart(p);
        }
      }, 150);
    };
    try {
      r.start();
    } catch (e) {
      p.needTap = true;
      renderStatus();
    }
  }
  function stopRec(p) {
    if (!p || !p.rec) return;
    const r = p.rec;
    p.rec = null;
    p.open = false;
    try {
      r.abort();
    } catch (e) {}
  }
  function tapToListen() {
    const p = run.pending;
    if (!p) return;
    p.fromTap = true;
    L.fails = [];
    stopRec(p);
    recStart(p);
    renderStatus();
  }

  /* ---------- run engine ----------
   * step() walks the script items in order: it speaks other characters' lines,
   * and at the actor's lines it waits on a "pending" promise that resolves by
   * cue match, by a tap or by a timer. Every async continuation checks
   * run.token, so Pause, Back, Next or jumping to a line cancels in-flight work
   * by bumping the token instead of tracking each timer and promise.
   */
  const run = {
    active: false,
    idx: null,
    startIdx: null,
    token: 0,
    pending: null,
    stats: null,
    results: {},
  };
  let wake = null;
  function range() {
    const sc = S().scene;
    const n = parsed.items.length;
    if (sc === 'all') return [0, n];
    const a = +sc;
    const next = parsed.scenes.find((s) => s.i > a);
    return [a, next ? next.i : n];
  }
  function prevLine(i) {
    const [a] = range();
    for (let k = i - 1; k >= a; k--) if (parsed.items[k].type === 'line') return k;
    return a;
  }

  function onPlay() {
    if (run.active && run.pending && run.pending.needTap) {
      tapToListen();
      return;
    }
    if (run.active) {
      pauseRun();
      return;
    }
    if (!cur().roles.length) {
      toast('Pick your part first.');
      return;
    }
    unlockAudio();
    if (effMode() === 'listen') primeMic();
    try {
      navigator.wakeLock &&
        navigator.wakeLock
          .request('screen')
          .then((l) => (wake = l))
          .catch(() => {});
    } catch (e) {}
    const [a, b] = range();
    if (run.idx == null || run.idx < a || run.idx >= b) {
      run.idx = run.startIdx != null && run.startIdx >= a && run.startIdx < b ? run.startIdx : a;
      run.stats = { t0: Date.now(), calls: 0 };
      run.results = {};
      renderScript();
    }
    run.active = true;
    run.token++;
    renderStatus();
    step();
  }
  function pauseRun(msg) {
    run.active = false;
    run.token++;
    cancelSpeech();
    closePending();
    try {
      wake && wake.release();
    } catch (e) {}
    wake = null;
    if (msg) toast(msg);
    renderStatus();
  }
  function resetRun() {
    pauseRun();
    run.idx = null;
    run.results = {};
    renderScript();
    renderStatus();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && run.active) pauseRun('Paused while the app was in the background.');
  });

  async function step() {
    const tok = run.token;
    const [, b] = range();
    if (L.primeP) {
      renderStatus('Starting the microphone…', 'Allow microphone access if your phone asks.');
      await L.primeP;
      if (tok !== run.token) return;
    }
    while (run.active && tok === run.token && run.idx < b) {
      const i = run.idx,
        it = parsed.items[i];
      markNow(i);
      if (it.type === 'scene') {
        run.idx++;
        continue;
      }
      if (it.type === 'dir') {
        if (S().readDirs) {
          renderStatus('Stage direction', it.text);
          await speak(it.text, null);
          if (tok !== run.token) return;
        }
        run.idx++;
        continue;
      }
      if (!isMine(it)) {
        renderStatus(it.char, spokenText(it.text));
        await speak(it.text, it.char);
        if (tok !== run.token) return;
        run.idx++;
        continue;
      }
      if (!spokenText(it.text)) {
        run.idx++;
        continue;
      }
      const res = await myLine(i, tok);
      if (tok !== run.token) return;
      run.results[i] = res;
      refreshLine(i);
      run.idx++;
    }
    if (run.active && tok === run.token && run.idx >= b) finishRun();
  }
  function myLine(i, tok) {
    const it = parsed.items[i];
    return new Promise(async (resolve) => {
      if (S().hearMine) {
        renderStatus('Your line', 'Listen, then say it back');
        await speak(it.text, it.char);
        if (tok !== run.token) return resolve(null);
      }
      const exp = words(spokenText(it.text));
      const p = {
        i,
        it,
        exp,
        cue: exp.slice(-S().cueWords),
        calls: 0,
        buf: '',
        session: '',
        open: false,
        resolve,
        timer: null,
        silence: null,
        mode: effMode(),
        rec: null,
        needTap: false,
        fromTap: false,
      };
      run.pending = p;
      if (p.mode === 'timed') {
        const ms = Math.max(1500, exp.length * 420 + 1200);
        startBar(ms);
        p.timer = setTimeout(() => completePending('timed'), ms);
      } else if (p.mode === 'listen') {
        recStart(p);
      }
      renderStatus();
      refreshLine(i);
    });
  }
  /**
   * Called on every recognition result during the actor's line. It checks for
   * a "line" call, then for the cue at the end of what was heard (with enough of
   * the line covered). As a backstop, it finishes after 1.6 s of silence once 85%
   * of the line has been heard, in case the recognizer garbles the cue word.
   */
  function evaluate(p) {
    const heard = words(p.buf + ' ' + p.session);
    refreshHeard(p);
    if (!heard.length) return;
    const last = heard[heard.length - 1],
      tail = heard.slice(-2).join(' ');
    if (
      (last === 'line' || tail === 'line please') &&
      (!p.exp.includes('line') || heard.length <= 2) &&
      !cueMatched(heard, p.cue)
    ) {
      callLine(p);
      return;
    }
    const cov = p.exp.length ? lcsMatch(p.exp, heard).count / p.exp.length : 1;
    if (cueMatched(heard, p.cue) && cov >= minCoverage(p.exp.length)) {
      completePending('cue');
      return;
    }
    clearTimeout(p.silence);
    if (cov >= 0.85)
      p.silence = setTimeout(() => {
        if (run.pending === p) completePending('cue');
      }, 1600);
  }
  async function callLine(p) {
    stopRec(p);
    p.calls++;
    run.stats.calls++;
    clearTimeout(p.silence);
    p.buf = '';
    p.session = '';
    const tok = run.token;
    const el = lineEl(p.i);
    if (el) el.dataset.reveal = '1';
    refreshLine(p.i);
    renderStatus('Line!', spokenText(p.it.text));
    await speak(p.it.text, p.it.char);
    if (tok !== run.token || run.pending !== p) return;
    if (el) delete el.dataset.reveal;
    refreshLine(p.i);
    recStart(p);
    renderStatus();
  }
  function completePending(how) {
    const p = run.pending;
    if (!p) return;
    const heard = (p.buf + ' ' + p.session).trim();
    stopRec(p);
    clearTimeout(p.timer);
    clearTimeout(p.silence);
    stopBar();
    run.pending = null;
    let score = null;
    if (p.mode === 'listen' && heard) {
      score = lineScore(p.it.text, heard);
    }
    p.resolve({
      acc: score ? score.acc : null,
      hit: score ? score.hit : null,
      calls: p.calls,
      heard,
      how,
    });
  }
  function closePending() {
    const p = run.pending;
    if (!p) return;
    stopRec(p);
    clearTimeout(p.timer);
    clearTimeout(p.silence);
    stopBar();
    run.pending = null;
  }
  function finishRun() {
    run.active = false;
    closePending();
    try {
      wake && wake.release();
    } catch (e) {}
    const res = Object.entries(run.results).filter(([, r]) => r);
    const scored = res.filter(([, r]) => r.acc != null);
    const avg = scored.length ? scored.reduce((a, [, r]) => a + r.acc, 0) / scored.length : null;
    const secs = Math.round((Date.now() - run.stats.t0) / 1000);
    cur().lastRun = { at: Date.now(), lines: res.length, acc: avg, calls: run.stats.calls, secs };
    save();
    $('#sumStats').innerHTML = [
      [res.length, 'Your lines run'],
      [avg == null ? '—' : Math.round(avg * 100) + '%', 'Word accuracy'],
      [run.stats.calls, 'Line calls'],
      [Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0'), 'Run time'],
    ]
      .map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`)
      .join('');
    const weak = res
      .filter(([, r]) => (r.acc != null && r.acc < 0.9) || r.calls > 0)
      .sort((a, b) => (a[1].acc ?? 1) - (b[1].acc ?? 1))
      .slice(0, 6);
    $('#sumWork').innerHTML = weak.length
      ? `<h3>Work on these</h3><ul class="work">${weak.map(([i, r]) => `<li>${esc(spokenText(parsed.items[i].text).slice(0, 90))}${spokenText(parsed.items[i].text).length > 90 ? '…' : ''} <span class="muted small">(${r.acc != null ? Math.round(r.acc * 100) + '%' : ''}${r.calls ? (r.acc != null ? ', ' : '') + r.calls + ' call' + (r.calls > 1 ? 's' : '') : ''})</span></li>`).join('')}</ul>`
      : scored.length
        ? '<p class="muted">Clean run. Every line was at 90% or better.</p>'
        : '<p class="muted">Use "Listen for cue" to get word accuracy on each line.</p>';
    $('#modal').classList.add('on');
    run.idx = null;
    renderStatus();
    renderLib();
  }

  /* ---------- rendering ---------- */
  function lineEl(i) {
    return document.querySelector(`.it[data-i="${i}"]`);
  }
  function markNow(i) {
    document.querySelectorAll('.it.now').forEach((e) => e.classList.remove('now'));
    const el = lineEl(i);
    if (!el) return;
    el.classList.add('now');
    const r = el.getBoundingClientRect();
    const top = 110,
      bot = window.innerHeight - 200;
    if (r.top < top || r.bottom > bot) {
      window.scrollTo({
        top: window.scrollY + r.top - window.innerHeight * 0.3,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }
  }
  function renderScript() {
    const box = $('#script');
    const [a, b] = range();
    if (!parsed.items.length) {
      box.innerHTML = '<div class="empty">No lines found. Edit the script from Scripts.</div>';
      return;
    }
    box.innerHTML = parsed.items
      .map((it, i) => {
        if (i < a || i >= b) return '';
        if (it.type === 'scene') return `<div class="it scene" data-i="${i}">${esc(it.text)}</div>`;
        if (it.type === 'dir') return `<div class="it dir" data-i="${i}">${esc(it.text)}</div>`;
        return `<div class="it line${isMine(it) ? ' mine' : ''}" data-i="${i}"><div class="who"></div><div class="txt"></div><div class="heard" hidden></div></div>`;
      })
      .join('');
    for (let i = a; i < b; i++) if (parsed.items[i].type === 'line') refreshLine(i);
    if (run.startIdx != null) {
      const el = lineEl(run.startIdx);
      if (el) el.classList.add('start-here');
    }
  }
  function refreshLine(i) {
    const el = lineEl(i);
    if (!el) return;
    const it = parsed.items[i];
    const mine = isMine(it);
    el.classList.toggle('mine', mine);
    const r = run.results[i];
    const badge =
      r && r.acc != null
        ? `<span class="acc ${r.acc >= 0.9 ? 'g' : r.acc >= 0.7 ? 'w' : 'b'}">${Math.round(r.acc * 100)}%</span>`
        : r && r.calls
          ? `<span class="acc w">${r.calls} call${r.calls > 1 ? 's' : ''}</span>`
          : '';
    el.querySelector('.who').innerHTML = esc(it.char) + badge;
    const t = el.querySelector('.txt');
    const d = S().display;
    const show = !mine || d === 'full' || el.dataset.reveal === '1' || r;
    if (r && r.hit) {
      let k = -1;
      t.innerHTML = it.text
        .split(/(\s+)/)
        .map((tok) => {
          if (/^\s+$/.test(tok)) return tok;
          if (/^[\(\[]|[\)\]]$/.test(tok)) return `<span class="paren">${esc(tok)}</span>`;
          const ws = words(tok);
          if (!ws.length) return esc(tok);
          let miss = false;
          ws.forEach(() => {
            k++;
            if (!r.hit.has(k)) miss = true;
          });
          return miss ? `<span class="miss">${esc(tok)}</span>` : esc(tok);
        })
        .join('');
    } else if (show) t.innerHTML = fmtLine(it.text);
    else if (d === 'letters') t.innerHTML = fmtLine(letters(it.text));
    else
      t.innerHTML = `<span class="hidden-bar">Your line · ${words(spokenText(it.text)).length} words · tap to peek</span>`;
    const h = el.querySelector('.heard');
    if (h && !(run.pending && run.pending.i === i)) h.hidden = true;
  }
  function refreshHeard(p) {
    const el = lineEl(p.i);
    if (!el) return;
    const h = el.querySelector('.heard');
    const txt = (p.buf + ' ' + p.session).trim();
    h.hidden = !txt;
    h.innerHTML = 'Heard: <i>' + esc(txt.slice(-160)) + '</i>';
  }
  function renderStatus(main, sub) {
    const tr = $('#transport');
    const play = $('#bPlay');
    const p = run.pending;
    play.textContent =
      run.active && p && p.needTap
        ? 'Tap to listen'
        : run.active
          ? 'Pause'
          : run.idx != null
            ? 'Resume'
            : 'Start run';
    $('#bNext').textContent = p ? 'Done' : 'Next';
    if (main !== undefined) {
      $('#stMain').innerHTML = esc(main);
      $('#stSub').textContent = sub || '';
      return;
    }
    if (!run.active) {
      const lr = cur() && cur().lastRun;
      $('#stMain').textContent =
        run.idx != null
          ? 'Paused'
          : cur() && cur().roles.length
            ? 'Ready'
            : 'Pick your part to start';
      $('#stSub').textContent =
        run.idx != null
          ? 'Press Resume to pick up at this line.'
          : lr
            ? `Last run: ${lr.lines} lines${lr.acc != null ? ', ' + Math.round(lr.acc * 100) + '% accuracy' : ''}${lr.calls ? ', ' + lr.calls + ' line call' + (lr.calls > 1 ? 's' : '') : ''}`
            : 'Tap any line to start from there.';
      return;
    }
    if (p) {
      if (p.mode === 'listen' && p.open) {
        const cue = spokenText(p.it.text)
          .split(/\s+/)
          .slice(-S().cueWords)
          .join(' ')
          .replace(/[^\w'’ ]+$/, '');
        $('#stMain').innerHTML = `<span class="dot live"></span>Your line`;
        $('#stSub').textContent = `Listening for “${cue}” · say “line” for a prompt`;
      } else if (p.mode === 'listen' && p.needTap) {
        $('#stMain').textContent = 'Your line';
        $('#stSub').textContent = 'Tap “Tap to listen”, then say your line.';
      } else if (p.mode === 'listen') {
        $('#stMain').textContent = 'Your line';
        $('#stSub').textContent = 'Starting the microphone…';
      } else if (p.mode === 'timed') {
        $('#stMain').textContent = 'Your line';
        $('#stSub').textContent = 'Say it now. The reader comes back on its own.';
      } else {
        $('#stMain').textContent = 'Your line';
        $('#stSub').textContent = 'Say it, then tap Done (or press Space).';
      }
    }
  }
  function startBar(ms) {
    const b = $('#bar'),
      f = $('#barFill');
    b.classList.add('on');
    f.style.transition = 'none';
    f.style.width = '0';
    void f.offsetWidth;
    f.style.transition = `width ${ms}ms linear`;
    f.style.width = '100%';
  }
  function stopBar() {
    const b = $('#bar'),
      f = $('#barFill');
    b.classList.remove('on');
    f.style.transition = 'none';
    f.style.width = '0';
  }

  function renderRoles() {
    const c = cur();
    const box = $('#roleChips');
    const names = Object.keys(parsed.chars);
    if (!names.length) {
      box.innerHTML = '<span class="muted">No characters found.</span>';
      return;
    }
    box.innerHTML = names
      .map(
        (n) =>
          `<button type="button" class="chip" aria-pressed="${c.roles.includes(n)}" data-role="${esc(n)}">${esc(n)} <span class="n">${parsed.chars[n]}</span></button>`,
      )
      .join('');
  }
  function renderScenes() {
    const sel = $('#sceneSel');
    const s = S();
    sel.innerHTML =
      `<option value="all">Whole script</option>` +
      parsed.scenes.map((x) => `<option value="${x.i}">${esc(x.text)}</option>`).join('');
    if (s.scene !== 'all' && !parsed.scenes.some((x) => String(x.i) === String(s.scene)))
      s.scene = 'all';
    sel.value = String(s.scene);
    sel.parentElement.parentElement.hidden = !parsed.scenes.length;
  }
  function renderSettings() {
    if (!cur() || !parsed) return;
    const s = S();
    document.querySelectorAll('.seg').forEach((seg) => {
      const k = seg.dataset.set;
      seg
        .querySelectorAll('button')
        .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.val) === String(s[k])));
    });
    $('#tHear').checked = s.hearMine;
    $('#tDirs').checked = s.readDirs;
    $('#rate').value = s.rate;
    $('#rateVal').textContent = Number(s.rate).toFixed(2) + '×';
    $('#cueRow').hidden = s.mode !== 'listen';
    let note = '';
    if (s.mode === 'listen') {
      if (SR && !L.unavailable)
        note =
          "Uses your microphone. It turns on only during your lines, so it doesn't hear the reader. Your phone asks for permission the first time.";
      else if (SR) note = blockedMsg();
      else
        note =
          "This browser can't do speech recognition. Use Safari on iPhone or Chrome on a computer. Until then this runs like Tap Next.";
    } else if (s.mode === 'tap') note = 'The reader waits until you tap Done or press Space.';
    else note = 'The reader waits about as long as your line takes to say, then moves on.';
    $('#modeNote').textContent = note;
    const others = Object.keys(parsed.chars).filter((n) => !cur().roles.includes(n));
    const cur0 = (v) => {
      const x = voiceFor(v);
      return x ? x.name : '';
    };
    $('#voiceRows').innerHTML = !others.length
      ? '<span class="muted small">Every character is yours.</span>'
      : devVoices.length
        ? others
            .map(
              (n) =>
                `<div class="voice-row"><span class="who">${esc(n)}</span><select data-voice="${esc(n)}" aria-label="Voice for ${esc(n)}">${devVoices.map((v) => `<option value="${esc(v.name)}"${cur0(n) === v.name ? ' selected' : ''}>${esc(v.name.replace(/\s*\(.*\)$/, ''))} · ${esc(v.lang)}</option>`).join('')}</select></div>`,
            )
            .join('')
        : '<span class="muted small">Voices appear after the page finishes loading.</span>';
    $('#voiceNote').textContent =
      'These are the voices on your device. On iPhone you can download nicer ones in Settings → Accessibility → Spoken Content → Voices.';
  }
  function renderRun() {
    const c = cur();
    if (!c) {
      show('lib');
      return;
    }
    parsed = parseScript(c.raw);
    c.roles = c.roles.filter((r) => parsed.chars[r]);
    $('#topTitle').textContent = c.title;
    renderRoles();
    renderScenes();
    renderSettings();
    renderScript();
    renderStatus();
  }
  function renderLib() {
    const list = $('#libList');
    list.innerHTML =
      store.scripts
        .map((s) => {
          const p = parseScript(s.raw);
          const nc = Object.keys(p.chars).length;
          const nl = Object.values(p.chars).reduce((a, b) => a + b, 0);
          const lr = s.lastRun;
          return `<div class="card lib-item"><div class="info"><div class="name">${esc(s.title)}</div><div class="muted small">${nc} characters · ${nl} lines${s.roles.length ? ' · you play ' + esc(s.roles.join(', ')) : ''}${lr ? ` · last run ${lr.acc != null ? Math.round(lr.acc * 100) + '%' : lr.lines + ' lines'}` : ''}</div></div>
    <div class="row"><button class="btn primary" type="button" data-open="${s.id}">Rehearse</button><button class="btn" type="button" data-edit="${s.id}">Edit</button><button class="btn danger" type="button" data-del="${s.id}">Delete</button></div></div>`;
        })
        .join('') || '<div class="empty">No scripts yet. Add one below.</div>';
  }
  function show(v) {
    $('#viewLib').classList.toggle('on', v === 'lib');
    $('#viewRun').classList.toggle('on', v === 'run');
    $('#transport').hidden = v !== 'run';
    $('#navBtn').textContent = v === 'run' ? 'Scripts' : 'Rehearse';
    $('#navBtn').hidden = v === 'lib' && !cur();
    if (v === 'lib') {
      $('#topTitle').textContent = '';
      renderLib();
    } else renderRun();
    window.scrollTo(0, 0);
  }

  /* ---------- editor ---------- */
  function updateFound() {
    const p = parseScript($('#edText').value);
    const names = Object.entries(p.chars);
    $('#edFound').innerHTML = names.length
      ? `Found ${names.length} characters: ` +
        names.map(([n, c]) => `<b>${esc(n)}</b> (${c})`).join(', ') +
        (p.scenes.length ? ` · ${p.scenes.length} scene breaks` : '')
      : 'No character lines found yet.';
  }
  function openEditor(id) {
    editingId = id || null;
    const s = id && store.scripts.find((x) => x.id === id);
    $('#edHead').textContent = s ? 'Edit script' : 'Add a script';
    $('#edTitle').value = s ? s.title : '';
    $('#edText').value = s ? s.raw : '';
    $('#edFile').value = '';
    $('#edCancel').hidden = !s;
    updateFound();
    if (s) $('#editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  let pdfReady = null;
  function loadScriptTag(src) {
    return new Promise((res, rej) => {
      const t = document.createElement('script');
      t.src = src;
      t.onload = res;
      t.onerror = rej;
      document.head.appendChild(t);
    });
  }
  async function pdfText(file) {
    const base = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    if (!pdfReady)
      pdfReady = loadScriptTag(base + 'pdf.min.js')
        .then(() => loadScriptTag(base + 'pdf.worker.min.js'))
        .then(() => {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
        });
    await pdfReady;
    const doc = await window.pdfjsLib.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
    }).promise;
    const out = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const rows = [];
      tc.items.forEach((it) => {
        if (!it.str || !it.str.trim()) return;
        const y = it.transform[5],
          x = it.transform[4],
          h = Math.abs(it.transform[3]) || 10;
        let r = rows.find((r) => Math.abs(r.y - y) < h * 0.5);
        if (!r) {
          r = { y, h, items: [] };
          rows.push(r);
        }
        r.items.push({ x, s: it.str });
      });
      rows.sort((a, b) => b.y - a.y);
      let prev = null;
      rows.forEach((r) => {
        const text = r.items
          .sort((a, b) => a.x - b.x)
          .map((i) => i.s)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (prev && prev.y - r.y > r.h * 1.9) out.push('');
        out.push(text);
        prev = r;
      });
      out.push('');
    }
    return out.join('\n');
  }

  /* ---------- events ---------- */
  $('#navBtn').onclick = () => {
    if ($('#viewRun').classList.contains('on')) {
      pauseRun();
      run.idx = null;
      show('lib');
    } else show('run');
  };
  $('#edText').addEventListener('input', () => {
    clearTimeout(updateFound._t);
    updateFound._t = setTimeout(updateFound, 250);
  });
  $('#edFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (!$('#edTitle').value) $('#edTitle').value = f.name.replace(/\.[^.]+$/, '');
    try {
      if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
        $('#edFound').textContent = 'Reading PDF…';
        $('#edText').value = await pdfText(f);
      } else $('#edText').value = await f.text();
      updateFound();
      toast('Check the text below. PDFs sometimes need a little cleanup.');
    } catch (err) {
      $('#edFound').textContent =
        "Couldn't read that file. Copy the text from it and paste it in instead.";
    }
  });
  $('#edSave').onclick = () => {
    const raw = $('#edText').value.trim();
    if (!raw) {
      toast('Paste or upload a script first.');
      return;
    }
    const title = $('#edTitle').value.trim() || 'Untitled script';
    let s = editingId && store.scripts.find((x) => x.id === editingId);
    if (s) {
      s.title = title;
      s.raw = raw;
    } else {
      s = { id: uid(), title, raw, roles: [], settings: defaults(), lastRun: null };
      store.scripts.unshift(s);
    }
    store.currentId = s.id;
    save();
    openEditor(null);
    run.idx = null;
    run.startIdx = null;
    show('run');
    if (!s.roles.length) toast('Now tap the character you play.');
  };
  $('#edCancel').onclick = () => openEditor(null);
  $('#libList').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) {
      store.currentId = b.dataset.open;
      save();
      run.idx = null;
      run.startIdx = null;
      run.results = {};
      show('run');
    } else if (b.dataset.edit) openEditor(b.dataset.edit);
    else if (b.dataset.del) {
      if (b.dataset.armed !== '1') {
        b.dataset.armed = '1';
        b.textContent = 'Tap again to delete';
        setTimeout(() => {
          if (b.isConnected) {
            b.dataset.armed = '';
            b.textContent = 'Delete';
          }
        }, 3000);
        return;
      }
      store.scripts = store.scripts.filter((x) => x.id !== b.dataset.del);
      if (store.currentId === b.dataset.del) store.currentId = store.scripts[0]?.id || null;
      save();
      renderLib();
      $('#navBtn').hidden = !cur();
    }
  });
  $('#roleChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-role]');
    if (!b) return;
    const c = cur();
    const n = b.dataset.role;
    c.roles = c.roles.includes(n) ? c.roles.filter((x) => x !== n) : [...c.roles, n];
    save();
    renderRoles();
    renderSettings();
    renderScript();
    renderStatus();
  });
  $('#sceneSel').onchange = (e) => {
    resetRun();
    S().scene = e.target.value;
    run.startIdx = null;
    save();
    renderScript();
    renderStatus();
  };
  document.querySelectorAll('.seg').forEach((seg) =>
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const k = seg.dataset.set;
      let v = b.dataset.val;
      if (k === 'cueWords') v = +v;
      S()[k] = v;
      save();
      renderSettings();
      if (k === 'display') renderScript();
      if (k === 'mode' && run.active) toast('New mode starts after this line.');
    }),
  );
  $('#tHear').onchange = (e) => {
    S().hearMine = e.target.checked;
    save();
  };
  $('#tDirs').onchange = (e) => {
    S().readDirs = e.target.checked;
    save();
  };
  $('#rate').oninput = (e) => {
    S().rate = +e.target.value;
    $('#rateVal').textContent = S().rate.toFixed(2) + '×';
    save();
  };
  $('#voiceRows').addEventListener('change', (e) => {
    const sel = e.target.closest('[data-voice]');
    if (!sel) return;
    S().voices[sel.dataset.voice] = sel.value;
    save();
  });
  $('#script').addEventListener('click', (e) => {
    const el = e.target.closest('.it');
    if (!el || el.classList.contains('scene')) return;
    const i = +el.dataset.i;
    const it = parsed.items[i];
    if (run.active) {
      run.token++;
      cancelSpeech();
      closePending();
      run.idx = i;
      renderStatus();
      step();
      return;
    }
    if (isMine(it) && S().display !== 'full' && !run.results[i]) {
      el.dataset.reveal = el.dataset.reveal === '1' ? '' : '1';
      refreshLine(i);
    }
    document.querySelectorAll('.start-here').forEach((x) => x.classList.remove('start-here'));
    run.startIdx = i;
    run.idx = null;
    run.results = {};
    el.classList.add('start-here');
    renderStatus();
  });
  $('#bPlay').onclick = onPlay;
  $('#bNext').onclick = () => {
    if (run.pending) {
      completePending('tap');
      return;
    }
    if (run.active) {
      run.token++;
      cancelSpeech();
      run.idx++;
      step();
      return;
    }
  };
  $('#bBack').onclick = () => {
    const from = run.pending
      ? run.pending.i
      : run.idx != null
        ? run.idx
        : (run.startIdx ?? range()[0]);
    const to = prevLine(from);
    if (run.active) {
      run.token++;
      cancelSpeech();
      closePending();
      run.idx = to;
      step();
      return;
    }
    if (run.idx != null) {
      run.idx = to;
      markNow(to);
      renderStatus();
      return;
    }
    document.querySelectorAll('.start-here').forEach((x) => x.classList.remove('start-here'));
    run.startIdx = to;
    const el = lineEl(to);
    if (el) {
      el.classList.add('start-here');
      markNow(to);
    }
  };
  document.addEventListener('keydown', (e) => {
    if (!$('#viewRun').classList.contains('on')) return;
    if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (run.pending) completePending('tap');
      else onPlay();
    }
  });
  $('#sumClose').onclick = () => $('#modal').classList.remove('on');
  $('#sumAgain').onclick = () => {
    $('#modal').classList.remove('on');
    run.results = {};
    run.idx = null;
    renderScript();
    onPlay();
  };
  $('#modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal') $('#modal').classList.remove('on');
  });

  openEditor(null);
  show(cur() ? 'run' : 'lib');
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
