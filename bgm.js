/*
 * bgm.js : 網站背景音樂（無縫循環版）
 *
 * 用法：在每個頁面的 </body> 前加一行
 *   <script src="/bgm.js" data-src="/music/Yeves.wav" data-volume="0.4"></script>
 * 想在某個畫面自動靜音（例如音樂頁），加上 data-off-when="CSS 選擇器"：
 *   <script src="/bgm.js" data-src="/music/Yeves.wav" data-off-when="#music.show"></script>
 *   只要頁面上找得到符合的元素，背景音樂就會淡出暫停；離開後自動接著播。
 *
 * 為什麼不用 <audio loop>：
 *   <audio> 每次繞回開頭都要重新 seek，多數瀏覽器會有幾十毫秒的空白。
 *   這裡把整首 WAV 解碼成 AudioBuffer，交給 AudioBufferSourceNode 以 loop = true 播放，
 *   循環點是「樣本對樣本」接起來的，完全沒有縫。
 *
 * 為什麼一定要 WAV：
 *   AAC / MP3 編碼時會在頭尾補上靜音樣本（encoder delay / padding），
 *   解碼後這段靜音會被當成音樂的一部分一起循環，就會聽到小斷點。WAV 沒有這個問題。
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var SRC = (script && script.dataset.src) || '/music/Yeves.wav';
  var VOLUME = parseFloat((script && script.dataset.volume) || '0.4');
  var OFF_WHEN = (script && script.dataset.offWhen) || '';
  var FADE = 1.2;           // 淡入淡出秒數
  var KEY_ON = 'bgm-on';    // 記住訪客要不要聽（localStorage）
  var KEY_POS = 'bgm-pos';  // 換頁時接著播（sessionStorage）

  function read(storage, key) {
    try { return window[storage].getItem(key); } catch (e) { return null; }
  }
  function write(storage, key, value) {
    try { window[storage].setItem(key, value); } catch (e) { /* 無痕模式等情況，忽略 */ }
  }

  var ctx = null, gain = null, source = null;
  var bufferPromise = null, buffer = null;
  var t0 = 0;               // 這次開始播放時，對應到曲子 0 秒的 ctx 時間
  var wanted = false;       // 訪客想不想聽
  var blocked = false;      // 目前是不是在「不放背景音樂」的畫面
  var suspendTimer = null;
  var src = SRC;

  function ensureContext() {
    if (ctx) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);
  }

  function load() {
    if (bufferPromise) return bufferPromise;
    ensureContext();
    bufferPromise = fetch(src)
      .then(function (res) {
        if (!res.ok) throw new Error('載入背景音樂失敗：' + res.status + ' ' + src);
        return res.arrayBuffer();
      })
      .then(function (data) {
        return new Promise(function (resolve, reject) {
          ctx.decodeAudioData(data, resolve, reject);   // callback 形式，舊版 Safari 也能跑
        });
      })
      .then(function (decoded) { buffer = decoded; return decoded; })
      .catch(function (err) { bufferPromise = null; throw err; });
    return bufferPromise;
  }

  function position() {
    if (!buffer || !source) return 0;
    var p = (ctx.currentTime - t0) % buffer.duration;
    return p < 0 ? p + buffer.duration : p;
  }

  function startSource() {
    if (source) return;
    var saved = parseFloat(read('sessionStorage', KEY_POS)) || 0;
    var offset = saved % buffer.duration;
    source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;          // 重點：整段 buffer 無縫循環
    source.connect(gain);
    source.start(0, offset);
    t0 = ctx.currentTime - offset;
  }

  function stopSource() {
    if (!source) return;
    try { source.stop(); } catch (e) {}
    source.disconnect();
    source = null;
  }

  function rampTo(target) {
    var now = ctx.currentTime;
    var g = gain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(target, now + FADE);
  }

  // 依照 wanted / blocked 決定要不要出聲
  function sound() {
    if (!wanted || blocked) return silence();
    ensureContext();
    clearTimeout(suspendTimer);
    // resume 必須在使用者點擊的當下同步呼叫，手機才會放行
    var resumed = ctx.resume();
    return Promise.all([resumed, load()]).then(function () {
      if (!wanted || blocked) return;
      startSource();
      rampTo(VOLUME);
    }).catch(function (err) {
      console.warn(err);
    });
  }

  function silence() {
    if (!ctx) return Promise.resolve();
    rampTo(0);
    clearTimeout(suspendTimer);
    suspendTimer = setTimeout(function () {
      // suspend 會凍結時間軸，下次 resume 從同一個位置接著播
      if (!wanted || blocked) ctx.suspend();
    }, FADE * 1000 + 50);
    return Promise.resolve();
  }

  function play() {
    wanted = true;
    write('localStorage', KEY_ON, '1');
    render();
    return sound();
  }

  function pause() {
    wanted = false;
    write('localStorage', KEY_ON, '0');
    render();
    return silence();
  }

  function toggle() { return wanted ? pause() : play(); }

  function setSource(newSrc) {
    stopSource();
    buffer = null;
    bufferPromise = null;
    src = newSrc;
    write('sessionStorage', KEY_POS, '0');
    return sound();
  }

  /* ---------- 浮動開關按鈕 ---------- */

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'bgm-toggle';
  btn.innerHTML =
    '<span class="bgm-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' +
    '<span class="bgm-label"></span>';

  var css = document.createElement('style');
  css.textContent = [
    '.bgm-toggle{position:fixed;right:18px;bottom:18px;z-index:9999;display:flex;align-items:center;gap:8px;',
    'padding:9px 14px 9px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.55);',
    'background:rgba(255,255,255,.28);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);',
    'box-shadow:0 6px 24px rgba(30,80,110,.18);color:#1f4e63;font:500 13px/1 system-ui,sans-serif;',
    'cursor:pointer;transition:background .25s,transform .25s,opacity .3s}',
    '.bgm-toggle:hover{background:rgba(255,255,255,.45);transform:translateY(-1px)}',
    '.bgm-toggle:focus-visible{outline:2px solid #4aa3c4;outline-offset:3px}',
    '.bgm-toggle[hidden]{display:none}',
    '.bgm-bars{display:flex;align-items:flex-end;gap:2px;height:14px}',
    '.bgm-bars i{display:block;width:3px;height:4px;border-radius:2px;background:currentColor;opacity:.75}',
    '.bgm-toggle[aria-pressed="true"] .bgm-bars i{animation:bgm-wave 1.1s ease-in-out infinite}',
    '.bgm-bars i:nth-child(2){animation-delay:-.3s!important}',
    '.bgm-bars i:nth-child(3){animation-delay:-.6s!important}',
    '.bgm-bars i:nth-child(4){animation-delay:-.9s!important}',
    '@keyframes bgm-wave{0%,100%{height:4px}50%{height:14px}}',
    '@media (prefers-reduced-motion:reduce){.bgm-toggle[aria-pressed="true"] .bgm-bars i{animation:none;height:10px}}'
  ].join('');

  function render() {
    btn.hidden = blocked;
    btn.setAttribute('aria-pressed', wanted ? 'true' : 'false');
    btn.setAttribute('aria-label', wanted ? '關閉背景音樂' : '開啟背景音樂');
    btn.querySelector('.bgm-label').textContent = wanted ? '音樂 開' : '音樂 關';
  }

  btn.addEventListener('click', toggle);

  /* ---------- 不放背景音樂的畫面 ---------- */

  function checkBlocked() {
    var now = false;
    if (OFF_WHEN) {
      try { now = !!document.querySelector(OFF_WHEN); } catch (e) { now = false; }
    }
    if (now === blocked) return;
    blocked = now;
    render();
    if (blocked) silence(); else if (wanted) sound();
  }

  /* ---------- 自動播放規則 ----------
   * 瀏覽器不允許網頁一打開就出聲，必須等訪客第一次點擊或按鍵。
   * 預設：訪客沒關過音樂，就在第一次互動時開始播放；關過的話就記住不播。
   */
  var prefOn = read('localStorage', KEY_ON) !== '0';

  function unlock(e) {
    if (btn.contains(e.target)) return;   // 點的是開關本身，交給 toggle 處理
    removeUnlock();
    if (prefOn && !wanted) play();
  }
  function removeUnlock() {
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  }

  function mount() {
    document.head.appendChild(css);
    document.body.appendChild(btn);
    if (OFF_WHEN) {
      new MutationObserver(checkBlocked).observe(document.body, {
        attributes: true, attributeFilter: ['class', 'hidden', 'style'],
        childList: true, subtree: true
      });
      window.addEventListener('hashchange', checkBlocked);
      checkBlocked();
    }
    render();
    if (prefOn) {
      load().catch(function (err) { console.warn(err); });  // 先下載解碼，點下去就能馬上響
      document.addEventListener('pointerdown', unlock, true);
      document.addEventListener('keydown', unlock, true);
    }
  }

  // 換頁前記下播到哪，下一頁接著播
  window.addEventListener('pagehide', function () {
    if (buffer && source) write('sessionStorage', KEY_POS, String(position()));
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }

  window.BGM = { play: play, pause: pause, toggle: toggle, setSource: setSource };
})();
