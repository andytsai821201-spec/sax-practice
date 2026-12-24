// 音高偵測的自動測試。不需要安裝任何套件，Node 20 以上即可。
//   node test/pitch/run.mjs             量正確率；有「原本判對、現在判錯」的情況就失敗
//   node test/pitch/run.mjs --details   另外列出每一個判錯的情況
//   node test/pitch/run.mjs --self-test 故意把偵測程式改壞（只在記憶體裡），確認測試抓得到
//   node test/pitch/run.mjs --update    把現在的判錯清單存成新的基準（只有確定要接受時才用）
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { loadSource, play, boot } from './harness.mjs';
import { CASES, GROUPS, SAXES, readings, name } from './cases.mjs';

const BASE = new URL('./known-wrong.json', import.meta.url);

const BREAKS = [
  ['音高算低一個半音', '69 + 12 * Math.log2(f / 440)', '68 + 12 * Math.log2(f / 440)'],
  ['音高門檻太嚴', 'cm[tau] < 0.15', 'cm[tau] < 0.0005'],
  ['音高門檻太鬆', 'cm[tau] < 0.15', 'cm[tau] < 0.6'],
  ['高音聽不到', 'sr / 1400', 'sr / 700'],
  ['低音聽不到', 'sr / 70)', 'sr / 200)'],
  ['音量門檻太高', '0.05 * Math.pow', '2 * Math.pow'],
  ['音量門檻太低，沒吹也有反應', 'if (rms < rmsThreshold())', 'if (rms < 0)'],
  ['不必等音穩定', 'stableCount >= 3', 'stableCount >= 1'],
  ['同音不必斷開', 'if (got === want && (armed ||', 'if (got === want && (true ||'],
  ['斷音後不重新計算', 'if (why) armed = true;', ''],
  ['差半音也算對', 'if (got === want && (', 'if (Math.abs(got - want) <= 1 && ('],
  ['換音也要先斷開（原本的卡住）', '(armed || Math.abs(fromHeld(midi)) > 0.7)', 'armed'],
  ['音量掉下去就算斷開，不等重新起音（原本的多算）', ' && v.now > h.low * 2 && v.now > h.peak * 0.3', ''],
  ['慢慢變大聲也當成重新起音', 'h.low * Math.pow(2, dt / 150)', 'h.low || Infinity'],
  ['圓滑換到高八度不算換音', "h.away >= 80 ? 'moved' : null", 'null'],
  ['起音冒高八度就多算', 't - h.at < 150', 'false'],
  ['重新起音後沿用上一個音的讀數', "if (why === 'attack') { stableCount = 0; lastR = null; }", ''],
];

// 由編號算出固定的 0～1：每題的畫面更新時間點都不同，但每次執行都一樣
const phaseOf = id => [...id].reduce((h, c) => Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0, 2166136261) / 4294967296;

// 判對＝前進的格數對；標了 timed 的，還要每一格都落在那個音自己的時間裡
async function judge(src, i) {
  const c = CASES[i], audio = c.audio();
  const r = await play(src, { song: c.song, doMidi: c.doMidi, audio, fps: c.fps, phase: phaseOf(c.id) });
  const on = audio.onsets;
  const late = c.timed ? r.steps.findIndex((t, k) => t < (on[k] ?? Infinity) || t >= (on[k + 1] ?? Infinity)) : -1;
  const onTime = c.timed ? on.filter((t, k) => r.steps[k] >= t && r.steps[k] < (on[k + 1] ?? Infinity)).length : 0;
  return { i, ...r, onTime, firstOff: late, ok: r.pos === c.expected && late < 0 };
}

async function runSlice(src, from, step) {
  const res = [];
  for (let i = from; i < CASES.length; i += step) {
    res.push(await judge(src, i));
  }
  return res;
}

// 找到第一個「原本判對、現在判錯」的情況就停（用在 --self-test）
async function hunt(src, base) {
  const known = new Set(base);
  const order = CASES.map((_, i) => i * 7919 % CASES.length);   // 7919 是質數：打散順序，每題仍各跑一次
  for (const i of order) {
    const r = await judge(src, i);
    if (!r.ok && !known.has(CASES[i].id)) return `${CASES[i].id}：應前進 ${CASES[i].expected}，實際 ${r.pos}`;
  }
  return wrongIds([], readAll(src)).find(x => !known.has(x)) ?? null;
}

const cores = Math.max(1, Math.min(8, availableParallelism()));
const inWorker = data => new Promise((ok, no) => {
  const w = new Worker(new URL(import.meta.url), { workerData: data });
  w.once('message', ok); w.once('error', no);
});

async function runAll(src) {
  const parts = await Promise.all(Array.from({ length: cores }, (_, k) => inWorker({ src, from: k, step: cores })));
  const res = [];
  for (const r of parts.flat()) res[r.i] = r;
  return CASES.map((c, i) => ({ ...c, ...res[i] }));
}

function readAll(src) {
  const { detect } = boot(src).probe;
  return [...readings()].map(r => {
    const { f } = detect(r.x, r.sr);
    const got = f > 0 ? Math.round(69 + 12 * Math.log2(f / 440)) : null;
    return { ...r, got, kind: got === r.m ? 'ok' : got === null ? '沒讀到' : (got - r.m) % 12 === 0 ? '差八度' : '讀成別的音' };
  });
}

