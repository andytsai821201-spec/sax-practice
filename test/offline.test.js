// 離線開啟與更新的測試。需要 Node 和 Playwright（Chromium）。
//   node test/offline.test.js               測目前的程式，再逐一故意改壞，確認測試抓得到
//   node test/offline.test.js --dir <路徑>   只測另一份程式，例如改動前的版本
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
const { chromium } = require('playwright');

const dirArg = process.argv.indexOf('--dir');
const ROOT = dirArg > 0 ? path.resolve(process.argv[dirArg + 1]) : path.join(__dirname, '..');
const FIXTURES = __dirname;
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', json: 'application/json', png: 'image/png', woff2: 'font/woff2' };

// ---------- 假裝吹奏：D 調的小星星，一開頭先安靜一秒 ----------
const TUNE = '1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 - |\n5 5 4 4 | 3 3 2 - | 5 5 4 4 | 3 3 2 - |\n1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 - |';
const DO = 62, NOTES = TUNE.match(/[1-7]/g).map(Number);
function writeWav(file) {
  const sr = 48000, semi = [0, 2, 4, 5, 7, 9, 11], samples = [];
  const tone = (f, sec) => { for (let i = 0; i < sr * sec; i++) samples.push(f ? 0.4 * Math.sin(2 * Math.PI * f * i / sr) : 0); };
  tone(0, 1);
  for (const n of NOTES) { tone(440 * 2 ** ((DO + semi[n - 1] - 69) / 12), 0.35); tone(0, 0.2); }
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(Math.round(s * 32767), 44 + i * 2));
  fs.writeFileSync(file, b);
}

// ---------- 伺服器：可以換檔、變慢、出錯、關掉 ----------
async function serve(patches, cacheControl) {
  const site = { files: {}, mode: 'ok' }, hung = [];
  const read = p => {
    if (p in site.files) return site.files[p];
    const f = path.join(ROOT, p);
    return fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f) : null;
  };
  for (const [file, from, to] of patches) {
    const old = String(read(file));
    if (!old.includes(from)) throw new Error('改壞用的字串不在 ' + file + '：' + from);
    site.files[file] = old.replace(from, to);
  }
  site.read = p => String(read(p));
  const server = http.createServer((req, res) => {
    if (site.mode === 'hang') return hung.push(req.socket);
    if (site.mode === 'error') { res.writeHead(500); return res.end('壞掉了'); }
    const p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/app\//, '') || 'index.html';
    const body = req.url.startsWith('/app/') ? read(p) : null;
    if (body == null) { res.writeHead(404); return res.end('沒有這個檔'); }
    res.writeHead(200, { 'Content-Type': TYPES[p.split('.').pop()] || 'application/octet-stream', 'Cache-Control': cacheControl });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  site.url = 'http://127.0.0.1:' + server.address().port + '/app/';
  site.recover = () => { site.mode = 'ok'; hung.splice(0).forEach(s => s.destroy()); };
  site.stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); });
  return site;
}

function check(ok, msg) { if (!ok) throw new Error(msg); }
function equal(got, want, msg) { check(got === want, msg + '：預期 ' + JSON.stringify(want) + '，實際 ' + JSON.stringify(got)); }

const SAVED = {
  'sax.songs': JSON.stringify([{ id: 'other', title: '第二首', text: '3 2 1' }, { id: 'mine', title: '阿公的歌', text: TUNE }]),
  'sax.songId': '"mine"', 'sax.doMidi': String(DO), 'sax.sens': '6',
};
const seed = page => page.evaluate(s => { for (const k in s) localStorage.setItem(k, s[k]); }, SAVED);
async function checkSaved(page) {
  const now = await page.evaluate(() => ({ ...localStorage }));
  equal(JSON.stringify(Object.entries(now).sort()), JSON.stringify(Object.entries(SAVED).sort()), '存好的歌和定調變了');
}
const title = page => page.textContent('#songTitle', { timeout: 3000 });

