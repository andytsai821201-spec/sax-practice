// 練習畫面測試：跳過功能、結尾畫面、主要按鈕不用捲動就看得到。
// 執行：node test/practice.test.js [要測的 html，預設 index.html]（需要 playwright 和它的 chromium）
// 麥克風用合成音代替，會真的經過 app 裡的音高偵測。
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const page0 = path.resolve(process.argv[2] || path.join(root, 'index.html'));
// Safari 直式、網址列和工具列都在時的可視範圍。SE 是估計值，iPhone 15 取自 Playwright 的裝置資料。
const PHONES = [['iPhone SE', 375, 548], ['iPhone 15', 393, 659]];
const DO = 60;

let browser, base, failed = 0, passed = 0;
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}：應該是 ${JSON.stringify(b)}，實際 ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };

async function test(name, fn) {
  try { await fn(); passed++; console.log('通過  ' + name); }
  catch (e) { failed++; console.log('失敗  ' + name + '\n      ' + e.message.split('\n')[0]); }
}

// text：簡譜；extra：其他 sax.* 資料；mic=false 模擬不允許麥克風
async function open({ text, title = '測試', size = PHONES[0], extra = {}, mic = true }) {
  const ctx = await browser.newContext({ viewport: { width: size[1], height: size[2] }, isMobile: true, hasTouch: true });
  await ctx.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const data = { songs: [{ id: 't', title, text }], songId: 't', doMidi: DO, ...extra };
  await ctx.addInitScript(({ data, mic }) => {
    if (!localStorage.length) for (const k in data) if (data[k] !== null) localStorage.setItem('sax.' + k, JSON.stringify(data[k]));
    let osc, gain;
    window.blow = midi => {                      // null = 停止吹氣
      const t = gain.context.currentTime;
      if (midi !== null) osc.frequency.setValueAtTime(440 * 2 ** ((midi - 69) / 12), t);
      gain.gain.setValueAtTime(midi === null ? 0 : 0.3, t);
    };
    navigator.mediaDevices.getUserMedia = async () => {
      if (!mic) throw new Error('denied');
      const c = new AudioContext(); await c.resume();
      osc = c.createOscillator(); gain = c.createGain(); gain.gain.value = 0;
      const dst = c.createMediaStreamDestination();
      osc.connect(gain).connect(dst); osc.start();
      return dst.stream;
    };
  }, { data, mic });
  const page = await ctx.newPage();
  page.on('pageerror', e => { failed++; console.log('失敗  頁面錯誤：' + e.message); });
  await page.goto(base);
  return page;
}
const state = p => p.evaluate(() => {
  const notes = [...document.querySelectorAll('.tk.note')];
  return { at: notes.findIndex(n => n.classList.contains('now')), done: notes.filter(n => n.classList.contains('done')).length };
});
const msg = p => p.textContent('#message');
const blow = (p, m) => p.evaluate(m => window.blow(m), m);
const heard = (p, t) => p.waitForFunction(t => document.getElementById('hVal').textContent === t, t, { timeout: 5000 });
const at = (p, n) => p.waitForFunction(n => [...document.querySelectorAll('.tk.note')].findIndex(x => x.classList.contains('now')) === n, n, { timeout: 5000 });

async function checkLayout(p, what) {
  await p.waitForTimeout(500);                   // 等簡譜的平滑捲動停下來
  const r = await p.evaluate(() => {
    const box = id => { const b = document.getElementById(id).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height, w: b.width }; };
    const btns = ['startBtn', 'listenBtn', 'skipBtn', 'backBtn', 'restartBtn'].map(id => {
      const el = document.getElementById(id), b = box(id);
      const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      return { id, ...b, font: parseFloat(getComputedStyle(el).fontSize), hit: hit === el, cut: el.scrollWidth > el.clientWidth };
    });
    const now = document.querySelector('.tk.now');
    const card = document.querySelector('.big-note').getBoundingClientRect();
    const out = [...document.querySelectorAll('.big-note .num, .big-note .acc, .big-note .sol')].filter(e => {
      const b = e.getBoundingClientRect(); return b.left < card.left - 1 || b.right > card.right + 1 || b.top < card.top - 1 || b.bottom > card.bottom + 1;
    }).map(e => e.className);
    return { out, btns, vh: innerHeight, vw: innerWidth, y: scrollY, msg: box('message'), score: box('score'),
      num: parseFloat(getComputedStyle(document.getElementById('tNum')).fontSize),
      now: now && (b => ({ top: b.top, bottom: b.bottom }))(now.getBoundingClientRect()),
      doc: document.documentElement.scrollHeight, docw: document.documentElement.scrollWidth };
  });
  eq(r.out, [], what + ' 目標音超出格子的部分');
  eq(r.y, 0, what + ' 頁面捲動位置');
  for (const b of r.btns) {
    ok(b.top >= 0 && b.bottom <= r.vh && b.left >= 0 && b.right <= r.vw, `${what} ${b.id} 超出畫面（底 ${b.bottom}，畫面高 ${r.vh}）`);
    ok(b.hit, `${what} ${b.id} 被別的東西蓋住`);
    ok(b.h >= (b.id === 'startBtn' ? 76 : 64) && b.w >= 64, `${what} ${b.id} 變小了：${b.w}x${b.h}`);
    ok(b.font >= (b.id === 'startBtn' ? 26 : 20) && !b.cut, `${what} ${b.id} 字太小或被切掉`);
  }
  ok(r.num >= 96, what + ' 目標音的數字變小了');
  ok(r.msg.bottom <= r.btns[0].top, what + ' 訊息被按鈕蓋住');
  ok(r.doc <= r.vh && r.docw <= r.vw, `${what} 整頁需要捲動（${r.docw}x${r.doc}）`);
  return r;
}
const nowVisible = (r, what) => ok(r.now.top >= r.score.top && r.now.bottom <= r.score.bottom, what + ' 目前的音在簡譜裡看不到');