const pct = (a, b) => (100 * a / b).toFixed(1) + '%';
const tally = (rows, key) => {
  const m = new Map();
  for (const r of rows) { const k = key(r); const t = m.get(k) || { n: 0, ok: 0, few: 0, many: 0, off: 0 }; t.n++; t.ok += r.ok; t.few += r.pos < r.expected; t.many += r.pos > r.expected; t.off += !r.ok && r.pos === r.expected; m.set(k, t); }
  return m;
};
const line = (k, t) => `${pct(t.ok, t.n).padStart(6)}  ${String(t.ok).padStart(4)}/${String(t.n).padEnd(4)} ${k}` +
  (t.ok < t.n ? `　（少算 ${t.few}、多算 ${t.many}、時機錯 ${t.off}）` : '');

function report(rows, reads, details) {
  console.log('== 跟吹判定：各類正確率 ==');
  for (const [k, t] of tally(rows, r => GROUPS[r.group])) console.log(line(k, t));
  console.log(line('全部', [...tally(rows, () => '').values()][0]));
  console.log('（「全部」取決於各類出了幾題，不代表平常練習的正確率）');
  console.log('\n== 各薩克斯風音域（穩定單音） ==');
  for (const [k, [lo, hi]] of Object.entries(SAXES))
    console.log(line(`${k} ${name(lo)}～${name(hi)}`, [...tally(rows.filter(r => r.group === 'range' && r.m >= lo && r.m <= hi), () => '').values()][0]));
  console.log('\n== 條件比較 ==');
  for (const [k, t] of tally(rows.filter(r => r.place), r => GROUPS[r.group] + '｜' + r.place)) console.log(line(k, t));
  for (const [k, t] of tally(rows.filter(r => r.fps), r => GROUPS[r.group] + `｜每秒判讀 ${r.fps} 次`)) console.log(line(k, t));
  console.log('\n== 整首歌：每個音是不是在吹到它的時候才前進 ==');
  for (const r of rows.filter(r => r.group === 'song')) console.log(`${pct(r.onTime, r.expected).padStart(6)}  ${r.onTime}/${r.expected} ${r.sub} ${r.id.split('/')[2]}` + (r.pos < r.expected ? `（停在第 ${r.pos} 個音之後）` : ''));
  console.log('\n== 細項 ==');
  for (const [k, t] of tally(rows, r => GROUPS[r.group] + '｜' + r.sub)) console.log(line(k, t));
  console.log('\n== 單次判讀（detect 讀一次） ==');
  const bad = reads.filter(r => r.kind !== 'ok');
  console.log(`${pct(reads.length - bad.length, reads.length)}  ${reads.length - bad.length}/${reads.length}`);
  for (const k of ['沒讀到', '差八度', '讀成別的音']) {
    const b = bad.filter(r => r.kind === k);
    if (b.length) console.log(`  ${k} ${b.length} 次：${[...new Set(b.map(r => name(r.m) + ' ' + r.timbre))].join('、')}`);
  }
  if (details) {
    console.log('\n== 判錯的情況 ==');
    for (const r of rows) if (!r.ok) console.log(`${r.id}：應前進 ${r.expected}，實際 ${r.pos}` + (r.firstOff >= 0 ? `，第 ${r.firstOff + 1} 格的時機不對` : '') + (r.steps.length ? `（在 ${r.steps.join('、')} 秒）` : ''));
  }
}

const wrongIds = (rows, reads) => [
  ...rows.filter(r => !r.ok).map(r => r.id),
  ...new Set(reads.filter(r => r.kind !== 'ok').map(r => `reading/${name(r.m)} ${r.timbre} ${r.sr}`)),
];

async function main() {
  const src = loadSource();
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    const base = new Set(JSON.parse(readFileSync(BASE, 'utf8')));
    const jobs = BREAKS.map(([label, a, b]) => {
      if (src.split(a).length !== 2) throw new Error(`「${label}」要改的那行在 index.html 裡找不到或不唯一，請更新 BREAKS`);
      return { label, src: src.replace(a, () => b) };
    });
    let missed = 0;
    const take = async () => {
      for (let j; (j = jobs.shift());) {
        const hit = await inWorker({ hunt: true, src: j.src, base: [...base] });
        if (!hit) missed++;
        console.log(hit ? `抓到   ${j.label}：${hit}` : `沒抓到 ${j.label}`);
      }
    };
    await Promise.all(Array.from({ length: cores }, take));
    console.log(missed ? `\n失敗：有 ${missed} 種改壞沒被抓到` : `\n通過：${BREAKS.length} 種改壞全部抓到`);
    process.exitCode = missed ? 1 : 0;
    return;
  }
  const rows = await runAll(src), reads = readAll(src);
  report(rows, reads, args.includes('--details'));
  const wrong = wrongIds(rows, reads);
  if (args.includes('--update')) {
    writeFileSync(BASE, JSON.stringify(wrong, null, 1) + '\n');
    console.log(`\n已更新基準：${wrong.length} 個已知判錯`);
    return;
  }
  const base = new Set(JSON.parse(readFileSync(BASE, 'utf8')));
  const now = new Set(wrong);
  const worse = wrong.filter(x => !base.has(x)), better = [...base].filter(x => !now.has(x));
  if (better.length) console.log(`\n比基準進步 ${better.length} 個。確認後可用 --update 更新基準。`);
  if (worse.length) {
    console.log(`\n失敗：${worse.length} 個原本判對的情況現在判錯`);
    for (const x of worse.slice(0, 20)) console.log('  ' + x);
    process.exitCode = 1;
  } else console.log(`\n通過：沒有比基準差（基準有 ${base.size} 個已知判錯）`);
}

if (isMainThread) await main();
else parentPort.postMessage(await (workerData.hunt ? hunt(workerData.src, workerData.base) : runSlice(workerData.src, workerData.from, workerData.step)));