// 連網開一次，存好歌和定調，等離線準備完成
async function firstVisit(t) {
  const page = await t.ctx.newPage();
  await page.goto(t.site.url);
  await seed(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller && /已準備好/.test(document.querySelector('#offlineState').textContent),
    null, { timeout: 8000 }).catch(() => { throw new Error('離線功能沒有準備好'); });
  return page;
}
async function reopen(t, page) {
  if (page) await page.close();
  const next = await t.ctx.newPage();
  await next.goto(t.site.url, { timeout: 10000 }).catch(e => { throw new Error('打不開：' + e.message.split('\n')[0]); });
  return next;
}
async function goOffline(t) { await t.site.stop(); await t.ctx.setOffline(true); }
const NEW_TITLE = '<title>新版</title>';
const publish = t => { t.site.files['index.html'] = t.site.read('index.html').replace(/<title>.*?<\/title>/, NEW_TITLE).replace('(() => {\n  // ---------- 資料', '(() => { // 新版\n  // ---------- 資料'); };
const comeBack = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

// 吹兩個音以上，暫停，再跳過一個音
async function halfway(t) {
  const page = await reopen(t, await firstVisit(t));
  await page.click('#startBtn');
  await page.waitForFunction(() => document.querySelectorAll('.tk.done').length >= 2, null, { timeout: 10000 });
  await page.click('#startBtn');
  await page.click('#skipBtn');
  return page;
}
// 假裝又過了一分鐘沒按畫面
const later = page => page.evaluate(() => { const before = Date.now; Date.now = () => before() + 60000; });
// 畫面上看到的，加上手機裡存的每一項
const state = page => page.evaluate(() => {
  const text = id => document.getElementById(id).textContent;
  return { 歌名: text('songTitle'), 吹到第幾個音: document.querySelectorAll('.tk.done').length, 下一個音: text('tNum'), 定調: text('keyChip'),
    靈敏度: document.getElementById('sens').value, ...localStorage };
});
async function staysOld(page, why) {
  await comeBack(page);
  await page.waitForTimeout(1500);
  check(await page.title() !== '新版', why + '，卻重新載入了');
}