(async () => {
  const server = http.createServer((q, s) => {
    if (q.url !== '/') { s.statusCode = 404; return s.end(); }
    s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(fs.readFileSync(page0));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

  await test('一直判不過的音：按一次跳過就到下一個，而且能接著吹', async () => {
    const p = await open({ text: '1 3 5 |' });
    await p.click('#startBtn'); await blow(p, DO + 2); await heard(p, '2 Re');
    await p.waitForTimeout(300); eq((await state(p)).at, 0, '吹錯音不該前進');
    await blow(p, null); await p.click('#skipBtn');
    eq(await state(p), { at: 1, done: 1 }, '跳過後的位置'); eq(await msg(p), '跳過了 Do，吹下一個', '訊息');
    eq(await p.textContent('#startBtn'), '暫停', '跳過後仍在練習中');
    await blow(p, DO + 4); await at(p, 2); eq(await msg(p), '', '吹對後訊息清掉');
  });

  await test('按跳過時還在吹的音剛好是下一個音：只跳一個，重吹才算', async () => {
    const p = await open({ text: '1 5 3 |' });
    await p.click('#startBtn'); await blow(p, DO + 7); await heard(p, '5 Sol');
    await p.click('#skipBtn'); await p.waitForTimeout(500);
    eq((await state(p)).at, 1, '一直吹著時的位置');
    await blow(p, null); await heard(p, '—'); await blow(p, DO + 7); await at(p, 2);
  });

  await test('跳過最後一個音：顯示完成和跳過幾個，不能再跳', async () => {
    const p = await open({ text: '1 3 |' });
    await p.click('#skipBtn'); await p.click('#skipBtn');
    eq(await state(p), { at: -1, done: 2 }, '結尾'); eq(await p.textContent('#tSol'), '完成', '目標音');
    eq(await msg(p), '跳過 2 個音，按「從頭」再來', '結尾訊息'); ok(await p.isDisabled('#skipBtn'), '結尾時跳過應該停用');
    await p.click('#backBtn'); eq((await state(p)).at, 1, '上一個'); ok(await p.isEnabled('#skipBtn'), '退回後可以再跳');
    await p.click('#skipBtn'); eq(await msg(p), '跳過 2 個音，按「從頭」再來', '退回再跳不重複計算');
    await p.click('#restartBtn'); eq((await state(p)).at, 0, '從頭');
    await p.click('#startBtn'); await blow(p, DO); await at(p, 1); await blow(p, DO + 4);
    await p.waitForFunction(() => document.getElementById('message').textContent === '吹完了！按「從頭」再來一次', null, { timeout: 5000 });
    await p.waitForFunction(() => document.getElementById('hHint').textContent === '吹完了', null, { timeout: 5000 });
  });

  await test('定調時按跳過：不前進，提醒先吹 Do', async () => {
    const p = await open({ text: '1 3 |', extra: { doMidi: null } });
    await p.click('#startBtn'); await p.click('#skipBtn');
    eq((await state(p)).at, 0, '位置'); eq(await msg(p), '先吹一個長音 Do，再開始', '訊息');
  });

  await test('跳過不會動到已存的歌和定調', async () => {
    const p = await open({ text: '1 3 |', extra: { sens: 7 } });
    const dump = () => p.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
    const before = await dump(); ok(before.includes('sax.songs'), '前置資料');
    await p.click('#skipBtn'); await p.click('#skipBtn'); eq(await dump(), before, 'localStorage');
    await p.reload(); eq(await dump(), before, '重新整理後'); eq(await p.textContent('#songTitle'), '測試', '歌名');
  });

  const LONG = Array(12).fill("#5' #4, 3 1 |").join(' ');
  for (const size of PHONES) {
    await test(`${size[0]}（${size[1]}x${size[2]}）：按鈕不用捲動就看得到`, async () => {
      const p = await open({ text: LONG, title: '一首歌名很長很長很長很長的測試歌曲', size });
      nowVisible(await checkLayout(p, '剛打開'), '剛打開');
      const idle = (await checkLayout(p, '剛打開')).btns[0].top;
      await p.click('#startBtn'); await blow(p, DO + 6); await heard(p, '#4 升Fa');
      const r = await checkLayout(p, '練習中'); nowVisible(r, '練習中'); eq(r.btns[0].top, idle, '練習中按鈕位置');
      await blow(p, null);
      for (let i = 0; i < 30; i++) await p.click('#skipBtn');
      nowVisible(await checkLayout(p, '跳到中段'), '跳到中段');
      for (let i = 0; i < 18; i++) await p.click('#skipBtn');
      eq((await state(p)).at, -1, '跳到結尾'); await checkLayout(p, '結尾');
    });
    await test(`${size[0]}：麥克風打不開的長訊息不會把按鈕擠走`, async () => {
      const p = await open({ text: LONG, size, mic: false });
      await p.click('#startBtn'); ok((await msg(p)).startsWith('打不開麥克風'), '訊息'); await checkLayout(p, '麥克風錯誤');
    });
  }

  await browser.close(); server.close();
  console.log(`\n${passed} 項通過，${failed} 項失敗`);
  process.exit(failed ? 1 : 0);
})();
