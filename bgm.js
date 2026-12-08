/*
 * bgm.js : 網站背景音樂（無縫循環版）＋ 網站須知入口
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
 *   data-entry="off" 這一頁不顯示網站須知（例如自己用的寫作後台）
 *
 * 網站須知：每次打開網站（同一個分頁裡的第一頁）會先出現，按下按鈕才進入網站。
 * 按「打開聲音」的那一下同時也是瀏覽器要求的「使用者點擊」，所以音樂一定能播出來。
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
  var data = (script && script.dataset) || {};
  var SRC = data.src || '/music/Yeves.wav';
  var VOLUME = parseFloat(data.volume || '0.4');
  var LOOP_START = parseFloat(data.loopStart || '0') || 0;
  var LOOP_END = parseFloat(data.loopEnd || '0') || 0;
  var OFF_WHEN = data.offWhen || '';
  var ENTRY = data.entry !== 'off';
  var FADE = 1.2;                 // 淡入淡出秒數
  var KEY_ON = 'bgm-on';          // 記住訪客要不要聽（localStorage）
  var KEY_POS = 'bgm-pos';        // 換頁時接著播（sessionStorage）
  var KEY_ENTERED = 'bgm-entered';// 這次打開網站是不是已經看過須知（sessionStorage）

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
    removeUnlock();
    render();
    return sound();
  }

  function pause() {
    wanted = false;
    write('localStorage', KEY_ON, '0');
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
    /* 右下角開關 */
    '.bgm-toggle{position:fixed;right:18px;bottom:18px;z-index:9999;display:flex;align-items:center;gap:8px;',
    'padding:9px 14px 9px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.55);',
    'background:rgba(255,255,255,.28);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);',
    'box-shadow:0 6px 24px rgba(30,80,110,.18);color:#1f4e63;font:500 13px/1 system-ui,sans-serif;',
    'cursor:pointer;transition:background .25s,transform .25s}',
    '.bgm-toggle:hover{background:rgba(255,255,255,.45);transform:translateY(-1px)}',
    '.bgm-toggle:focus-visible,.bgm-entry button:focus-visible{outline:2px solid #4aa3c4;outline-offset:3px}',
    '.bgm-toggle[hidden]{display:none}',
    '.bgm-bars{display:flex;align-items:flex-end;gap:2px;height:14px}',
    '.bgm-bars i{display:block;width:3px;height:4px;border-radius:2px;background:currentColor;opacity:.75}',
    '.bgm-toggle[aria-pressed="true"] .bgm-bars i{animation:bgm-wave 1.1s ease-in-out infinite}',
    '.bgm-bars i:nth-child(2){animation-delay:-.3s!important}',
    '.bgm-bars i:nth-child(3){animation-delay:-.6s!important}',
    '.bgm-bars i:nth-child(4){animation-delay:-.9s!important}',
    '@keyframes bgm-wave{0%,100%{height:4px}50%{height:14px}}',

    /* 網站須知 */
    'html.bgm-lock,html.bgm-lock body{overflow:hidden}',
    '.bgm-entry{position:fixed;inset:0;z-index:10000;overflow-y:auto;display:flex;align-items:center;justify-content:center;',
    'padding:28px 18px 120px;color:#1f4e63;font:15px/1.75 system-ui,"Noto Sans TC",sans-serif;',
    'background:linear-gradient(180deg,#e9f6fb 0%,#cdebf4 45%,#a9d9e9 70%,#f3e7cf 100%);',
    'transition:opacity .9s ease,visibility .9s}',
    '.bgm-entry.bgm-leave{opacity:0;visibility:hidden}',
    '.bgm-sun{position:absolute;top:9%;right:14%;width:70px;height:70px;border-radius:50%;',
    'background:radial-gradient(circle,#fffbe9 0%,#fff3c4 45%,rgba(255,243,196,0) 72%);pointer-events:none}',
    '.bgm-sea{position:absolute;left:0;right:0;bottom:0;height:120px;pointer-events:none;overflow:hidden}',
    '.bgm-sea svg{position:absolute;bottom:0;left:0;width:200%;height:100%}',
    '.bgm-sea .w1{animation:bgm-drift 14s linear infinite;opacity:.55}',
    '.bgm-sea .w2{animation:bgm-drift 9s linear infinite reverse;opacity:.75}',
    '.bgm-sea .w3{animation:bgm-drift 6s linear infinite;opacity:.95}',
    '@keyframes bgm-drift{from{transform:translateX(0)}to{transform:translateX(-50%)}}',
    '.bgm-card{position:relative;max-width:420px;width:100%;padding:30px 26px 24px;border-radius:24px;',
    'background:rgba(255,255,255,.5);border:1px solid rgba(255,255,255,.75);',
    '-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);box-shadow:0 18px 50px rgba(30,80,110,.18);',
    'animation:bgm-rise .9s ease both}',
    '@keyframes bgm-rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}',
    '.bgm-card .bgm-kicker{margin:0;font-size:12.5px;letter-spacing:.18em;opacity:.65}',
    '.bgm-card h2{margin:4px 0 16px;font:600 24px/1.35 "Noto Serif TC",serif;letter-spacing:.04em}',
    '.bgm-card ul{list-style:none;margin:0 0 20px;padding:0}',
    '.bgm-card li{position:relative;padding-left:22px;margin:0 0 10px}',
    '.bgm-card li::before{content:"";position:absolute;left:4px;top:.72em;width:7px;height:7px;border-radius:50%;',
    'background:#7cc0d6;box-shadow:0 0 0 3px rgba(124,192,214,.25)}',
    '.bgm-sound{display:flex;gap:12px;align-items:flex-start;padding:14px 15px;margin:0 0 18px;border-radius:16px;',
    'background:rgba(63,143,174,.1);border:1px solid rgba(63,143,174,.18)}',
    '.bgm-sound span{font-size:22px;line-height:1.2}',
    '.bgm-sound p{margin:0}',
    '.bgm-sound b{font-weight:600}',
    '.bgm-entry button{display:block;width:100%;border:0;border-radius:999px;padding:13px 16px;margin-top:8px;',
    'font:500 15px/1 system-ui,"Noto Sans TC",sans-serif;cursor:pointer;transition:transform .2s,box-shadow .2s}',
    '.bgm-go{background:#3f8fae;color:#fff;box-shadow:0 8px 22px rgba(63,143,174,.35)}',
    '.bgm-go:hover{transform:translateY(-1px);box-shadow:0 10px 26px rgba(63,143,174,.45)}',
    '.bgm-quiet{background:transparent;color:#1f4e63;font-size:13.5px!important;opacity:.8}',
    '.bgm-quiet:hover{opacity:1}',
    '@media (prefers-reduced-motion:reduce){.bgm-toggle[aria-pressed="true"] .bgm-bars i,.bgm-sea svg,.bgm-card{animation:none}',
    '.bgm-toggle[aria-pressed="true"] .bgm-bars i{height:10px}}'
  ].join('');

  /* ---------- 右下角開關 ---------- */

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'bgm-toggle';
  btn.innerHTML =
    '<span class="bgm-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' +
    '<span class="bgm-label"></span>';
  btn.addEventListener('click', toggle);

  function render() {
    btn.hidden = blocked || entryOpen;
    btn.setAttribute('aria-pressed', wanted ? 'true' : 'false');
    btn.setAttribute('aria-label', wanted ? '關閉背景音樂' : '開啟背景音樂');
    btn.querySelector('.bgm-label').textContent = wanted ? '音樂 開' : '音樂 關';
  }

  /* ---------- 網站須知 ---------- */

  // 畫 2 倍寬、可以無限往左漂的浪（週期能整除 1440，平移一半剛好接上）
  var WAVE = function (cls, color, y, amp, period) {
    var d = 'M0 ' + y + ' Q' + (period / 4) + ' ' + (y - amp) + ' ' + (period / 2) + ' ' + y;
    for (var x = period; x <= 2880; x += period / 2) d += ' T' + x + ' ' + y;
    d += ' V120 H0Z';
    return '<svg class="' + cls + '" viewBox="0 0 2880 120" preserveAspectRatio="none" aria-hidden="true">' +
      '<path fill="' + color + '" d="' + d + '"/></svg>';
  };

  var entry = document.createElement('div');
  entry.className = 'bgm-entry';
  entry.setAttribute('role', 'dialog');
  entry.setAttribute('aria-modal', 'true');
  entry.setAttribute('aria-labelledby', 'bgm-entry-title');
  entry.innerHTML =
    '<div class="bgm-sun" aria-hidden="true"></div>' +
    '<div class="bgm-card">' +
      '<p class="bgm-kicker">網站須知</p>' +
      '<h2 id="bgm-entry-title"></h2>' +
      '<ul></ul>' +
      '<div class="bgm-sound">' +
        '<span aria-hidden="true">🌊</span>' +
        '<p></p>' +
      '</div>' +
      '<button type="button" class="bgm-go">🔊 打開聲音，走進小角落</button>' +
      '<button type="button" class="bgm-quiet">先安靜地看</button>' +
    '</div>' +
    '<div class="bgm-sea" aria-hidden="true">' +
      WAVE('w1', '#8fcbe0', 62, 18, 720) +
      WAVE('w2', '#bfe3ef', 82, 12, 480) +
      WAVE('w3', '#f6ecd8', 102, 8, 360) +
    '</div>';

  /* 須知的文字放在網站根目錄的 notice.json，可以在寫作後台修改。
   * 讀不到檔案時，用下面這份預設文字。 */
  var NOTICE_DEFAULT = {
    title: '歡迎來到 Yeeeee的小角落',
    items: [
      '這裡收著我的詩、歌、信、小牢騷和年度報告，都是很真實的心情，請溫柔地讀。',
      '每一篇文章都是樹上的一片葉子，往下滑，就能從第一篇慢慢看起。',
      '文字、照片和音樂都是我的。轉貼或分享內容之前，請都先問過我；也歡迎有任何想知道的內容，直接問我。'
    ],
    sound: '請打開聲音。背景是我做的《Yeves》，是花蓮的海浪聲。戴上耳機會更像坐在海邊。'
  };

  function fillNotice(n) {
    var title = (n && typeof n.title === 'string' && n.title.trim()) || NOTICE_DEFAULT.title;
    var items = (n && Array.isArray(n.items) ? n.items : NOTICE_DEFAULT.items)
      .map(function (s) { return String(s).trim(); })
      .filter(Boolean);
    var soundText = (n && typeof n.sound === 'string') ? n.sound.trim() : NOTICE_DEFAULT.sound;

    entry.querySelector('h2').textContent = title;
    var ul = entry.querySelector('ul');
    ul.textContent = '';
    items.forEach(function (s) {
      var li = document.createElement('li');
      li.textContent = s;
      ul.appendChild(li);
    });
    ul.hidden = items.length === 0;

    // 聲音提醒：第一句（到第一個「。」）用粗體
    var box = entry.querySelector('.bgm-sound');
    var p = box.querySelector('p');
    p.textContent = '';
    var cut = soundText.indexOf('。');
    if (cut > 0 && cut < 30) {
      var b = document.createElement('b');
      b.textContent = soundText.slice(0, cut + 1);
      p.appendChild(b);
      p.appendChild(document.createTextNode(soundText.slice(cut + 1)));
    } else {
      p.textContent = soundText;
    }
    box.hidden = !soundText;
  }

  function loadNotice() {
    var card = entry.querySelector('.bgm-card');
    card.style.visibility = 'hidden';   // 等文字到了再顯示，避免先閃過舊版
    var shown = false;
    function show(n) {
      if (shown) return;
      shown = true;
      fillNotice(n);
      card.style.visibility = '';
    }
    fetch('/notice.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(show, function () { show(null); });
    setTimeout(function () { show(null); }, 1500);  // 網路太慢就先用預設文字
  }

  var entryOpen = false;

  function openEntry() {
    entryOpen = true;
    document.documentElement.classList.add('bgm-lock');
    loadNotice();
    document.body.appendChild(entry);
    render();
    setTimeout(function () { entry.querySelector('.bgm-go').focus(); }, 50);
  }

  function closeEntry() {
    if (!entryOpen) return;
    entryOpen = false;
    write('sessionStorage', KEY_ENTERED, '1');
    document.documentElement.classList.remove('bgm-lock');
    entry.classList.add('bgm-leave');
    setTimeout(function () { if (entry.parentNode) entry.parentNode.removeChild(entry); }, 950);
    render();
  }

  entry.querySelector('.bgm-go').addEventListener('click', function () {
    play();          // 這一下點擊就是瀏覽器要的「使用者互動」
    closeEntry();
  });
  entry.querySelector('.bgm-quiet').addEventListener('click', function () {
    pause();
    closeEntry();
  });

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

  /* ---------- 看過須知之後的自動播放 ----------
   * 同一次瀏覽裡換頁時，先試著直接接著播；
   * 瀏覽器不讓的話（少數手機瀏覽器每頁都要點一次），就等訪客在頁面上點一下。
   */
  var prefOn = read('localStorage', KEY_ON) !== '0';

  function unlock(e) {
    if (btn.contains(e.target)) return;
    if (prefOn && !wanted) play();
  }
  function removeUnlock() {
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  }

  function tryAutoplay() {
    ensureContext();
    load().catch(function (err) { console.warn(err); });
    var decided = false;
    function decide() {
      if (decided || wanted) return;
      decided = true;
      if (ctx.state === 'running') play();
    }
    var resumed;
    try { resumed = ctx.resume(); } catch (e) { resumed = null; }
    Promise.resolve(resumed).then(decide, decide);
    setTimeout(decide, 600);
  }

  var mounted = false;
  function mount() {
    if (mounted) return;
    mounted = true;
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
    if (ENTRY && read('sessionStorage', KEY_ENTERED) !== '1') {
      openEntry();
      ensureContext();
      load().catch(function (err) { console.warn(err); });   // 看須知的時候先下載音樂
    } else if (prefOn) {
      document.addEventListener('pointerdown', unlock, true);
      document.addEventListener('keydown', unlock, true);
      tryAutoplay();
    }
    render();
  }

  // 換頁前記下播到哪，下一頁接著播
  window.addEventListener('pagehide', function () {
    if (buffer && source) write('sessionStorage', KEY_POS, String(position()));
  });

  // script 放在 </body> 前，body 已經存在，立刻蓋上須知，避免先閃過網站內容
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);

  window.BGM = {
    play: play, pause: pause, toggle: toggle, setSource: setSource,
    showEntry: function () { if (!entryOpen) { entry.classList.remove('bgm-leave'); openEntry(); } },
    state: function () {
      return { context: ctx && ctx.state, loaded: !!buffer, wanted: wanted, blocked: blocked,
               entry: entryOpen, position: position(), gain: gain && gain.gain.value };
    }
  };
})();