// ---------- 測試項目 ----------
const TESTS = {
  '離線重開，歌和定調都在，吹完整首': async t => {
    let page = await firstVisit(t);
    await goOffline(t);
    page = await reopen(t, page);
    equal(await title(page), '阿公的歌', '歌名');
    equal(await page.textContent('#keyChip'), '1 = D', '定調');
    await page.click('#startBtn');
    await page.waitForFunction(() => document.querySelector('#message').textContent === '吹完了！按「從頭」再來一次', null, { timeout: 40000 })
      .catch(async () => { throw new Error('沒吹完，停在第 ' + await page.locator('.tk.done').count() + ' 個音'); });
    equal(await page.locator('.tk.done').count(), NOTES.length, '吹完的音數');
    await checkSaved(page);
    if (t.shot) await page.screenshot({ path: t.shot });
  },
  '離線重開後能匯入 .mxl 並存檔': async t => {
    let page = await firstVisit(t);
    await goOffline(t);
    page = await reopen(t, page);
    await page.click('#openSettings');
    await page.click('#newSongBtn');
    await page.setInputFiles('#edFile', path.join(FIXTURES, 'fixture.mxl'));
    await page.waitForFunction(() => !/^(|讀取中…)$/.test(document.querySelector('#edMsg').textContent));
    check(/已轉出 \d+ 個音/.test(await page.textContent('#edMsg')), '匯入失敗：' + await page.textContent('#edMsg'));
    const fromMxl = await page.inputValue('#edText');
    await page.setInputFiles('#edFile', path.join(FIXTURES, 'fixture.musicxml'));
    await page.waitForFunction(() => /已轉出/.test(document.querySelector('#edMsg').textContent));
    equal(fromMxl, await page.inputValue('#edText'), '.mxl 和 .musicxml 轉出的簡譜');
    await page.click('#saveSongBtn');
    page = await reopen(t, page);
    equal(await title(page), '歡樂頌測試', '存檔後重開的歌名');
  },
  '離線時字型也在，而且完全不連外部網站': async t => {
    let page = await firstVisit(t);
    await goOffline(t);
    page = await reopen(t, page);
    const fonts = await page.evaluate(async () => {
      const got = await Promise.all([500, 700, 900].map(w => document.fonts.load(w + ' 20px "Noto Sans TC"', '譜')));
      return got.map(f => f.length && f[0].status).join();
    }).catch(e => '載入失敗');
    equal(fonts, 'loaded,loaded,loaded', '字型');
    equal(t.external.join('\n'), '', '連到外部網站');
  },
  '更新後重開就是新版，歌和定調都在，離線也是新版': async t => {
    let page = await firstVisit(t);
    publish(t);
    page = await reopen(t, page);
    equal(await page.title(), '新版', '重開後的版本');
    await checkSaved(page);
    await goOffline(t);
    page = await reopen(t, page);
    equal(await page.title(), '新版', '離線重開的版本');
    await checkSaved(page);
  },
  '網路沒回應時 6 秒內開得起來，恢復後拿到新版': async t => {
    let page = await firstVisit(t);
    t.site.mode = 'hang';
    const start = Date.now();
    page = await reopen(t, page);
    equal(await title(page), '阿公的歌', '歌名');
    check(Date.now() - start < 6000, '太久才打開：' + (Date.now() - start) + ' 毫秒');
    t.site.recover();
    publish(t);
    page = await reopen(t, page);
    equal(await page.title(), '新版', '恢復後的版本');
  },
  '伺服器出錯時照樣開得起來': async t => {
    let page = await firstVisit(t);
    t.site.mode = 'error';
    page = await reopen(t, page);
    equal(await title(page), '阿公的歌', '歌名');
  },
  '新版缺檔案時留在完整的舊版': async t => {
    let page = await firstVisit(t);
    publish(t);
    t.site.files['index.html'] = t.site.files['index.html'].replace('vendor/jszip-3.10.1', 'vendor/jszip-9.9.9');
    page = await reopen(t, page);
    check(await page.evaluate(() => !!window.JSZip), '開到缺檔案的新版');
    await goOffline(t);
    page = await reopen(t, page);
    check(await page.evaluate(() => !!window.JSZip), '離線時開到缺檔案的新版');
  },
  '沒關掉 app，切回來會換成新版': async t => {
    const page = await firstVisit(t);
    publish(t);
    await comeBack(page);
    await page.waitForFunction(() => document.title === '新版', null, { timeout: 5000 }).catch(() => { throw new Error('切回來還是舊版'); });
    await checkSaved(page);
  },
  '吹到一半切回來會換新版，歌、位置、跳過的音、定調和靈敏度都不變': async t => {
    const page = await halfway(t);
    const before = await state(page);
    publish(t);
    await later(page);
    await comeBack(page);
    await page.waitForFunction(() => document.title === '新版', null, { timeout: 5000 }).catch(() => { throw new Error('切回來還是舊版'); });
    const after = await state(page);
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) equal(after[k], before[k], '換新版後的' + k);
    equal(await page.textContent('#startBtn'), '繼續練習', '按鈕');
    // 跳到最後，結尾報的個數要包含換版前跳過的
    const played = await page.locator('.tk.done').count() - 1;
    while (await page.isEnabled('#skipBtn')) await page.click('#skipBtn');
    equal(await page.textContent('#message'), '跳過 ' + (NOTES.length - played) + ' 個音，按「從頭」再來', '結尾訊息');
  },
  '進度存不下來時，吹到一半不換新版': async t => {
    const page = await halfway(t);                       // 到這裡都存得進去，手機裡留著比較舊的進度
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('滿了', 'QuotaExceededError'); }; });
    await page.click('#skipBtn');
    publish(t);
    await later(page);
    await staysOld(page, '進度存不下來');
  },
  '吹到一半時，剛按過畫面、開著設定、正在練習都不換新版': async t => {
    const page = await halfway(t);
    publish(t);
    await staysOld(page, '剛按過畫面');
    await page.click('#openSettings');
    await later(page);
    await staysOld(page, '開著設定');
    await page.click('#closeSettings');
    await page.click('#startBtn');
    await page.waitForFunction(() => document.querySelector('#startBtn').textContent === '暫停');
    await later(page);
    await staysOld(page, '正在練習');
    await page.click('#startBtn');
    await later(page);
    await comeBack(page);                                // 對照：三個原因都沒有了就會換
    await page.waitForFunction(() => document.title === '新版', null, { timeout: 5000 }).catch(() => { throw new Error('都停下來了還是舊版'); });
  },
  '不會清掉同網域其他專案的快取': async t => {
    const page = await t.ctx.newPage();
    await page.goto(t.site.url + 'manifest.json');
    await page.evaluate(async () => { await caches.open('other-project'); await caches.open('sax-practice-v0'); });
    await page.close();
    const app = await firstVisit(t);
    const names = await app.evaluate(async () => (await caches.keys()).sort().join());
    equal(names, 'other-project,sax-practice-v1', '快取');
  },
};
const T = Object.keys(TESTS);

