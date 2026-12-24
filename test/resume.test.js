// 進度測試：離開再回來能接著吹、從頭、譜改過、舊資料不遺失。
// 執行：node test/resume.test.js [要測的 html，預設 index.html]（需要 playwright 和它的 chromium）
// 麥克風用合成音代替，會真的經過 app 裡的音高偵測。鎖屏用 visibilitychange 事件模擬，不等於真的 iPhone。
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const page0 = path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html'));
const DO = 60;
const A = { id: 'sA', title: '甲歌', text: '1 2 3 4 | 5 6 7 5 |' };
const B = { id: 'sB', title: '乙歌', text: '1 2 3 4 | 3 2 1 2 |' };   // 前四個音和甲歌一樣
// 改版前就在用的人手機裡的資料：沒有 sax.progress
const OLD = { songs: [A, B], songId: 'sA', doMidi: DO, sens: 7 };

let browser, base, failed = 0, passed = 0;
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}：應該是 ${JSON.stringify(b)}，實際 ${JSON.stringify(a)}`); };

async function test(name, fn) {
  const ctxs = [];
  try {
    await fn(ctxs); passed++; console.log('通過  ' + name);
  } catch (e) { failed++; console.log('失敗  ' + name + '\n      ' + e.message.split('\n')[0]); }
  for (const c of ctxs) await c.close();
}

async function open(ctxs, data) {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true });
  ctxs.push(ctx);
  await ctx.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  await ctx.addInitScript(data => {
    if (!localStorage.length) for (const k in data) localStorage.setItem('sax.' + k, JSON.stringify(data[k]));
    // 記下 app 自己的 AudioContext，用來模擬 iOS 鎖屏後的狀態
    const Real = window.AudioContext;
    let osc, gain;
    window.blow = midi => {                      // null = 停止吹氣
      const t = gain.context.currentTime;
      if (midi !== null) osc.frequency.setValueAtTime(440 * 2 ** ((midi - 69) / 12), t);
      gain.gain.setValueAtTime(midi === null ? 0 : 0.3, t);
    };
    window.AudioContext = class extends Real { constructor(...a) { super(...a); window.appCtx = this; } };
    navigator.mediaDevices.getUserMedia = async () => {
      const c = new Real(); await c.resume();
      osc = c.createOscillator(); gain = c.createGain(); gain.gain.value = 0;
      const dst = c.createMediaStreamDestination();
      osc.connect(gain).connect(dst); osc.start();
      return dst.stream;
    };
  }, data);
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => { failed++; console.log('失敗  頁面錯誤：' + e.message); });
  await page.goto(base);
  return page;
}
const pos = p => p.evaluate(() => {
  const n = [...document.querySelectorAll('.tk.note')];
  return { at: n.findIndex(x => x.classList.contains('now')), done: n.filter(x => x.classList.contains('done')).length };
});
const at = n => ({ at: n, done: n });
const btn = p => p.textContent('#startBtn');
const msg = p => p.textContent('#message');
const get = (p, k) => p.evaluate(k => JSON.parse(localStorage.getItem('sax.' + k)), k);
const blow = (p, m) => p.evaluate(m => window.blow(m), m);
const waitAt = (p, n) => p.waitForFunction(n => [...document.querySelectorAll('.tk.note')].filter(x => x.classList.contains('done')).length === n, n);
const SEMI = { 1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11 };
const silent = p => p.waitForFunction(() => document.getElementById('hVal').textContent === '—');

// 從目前的位置（第 from 個，0 起算）吹這些音
async function play(p, degs, from = 0) {
  await p.waitForSelector('#startBtn.stop');      // 麥克風開好了才吹
  for (const [i, d] of [...String(degs)].entries()) {
    await blow(p, DO + SEMI[d]); await waitAt(p, from + i + 1);
    await blow(p, null); await silent(p);
  }
}
async function pickSong(p, id) {
  await p.click('#openSettings'); await p.selectOption('#songSelect', id); await p.click('#closeSettings');
}
async function editText(p, text) {
  await p.click('#openSettings'); await p.click('#editSongBtn'); await p.fill('#edText', text);
  await p.click('#saveSongBtn'); await p.click('#closeSettings');
}
const lock = (p, hidden) => p.evaluate(h => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

(async () => {
  const server = http.createServer((q, s) => {
    if (q.url !== '/') { s.statusCode = 404; return s.end(); }
    s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(fs.readFileSync(page0));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

  await test('舊版資料：歌、選的歌、定調、靈敏度都還在，從第一個音開始', async c => {
    const p = await open(c, OLD);
    eq(await p.textContent('#songTitle'), '甲歌', '歌名'); eq(await pos(p), at(0), '位置');
    eq(await btn(p), '開始練習', '按鈕'); eq(await msg(p), '', '訊息');
    await p.click('#startBtn'); await play(p, '123'); await p.reload();
    for (const k in OLD) eq(await get(p, k), OLD[k], 'sax.' + k);
  });

  await test('重新整理：停在原本的音，按「繼續練習」就能接著吹', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123'); await p.reload();
    eq(await pos(p), at(3), '位置'); eq(await btn(p), '繼續練習', '按鈕'); eq(await msg(p), '按「繼續練習」接著吹', '訊息');
    await p.click('#startBtn'); await p.waitForSelector('#startBtn.stop'); await play(p, '4', 3); eq(await pos(p), at(4), '接著吹');
  });

  await test('進「換歌・設定」再回來：練習中或暫停時，位置都不變', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '12');
    await p.click('#openSettings'); await p.click('#closeSettings');
    eq(await pos(p), at(2), '練習中回來'); eq(await btn(p), '暫停', '還在練習中'); await play(p, '3', 2);
    await p.click('#startBtn'); await p.click('#openSettings'); await p.click('#closeSettings');
    eq(await pos(p), at(3), '暫停時回來'); eq(await msg(p), '按「繼續練習」接著吹', '訊息');
  });

  await test('在設定頁吹到的音不算進度，也不會動到別首的進度', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '12'); await pickSong(p, 'sB'); await play(p, '1');
    await p.click('#openSettings');
    await p.selectOption('#songSelect', 'sA');
    await blow(p, DO + 2); await p.waitForTimeout(400); await blow(p, null); await p.waitForTimeout(200);
    await p.click('#closeSettings'); eq(await pos(p), at(2), '甲歌');
    await pickSong(p, 'sB'); eq(await pos(p), at(1), '乙歌');
  });

  await test('重新定 Do：位置不變，定完接著吹', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123'); await p.click('#startBtn');
    await p.click('#openSettings'); await p.click('#calibBtn'); await p.waitForFunction(() => window.blow && document.getElementById('hHint').textContent === '請吹 Do');
    eq(await pos(p), at(3), '定調時');
    await blow(p, DO + 2); await p.waitForFunction(() => document.getElementById('message').textContent.includes('就是 Do'));
    eq(await get(p, 'doMidi'), DO + 2, '新的 Do'); await blow(p, null); await silent(p);
    await blow(p, DO + 2 + SEMI[4]); await waitAt(p, 4);
  });

  await test('每首歌各記各的，重新整理後也是', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123'); await pickSong(p, 'sB'); eq(await pos(p), at(0), '乙歌一開始');
    await play(p, '1'); await p.reload(); eq(await pos(p), at(1), '乙歌');
    await pickSong(p, 'sA'); eq(await pos(p), at(3), '甲歌');
  });

  await test('鎖屏再回來（模擬）：說明已暫停、該按什麼，按了能接著吹', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '12'); await lock(p, true); await lock(p, false);
    eq(await pos(p), at(2), '位置'); eq(await btn(p), '繼續練習', '按鈕'); eq(await msg(p), '暫停了，按「繼續練習」接著吹', '訊息');
    // iOS Safari 鎖屏後 AudioContext 的狀態是 "interrupted"，要 resume 才收得到音
    await p.evaluate(async () => {
      const a = window.appCtx; let cut = true;
      await a.suspend();
      Object.defineProperty(a, 'state', { configurable: true, get: () => cut ? 'interrupted' : 'running' });
      const resume = a.resume.bind(a); a.resume = async () => { cut = false; await resume(); };
    });
    await p.click('#startBtn'); await p.waitForSelector('#startBtn.stop'); await play(p, '3', 2); eq(await pos(p), at(3), '接著吹');
  });

  await test('還沒吹任何音就鎖屏：請長輩按「開始練習」', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await p.waitForFunction(() => window.blow); await lock(p, true); await lock(p, false);
    eq(await btn(p), '開始練習', '按鈕'); eq(await msg(p), '暫停了，按「開始練習」', '訊息');
  });

  await test('從頭：回到第一個音，重新整理後仍在第一個音', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123'); await p.click('#startBtn'); await p.click('#restartBtn');
    eq(await pos(p), at(0), '按下後'); eq(await btn(p), '開始練習', '按鈕');
    await p.reload(); eq(await pos(p), at(0), '重新整理後');
  });

  await test('上一個：退回的位置也會記住', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123'); await p.click('#backBtn'); await p.reload(); eq(await pos(p), at(2), '位置');
  });

  await test('整首吹完：鎖屏後結尾訊息還在，下次打開從頭開始', async c => {
    const p = await open(c, { ...OLD, songs: [{ ...A, text: '1 2 |' }, B] });
    await p.click('#startBtn'); await play(p, '12'); const end = await msg(p); eq(end.includes('從頭'), true, '結尾訊息');
    await lock(p, true); await lock(p, false); eq(await msg(p), end, '鎖屏後的訊息');
    await p.reload(); eq(await pos(p), at(0), '位置'); eq(await btn(p), '開始練習', '按鈕');
  });

  await test('譜改過：吹過的部分改了就從頭，只改後面則位置不變', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123');
    await editText(p, '1 2 3 4 | 5 5 5 5 |'); eq(await pos(p), at(3), '只改後面');
    await editText(p, '5 1 2 3 4 | 5 5 5 5 |'); eq(await pos(p), at(0), '前面多一個音');
    await play(p, '51'); await editText(p, '5 [+2] 1 2 3 |'); eq(await pos(p), at(0), '前面加轉調');
    await play(p, '5'); await editText(p, "5' 1 2 3 |"); eq(await pos(p), at(0), '前面改八度');
    await play(p, '51'); await editText(p, "5' 1 |"); eq(await pos(p), at(0), '譜變短，剩下的都吹過了');
  });

  await test('刪除歌曲：進度一起刪，其他歌的進度還在', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '123'); await pickSong(p, 'sB'); await play(p, '12');
    await p.click('#openSettings'); await p.click('#editSongBtn'); await p.click('#deleteSongBtn'); await p.click('#deleteSongBtn');
    await p.click('#closeSettings'); eq(await pos(p), at(3), '甲歌'); eq(Object.keys(await get(p, 'progress')), ['sA'], '留下的進度');
  });

  await test('進度資料壞掉：照樣打開，從第一個音開始', async c => {
    for (const bad of ['x', 5, [], { sA: null }, { sA: { pos: 99, played: '' } }, { sA: { pos: 1.5, played: '1' } }, { sA: { pos: 2 } }, { sA: { pos: 0, played: '', skipped: 5 } }]) {
      const p = await open(c, { ...OLD, progress: bad });
      eq(await pos(p), at(0), JSON.stringify(bad)); eq(await get(p, 'songs'), OLD.songs, '歌');
    }
  });

  await test('跳過音之後：位置和跳過幾個都會記住，回來接著吹', async c => {
    const p = await open(c, OLD);
    await p.click('#startBtn'); await play(p, '1'); await p.click('#skipBtn'); await p.click('#skipBtn');
    await p.reload(); eq(await pos(p), at(3), '位置'); eq(await btn(p), '繼續練習', '按鈕');
    await p.click('#skipBtn'); eq(await pos(p), at(4), '還沒按繼續就跳過'); await p.reload();
    await p.click('#startBtn'); await play(p, '5', 4); eq(await pos(p), at(5), '接著吹');
    await play(p, '675', 5); eq(await msg(p), '跳過 3 個音，按「從頭」再來', '結尾訊息');
    await p.click('#restartBtn'); await p.reload(); eq(await pos(p), at(0), '從頭後');
  });

  await browser.close(); server.close();
  console.log(`\n${passed} 項通過，${failed} 項失敗`);
  process.exit(failed ? 1 : 0);
})();
