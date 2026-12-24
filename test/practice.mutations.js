// 證明 practice.test.js 抓得到錯：每次故意改壞一處，測試必須失敗。
// 執行：node test/practice.mutations.js
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const src = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const MUTANTS = [
  ['跳過按了沒反應', "skipped.add(pos);\n    pos++;", 'skipped.add(pos);'],
  ['一次跳兩個', "skipped.add(pos);\n    pos++;", 'skipped.add(pos);\n    pos += 2;'],
  ['還在吹的音被當成下一個音', 'armed = !(next && ', 'armed = !(false && '],
  ['跳過最後一個音沒有結尾訊息', "if (pos >= noteIdx.length) sayFinished();\n    else say('跳過了 '", "if (pos >= noteIdx.length) say('');\n    else say('跳過了 '"],
  ['結尾時跳過沒停用', "$('skipBtn').disabled = done;", ''],
  ['從頭之後沒清掉跳過紀錄', "pos = 0; skipped.clear();", 'pos = 0;'],
  ['定調時也能跳過', "if (mode === 'calib') { say(", "if (false) { say("],
  ['跳過時洗掉已存的歌', "skipped.add(pos);\n", "skipped.add(pos); store.set('songs', []);\n"],
  ['畫面高度沒限制，按鈕掉到畫面外', '#practice .actions { position: sticky; bottom: 0;', '#practice { height: auto !important; } #practice .actions {'],
  ['簡譜不會縮，擠掉訊息', '#practice .score { flex: 0 1 auto;', '#practice .score { flex: 0 0 auto;'],
  ['升降記號跑出卡片', '.big-note .num .acc { position: static; line-height: 1.4; }', ''],
  ['把按鈕縮小來塞進畫面', '.actions .secondary { padding: 0;', '.actions .secondary { padding: 0; min-height: 44px;'],
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sax-mut-'));
let missed = 0;
for (const [name, from, to] of MUTANTS) {
  if (src.split(from).length !== 2) { console.log(`無法套用  ${name}`); missed++; continue; }
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, src.replace(from, () => to));
  const r = spawnSync(process.execPath, [path.join(__dirname, 'practice.test.js'), file], { encoding: 'utf8' });
  const lines = r.stdout.split('\n').filter(l => l.startsWith('失敗'));
  const caught = r.status === 1 && lines.length > 0;
  if (!caught) missed++;
  console.log(`${caught ? '抓到  ' : '沒抓到'}  ${name}${caught ? '\n          ' + lines[0] : ''}`);
}
fs.rmSync(dir, { recursive: true });
console.log(`\n${MUTANTS.length - missed}/${MUTANTS.length} 個改壞的版本被抓到`);
process.exit(missed ? 1 : 0);