// ---------- 故意改壞：[說明, 應該要失敗的測試, 應該看到的失敗原因, [檔案, 原本, 改成]...] ----------
const BREAKS = [
  ['不註冊離線功能', T[0], /離線功能沒有準備好/, ['index.html', "navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })", 'Promise.resolve()']],
  ['沒有把頁面存起來', T[0], /打不開/, ['sw.js', 'await cache.put(INDEX, res.clone())', 'await 0']],
  ['音高判斷改錯', T[0], /沒吹完/, ['index.html', 'const want = pcOf(tokens[noteIdx[pos]]);', 'const want = pcOf(tokens[noteIdx[pos]]) + 1;']],
  ['開啟時清掉存好的歌', T[0], /歌名/, ['index.html', "let songs = store.get('songs', null)", "if (navigator.serviceWorker.controller) localStorage.clear();\n  let songs = store.get('songs', null)"]],
  ['解壓縮工具改回外部網站', T[1], /匯入失敗/, ['index.html', 'src="vendor/jszip-3.10.1.min.js"', 'src="https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"']],
  ['字型改回外部網站', T[2], /外部網站/, ['index.html', '<style>', '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC"><style>']],
  ['少存一個字型', T[2], /字型/, ['sw.js', 'if (await cache.match(url)) continue;', "if (url.includes('-700')) continue;"]],
  ['永遠先用存好的舊版', T[3], /重開後的版本/, ['sw.js', 'if (!cached) return', 'if (cached) return cached;\n  if (!cached) return']],
  ['拿新版時沒有跳過瀏覽器快取', T[3], /重開後的版本/, ['sw.js', "{ cache: 'no-cache' }", '{}']],
  ['一直等網路，不設時限', T[4], /打不開/, ['sw.js', 'WAIT_MS = 3000', 'WAIT_MS = 3000000']],
  ['把伺服器的錯誤頁當成 app', T[5], /歌名|Timeout/, ['sw.js', 'if (!res.ok || res.redirected)', 'if (false)']],
  ['檔案沒存齊就換新版', T[6], /缺檔案的新版/, ['sw.js', 'const file = await fetchOk(url);', 'const file = await fetch(url);']],
  ['切回來不檢查新版', T[7], /還是舊版/, ['index.html', "document.addEventListener('visibilitychange', updateIfNew);", '']],
  ['吹到一半就不換新版（改動前的規則）', T[8], /還是舊版/, ['index.html', '(!midSong(pos) || allSaved())', '!midSong(pos)']],
  ['換新版後沒接回進度', T[8], /換新版後的吹到第幾個音/, ['index.html', '    restoreProgress();\n', '']],
  ['換新版後忘了跳過的音', T[8], /換新版後的sax.progress|結尾訊息/, ['index.html', 'if (Array.isArray(e.skipped))', 'if (false)']],
  ['換新版後忘了選哪首歌', T[8], /換新版後的歌名/, ['index.html', "let songId = store.get('songId', songs[0].id);", 'let songId = document.title === "新版" ? songs[0].id : store.get("songId", songs[0].id);']],
  ['換新版後忘了定調', T[8], /換新版後的定調/, ['index.html', "let doMidi = store.get('doMidi', null);", 'let doMidi = document.title === "新版" ? null : store.get("doMidi", null);']],
  ['換新版後忘了靈敏度', T[8], /換新版後的靈敏度/, ['index.html', "$('sens').value = sens;", "$('sens').value = document.title === '新版' ? 5 : sens;"]],
  ['進度存不下來也換', T[9], /進度存不下來/, ['index.html', '(!midSong(pos) || allSaved())', 'true']],
  ['只看有沒有存過進度，不看是不是最新的', T[9], /進度存不下來/, ['index.html', "same('progress', progress, {})", "store.get('progress', null) !== null"]],
  ['剛按過畫面也換', T[10], /剛按過畫面/, ['index.html', ' && Date.now() - lastTap > 30000', '']],
  ['開著設定也換', T[10], /開著設定/, ['index.html', "mode === 'idle' && $('settings').hidden", "mode === 'idle'"]],
  ['正在練習也換', T[10], /正在練習/, ['index.html', "return mode === 'idle' && $('settings').hidden", "return $('settings').hidden"]],
  ['清掉整個網域的快取', T[11], /快取/, ['sw.js', "name.startsWith('sax-practice-') && ", '']],
];

