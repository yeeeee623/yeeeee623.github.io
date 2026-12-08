/*
 * bgm.js : 網站背景音樂（無縫循環版）
 *
 * 用法：在每個頁面的 </body> 前加一行
 *   <script src="/bgm.js" data-src="/music/Yeves.wav" data-loop-start="5.6" data-loop-end="135.7"></script>
 *
 * 可用的設定：
 *   data-src         音樂檔（請用 WAV）
 *   data-volume      音量 0 到 1，預設 0.4
 *   data-loop-start  循環從第幾秒接回去（秒）。第一次播放會從 0 秒開始，之後都在這段區間無縫循環
 *   data-loop-end    循環在第幾秒結束（秒），預設是整首
 *   data-off-when    CSS 選擇器。頁面上找得到符合的元素時（例如音樂頁），背景音樂自動淡出暫停
 *   data-gate="off"  不顯示「要帶著音樂逛嗎」的小視窗
 *
 * 為什麼不用 <audio loop>：
 *   <audio> 每次繞回開頭都要重新 seek，多數瀏覽器會有幾十毫秒的空白。
 *   這裡把整首 WAV 解碼成 AudioBuffer，交給 AudioBufferSourceNode 以 loop = true 播放，
 *   循環點是「樣本對樣本」接起來的，完全沒有縫。
 *
 * 為什麼一定要 WAV：
 *   AAC / MP3 編碼時會在頭尾補上靜音樣本（encoder delay / padding），
 *   解碼後這段靜音會被當成音樂的一部分一起循環，就會聽到小斷點。WAV 沒有這個問題。
 *
 * 為什麼一打開不一定有聲音：
 *   瀏覽器規定網頁不能自己出聲，訪客要先點一下。這支程式會先試著直接播放；
 *   被瀏覽器擋下來時，才跳出一個小視窗請訪客點一下。
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var data = (script && script.dataset) || {};
  var SRC = data.src || '/music/Yeves.wav';
  var VOLUME = parseFloat(data.volume || '0.4');
  var LOOP_START = parseFloat(data.loopStart || '0') || 0;
  var LOOP_END = parseFloat(data.loopEnd || '0') || 0;
  var OFF_WHEN = data.offWhen || '';
  var GATE = data.gate !== 'off';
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
  var t0 = 0;               // 對應到曲子 0 秒的 ctx 時間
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
      .then(function (bytes) {
        return new Promise(function (resolve, reject) {
          ctx.decodeAudioData(bytes, resolve, reject);   // callback 形式，舊版 Safari 也能跑
        });
      })
      .then(function (decoded) { buffer = decoded; return decoded; })
      .catch(function (err) { bufferPromise = null; throw err; });
    return bufferPromise;
  }

  function loopRange() {
    var end = LOOP_END > 0 && LOOP_END <= buffer.duration ? LOOP_END : buffer.duration;
    var start = LOOP_START > 0 && LOOP_START < end ? LOOP_START : 0;
    return { start: start, end: end };
  }

  function position() {
    if (!buffer || !source) return 0;
    var r = loopRange();
    var elapsed = ctx.currentTime - t0;
    if (elapsed < r.end) return Math.max(0, elapsed);
    return r.start + (elapsed - r.start) % (r.end - r.start);
  }

  function startSource() {
    if (source) return;
    var r = loopRange();
    var saved = parseFloat(read('sessionStorage', KEY_POS)) || 0;
    var offset = saved >= 0 && saved < r.end ? saved : 0;
    source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;          // 重點：無縫循環
    source.loopStart = r.start;
    source.loopEnd = r.end;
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
    closeGate();
    removeUnlock();
    render();
    return sound();
  }

  function pause() {
    wanted = false;
    write('localStorage', KEY_ON, '0');
    closeGate();
    removeUnlock();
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

  /* ---------- 樣式 ---------- */

  var css = document.createElement('style');
  css.textContent = [
    '.bgm-toggle{position:fixed;right:18px;bottom:18px;z-index:9999;display:flex;align-items:center;gap:8px;',
    'padding:9px 14px 9px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.55);',
    'background:rgba(255,255,255,.28);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);',
    'box-shadow:0 6px 24px rgba(30,80,110,.18);color:#1f4e63;font:500 13px/1 system-ui,sans-serif;',
    'cursor:pointer;transition:background .25s,transform .25s}',
    '.bgm-toggle:hover{background:rgba(255,255,255,.45);transform:translateY(-1px)}',
    '.bgm-toggle:focus-visible,.bgm-gate button:focus-visible{outline:2px solid #4aa3c4;outline-offset:3px}',
    '.bgm-toggle[hidden],.bgm-gate[hidden]{display:none}',
    '.bgm-bars{display:flex;align-items:flex-end;gap:2px;height:14px}',
    '.bgm-bars i{display:block;width:3px;height:4px;border-radius:2px;background:currentColor;opacity:.75}',
    '.bgm-toggle[aria-pressed="true"] .bgm-bars i{animation:bgm-wave 1.1s ease-in-out infinite}',
    '.bgm-bars i:nth-child(2){animation-delay:-.3s!important}',
    '.bgm-bars i:nth-child(3){animation-delay:-.6s!important}',
    '.bgm-bars i:nth-child(4){animation-delay:-.9s!important}',
    '@keyframes bgm-wave{0%,100%{height:4px}50%{height:14px}}',
    '.bgm-gate{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;',
    'background:rgba(214,238,247,.35);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);animation:bgm-in .5s ease}',
    '.bgm-card{max-width:320px;width:100%;text-align:center;padding:26px 22px 20px;border-radius:22px;',
    'background:rgba(255,255,255,.55);border:1px solid rgba(255,255,255,.7);box-shadow:0 14px 40px rgba(30,80,110,.2);',
    'color:#1f4e63;font:15px/1.6 system-ui,sans-serif}',
    '.bgm-card .bgm-wave{font-size:28px;line-height:1;margin-bottom:8px}',
    '.bgm-card p{margin:0 0 18px}',
    '.bgm-card small{display:block;opacity:.7;font-size:12.5px;margin-top:2px}',
    '.bgm-card button{display:block;width:100%;border:0;border-radius:999px;padding:11px 14px;margin-top:8px;',
    'font:500 14px/1 system-ui,sans-serif;cursor:pointer}',
    '.bgm-yes{background:#3f8fae;color:#fff;box-shadow:0 6px 18px rgba(63,143,174,.35)}',
    '.bgm-no{background:transparent;color:#1f4e63}',
    '@keyframes bgm-in{from{opacity:0}to{opacity:1}}',
    '@media (prefers-reduced-motion:reduce){.bgm-toggle[aria-pressed="true"] .bgm-bars i{animation:none;height:10px}.bgm-gate{animation:none}}'
  ].join('');

  /* ---------- 浮動開關按鈕 ---------- */

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'bgm-toggle';
  btn.innerHTML =
    '<span class="bgm-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' +
    '<span class="bgm-label"></span>';
  btn.addEventListener('click', toggle);

  function render() {
    btn.hidden = blocked;
    btn.setAttribute('aria-pressed', wanted ? 'true' : 'false');
    btn.setAttribute('aria-label', wanted ? '關閉背景音樂' : '開啟背景音樂');
    btn.querySelector('.bgm-label').textContent = wanted ? '音樂 開' : '音樂 關';
  }

  /* ---------- 「要帶著音樂逛嗎」小視窗 ---------- */

  var gate = document.createElement('div');
  gate.className = 'bgm-gate';
  gate.hidden = true;
  gate.setAttribute('role', 'dialog');
  gate.setAttribute('aria-modal', 'true');
  gate.setAttribute('aria-label', '背景音樂');
  gate.innerHTML =
    '<div class="bgm-card">' +
    '<div class="bgm-wave" aria-hidden="true">🌊</div>' +
    '<p>要帶著音樂逛逛嗎？<small>背景音樂是我做的《Yeves》</small></p>' +
    '<button type="button" class="bgm-yes">🎵 帶著音樂</button>' +
    '<button type="button" class="bgm-no">安靜地逛</button>' +
    '</div>';
  gate.querySelector('.bgm-yes').addEventListener('click', play);
  gate.querySelector('.bgm-no').addEventListener('click', pause);

  function openGate() {
    if (!GATE || wanted || blocked) return;
    gate.hidden = false;
    gate.querySelector('.bgm-yes').focus();
  }
  function closeGate() { gate.hidden = true; }

  /* ---------- 不放背景音樂的畫面 ---------- */

  function checkBlocked() {
    var now = false;
    if (OFF_WHEN) {
      try { now = !!document.querySelector(OFF_WHEN); } catch (e) { now = false; }
    }
    if (now === blocked) return;
    blocked = now;
    if (blocked) closeGate();
    render();
    if (blocked) silence(); else if (wanted) sound();
  }

  /* ---------- 自動播放 ----------
   * 1. 訪客關過音樂：什麼都不做，只顯示開關。
   * 2. 先試著直接播放。瀏覽器允許的話（例如同一個網站裡換頁），馬上就有聲音。
   * 3. 被擋下來的話：跳出小視窗；同時訪客在頁面任何地方點一下也會開始播放。
   */
  var prefOn = read('localStorage', KEY_ON) !== '0';

  function unlock(e) {
    if (btn.contains(e.target) || gate.contains(e.target)) return;
    if (prefOn && !wanted) play();
  }
  function removeUnlock() {
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  }

  function tryAutoplay() {
    ensureContext();
    load().catch(function (err) { console.warn(err); });  // 先下載解碼
    var resumed;
    try { resumed = ctx.resume(); } catch (e) { resumed = Promise.resolve(); }
    var decided = false;
    function decide() {
      if (decided || wanted) return;
      decided = true;
      if (ctx.state === 'running') play();
      else openGate();
    }
    Promise.resolve(resumed).then(decide, decide);
    setTimeout(decide, 600);   // 有些瀏覽器的 resume 被擋時不會回應
  }

  function mount() {
    document.head.appendChild(css);
    document.body.appendChild(btn);
    document.body.appendChild(gate);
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
      document.addEventListener('pointerdown', unlock, true);
      document.addEventListener('keydown', unlock, true);
      tryAutoplay();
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

  window.BGM = {
    play: play, pause: pause, toggle: toggle, setSource: setSource,
    state: function () {
      return { context: ctx && ctx.state, loaded: !!buffer, wanted: wanted, blocked: blocked,
               position: position(), gain: gain && gain.gain.value };
    }
  };
})();
