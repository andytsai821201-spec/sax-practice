// 用真的 Chromium 和模擬麥克風驗證跟吹：聲音做成 WAV，交給瀏覽器當作麥克風收到的聲音，
// 從 getUserMedia、AudioContext 到畫面更新都是真的，照真實時間播。
// 執行：node test/follow.test.mjs [要測的 html，預設 index.html]（需要 playwright 和它的 chromium，約 1 分鐘）
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { phrase, ringing, room } from './pitch/synth.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const html = path.resolve(process.argv[2] || new URL('../index.html', import.meta.url).pathname);
const SR = 48000, DO = 60, SEMI = [0, 2, 4, 5, 7, 9, 11];
const notes = (song, dur, gap) => song.split(' ').filter(t => t !== '|').reduce((a, t) => {
  if (t === '-') a.at(-1).n++; else a.push({ m: DO + SEMI[t - 1], n: 1 });
  return a;
}, []).map(b => ({ m: b.m, dur: (dur + gap) * b.n - gap, gap }));
// 內建的兩首歌直接從 app 裡讀，和使用者看到的一樣
const demo = title => readFileSync(html, 'utf8').match(new RegExp(`title: '${title}', text: '([^']+)'`))[1].replaceAll('\\n', ' ');

const one = (release, echo) => ({ song: '1 1 1 1', expected: 1, audio: () => { const x = phrase([{ m: DO, dur: 1.2 }], { release, tail: 1 }); return echo ? room(x) : x; } });
const CASES = {
  '吹 1 個長音，尾音 0.05 秒': one(0.05),
  '吹 1 個長音，尾音 0.2 秒': one(0.2),
  '吹 1 個長音，尾音 0.4 秒': one(0.4),
  '吹 1 個長音，尾音 0.4 秒，房間回音': one(0.4, true),
  '吹 4 個同音，中間停 0.2 秒': { song: '1 1 1 1 1 1 1 1', expected: 4, audio: () => phrase(Array(4).fill({ m: DO, dur: 0.5, gap: 0.2 }), { tail: 1 }) },
  '吹 1 個長音，尾音指數衰減': { song: '1 1 1 1', expected: 1, audio: () => ringing([{ m: DO, dur: 1.2 }]) },
  '吹 4 個同音，中間停 0.2 秒，尾音指數衰減': { song: '1 1 1 1 1 1 1 1', expected: 4, audio: () => ringing(Array(4).fill({ m: DO, dur: 0.5, gap: 0.2 })) },
  'Do Re Mi 一口氣連著吹，圓潤音色': { song: '1 2 3', expected: 3, audio: () => phrase([0, 2, 4].map(s => ({ m: DO + s, dur: 0.5 })), { timbre: '圓潤', tail: 1 }) },
  'Do Re Mi 一口氣連著吹，滑 0.08 秒': { song: '1 2 3', expected: 3, audio: () => phrase([0, 2, 4].map(s => ({ m: DO + s, dur: 0.5, glide: 0.08 })), { tail: 1 }) },
  'Do Re Mi 一口氣連著吹，明亮音色': { song: '1 2 3', expected: 3, audio: () => phrase([0, 2, 4].map(s => ({ m: DO + s, dur: 0.5 })), { tail: 1 }) },
  'Do Re Do Re 一口氣連著吹': { song: '1 2 1 2', expected: 4, audio: () => phrase([0, 2, 0, 2].map(s => ({ m: DO + s, dur: 0.5 })), { tail: 1 }) },
};
for (const title of ['小星星', '歡樂頌']) for (const echo of [false, true]) {
  const song = demo(title), n = notes(song, 0.35, 0.12);
  CASES[`${title}整首${echo ? '，房間回音' : ''}`] = { song, expected: n.length, audio: () => { const x = phrase(n, { tail: 1 }); return echo ? room(x) : x; } };
}

function wav(x) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2));
  return b;
}

const dir = mkdtempSync(path.join(os.tmpdir(), 'sax-mic-'));
const server = http.createServer((q, s) => {
  if (q.url !== '/') { s.statusCode = 404; return s.end(); }
  s.setHeader('content-type', 'text/html; charset=utf-8'); s.end(readFileSync(html));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}/`;

async function run(name, i) {
  const c = CASES[name], lead = 1, audio = c.audio();
  const padded = new Float32Array(audio.length + lead * SR); padded.set(audio, lead * SR);   // 開頭留 1 秒安靜，等 app 準備好
  const file = path.join(dir, i + '.wav'); writeFileSync(file, wav(padded));
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}%noloop`, '--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
    await page.addInitScript(({ song, DO }) => {
      const put = (k, v) => localStorage.setItem('sax.' + k, JSON.stringify(v));
      put('songs', [{ id: 't', title: '測試', text: song }]); put('songId', 't'); put('doMidi', DO);
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async o => {       // 原封不動交給 app，另外接一條線記下第一個音何時響起
        const s = await real(o), ac = new AudioContext(), an = ac.createAnalyser(), b = new Float32Array(256);
        an.fftSize = 256; ac.createMediaStreamSource(s).connect(an);
        const id = setInterval(() => { an.getFloatTimeDomainData(b); if (b.some(v => Math.abs(v) > 0.01)) { window.t0 = performance.now(); clearInterval(id); } }, 4);
        return s;
      };
      window.steps = [];
    }, { song: c.song, DO });
    await page.goto(base);
    await page.evaluate(() => {
      const done = () => document.querySelectorAll('.tk.note.done').length;
      let last = 0;
      new MutationObserver(() => { const n = done(); if (n !== last) { last = n; window.steps.push({ n, t: performance.now() }); } })
        .observe(document.getElementById('score'), { subtree: true, attributes: true });
    });
    await page.click('#startBtn');
    await page.waitForFunction(() => window.t0, null, { timeout: 10000 });
    await page.waitForTimeout((audio.length / SR) * 1000 + 300);
    const { t0, steps } = await page.evaluate(() => ({ t0, steps }));
    const on = audio.onsets, t = steps.map(s => (s.t - t0) / 1000 + on[0]);
    const pos = steps.at(-1)?.n ?? 0;
    // 每一格都要在那個音自己的時間裡前進（量時間的誤差約 0.03 秒）
    const inTime = on.filter((o, k) => t[k] >= o - 0.03 && t[k] < (on[k + 1] ?? Infinity) + 0.03).length;
    const ok = pos === c.expected && steps.length === c.expected && inTime === c.expected;
    return { ok, text: `${ok ? '通過' : '失敗'}  ${name}：應前進 ${c.expected} 格，實際 ${pos} 格，時機正確 ${inTime}/${c.expected}` };
  } finally { await browser.close(); }
}

const names = Object.keys(CASES), out = [];
let next = 0;
await Promise.all([0, 1, 2].map(async () => {                 // 同時開 3 個瀏覽器；再多會搶不到 CPU，時間量不準
  while (next < names.length) { const i = next++; out[i] = await run(names[i], i); }
}));
server.close(); rmSync(dir, { recursive: true });
for (const r of out) console.log(r.text);
const bad = out.filter(r => !r.ok).length;
console.log(`\n${out.length - bad} 項通過，${bad} 項失敗`);
process.exit(bad ? 1 : 0);