(async () => {
  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sax-')), 'tune.wav');
  writeWav(wav);
  // proxy 指到不存在的地方，外部網站一律連不到
  const browser = await chromium.launch({ proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' }, args: [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + wav,
  ] });
  // 回傳 null 表示通過，否則回傳失敗原因
  async function run(name, patches, shot) {
    // 離線的測試不准瀏覽器自己留檔，才知道是不是真的靠離線功能；更新的測試照 GitHub Pages 留 10 分鐘
    const site = await serve(patches, /^離線/.test(name) ? 'no-store' : 'max-age=600');
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
    const external = [];
    ctx.on('request', r => { if (/^https?:/.test(r.url()) && !r.url().startsWith(site.url)) external.push(r.url()); });
    try { await TESTS[name]({ site, ctx, external, shot }); return null; }
    catch (e) { return e.message.split('\n')[0]; }
    finally { await ctx.close(); await site.stop().catch(() => {}); }
  }

  // 一次跑 4 項，照順序印出來
  async function runAll(jobs) {
    const results = []; let next = 0;
    await Promise.all([0, 1, 2, 3].map(async () => { while (next < jobs.length) { const i = next++; results[i] = await jobs[i](); } }));
    return results;
  }

  let bad = 0;
  console.log('目前的程式（每項都要通過）');
  const now = await runAll(T.map(name => () => run(name, [], name === T[0] ? process.env.SHOT : null)));
  now.forEach((err, i) => {
    if (err) bad++;
    console.log((err ? '  ✗ ' : '  ✓ ') + T[i] + (err ? '\n      ' + err : ''));
  });
  if (dirArg < 0) {
    console.log('故意改壞（對應的測試都要失敗，而且原因要對）');
    const broken = await runAll(BREAKS.map(([, name, , ...patches]) => () => run(name, patches)));
    broken.forEach((err, i) => {
      const ok = err && BREAKS[i][2].test(err);
      if (!ok) bad++;
      console.log((ok ? '  ✓ 抓到：' : '  ✗ 沒抓到：') + BREAKS[i][0] + (err ? '\n      ' + err : ''));
    });
  }
  await browser.close();
  console.log(bad ? bad + ' 項不對' : '全部符合預期');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
