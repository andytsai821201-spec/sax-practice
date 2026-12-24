// 證明 resume.test.js 抓得到錯：每次故意改壞一處，測試必須失敗。
// 執行：node test/resume.mutations.js
const fs = require('fs'), os = require('os'), path = require('path');
const { execFile } = require('child_process');

const src = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const MUTANTS = [
  ['打開時不讀進度', 'pos = savedPos(loadedId);', ''],
  ['進度沒存進手機', "store.set('progress', progress);", ';'],
  ['不核對譜有沒有改過', ' && e.played === playedNotes(e.pos)', ''],
  ['核對時漏看轉調', "(t.shift ? 's' + t.shift : '')", "''"],
  ['核對時漏看高低八度', "(t.oct ? 'o' + t.oct : '')", "''"],
  ['沒檢查進度超出歌的長度', 'n > 0 && n < noteIdx.length;', 'n > 0;'],
  ['設定頁吹到的音也算', "if ($('practice').hidden) return;", ''],
  ['所有歌共用一個進度', 'progress[loadedId] = { pos, played: playedNotes(pos) };', 'for (const x of songs) progress[x.id] = { pos, played: playedNotes(pos) };'],
  ['刪掉的歌留下進度', 'if (!songs.some(x => x.id === id)) delete progress[id];', ';'],
  ['從頭或吹完後舊進度還在', 'else delete progress[loadedId];', ''],
  ['存進度時洗掉已存的歌', "store.set('progress', progress);", "store.set('songs', progress);"],
  ['壞掉的進度資料沒擋', 'return isObj(e) && midSong', 'return midSong'],
  ['按鈕不寫「繼續練習」', "midSong(pos) ? '繼續練習' : '開始練習'", "'開始練習'"],
  ['回來時沒有說明', "'按「繼續練習」接著吹'", "''"],
  ['鎖屏後沒有說明', "if (pos < noteIdx.length) say('暫停了", "if (false) say('暫停了"],
  ['鎖屏蓋掉吹完的訊息', "if (pos < noteIdx.length) say('暫停了", "if (true) say('暫停了"],
  ['鎖屏後聲音沒有恢復', "ctx.state !== 'running'", "ctx.state === 'suspended'"],
];

const run = (file) => new Promise(done =>
  execFile(process.execPath, [path.join(__dirname, 'resume.test.js'), file], (e, out) => done({ code: e ? e.code : 0, out })));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-mut-'));
  const results = [], todo = MUTANTS.entries();
  await Promise.all([1, 2, 3].map(async () => {    // 一次跑三個
    for (const [i, [name, from, to]] of todo) {
      if (src.split(from).length !== 2) { results[i] = { line: '無法套用  ' + name }; continue; }
      const file = path.join(dir, i + '.html');
      fs.writeFileSync(file, src.replace(from, () => to));
      const r = await run(file);
      const first = r.out.split('\n').find(l => l.startsWith('失敗'));
      const caught = r.code === 1 && !!first;
      results[i] = { caught, line: (caught ? '抓到    ' : '沒抓到  ') + name + (caught ? '\n          ' + first : '') };
    }
  }));
  fs.rmSync(dir, { recursive: true });
  for (const r of results) console.log(r.line);
  const n = results.filter(r => r.caught).length;
  console.log(`\n${n}/${MUTANTS.length} 個改壞的版本被抓到`);
  process.exit(n === MUTANTS.length ? 0 : 1);
})();
