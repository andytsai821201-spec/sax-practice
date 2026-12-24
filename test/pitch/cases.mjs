// 所有測試情況。每一個都有「懂音樂的人會怎麼判」的答案 expected。
import { phrase, room, addNoise, noise, tone, LEVEL, TIMBRES } from './synth.mjs';

// 四種薩克斯風的實際音高（MIDI 編號，69 = A4 = 440 Hz）
export const SAXES = { 上低音: [36, 69], 次中音: [44, 76], 中音: [49, 81], 高音: [56, 88] };
export const LOW = 36, HIGH = 88;
const NAMES = ['C', 'C#', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'A♭', 'A', 'B♭', 'B'];
export const name = m => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const DEG = ['1', '#1', '2', '#2', '3', '4', '#4', '5', '#5', '6', '#6', '7'];
const deg = s => DEG[((s % 12) + 12) % 12];

export const GROUPS = {
  range: '音域（穩定單音）', noise: '雜訊', detune: '走音', repeat: '連續同音', slide: '滑音與圓滑換音', song: '整首歌（內建兩首）',
};

function build() {
  const out = [];
  let seed = 1;
  const add = (group, sub, id, c) => out.push({ group, sub, id: `${group}/${sub}/${id}`, ...c });

  // ---- 音域：每個半音 × 三種音色；該過的要過，差半音的不能過 ----
  for (let m = LOW; m <= HIGH; m++) for (const timbre of Object.keys(TIMBRES)) {
    const audio = () => phrase([{ m, dur: 0.5 }], { timbre });
    add('range', '吹對要過', `${name(m)} ${timbre}`, { m, song: '1', doMidi: m, expected: 1, audio });
    add('range', '吹低半音不能過', `${name(m)} ${timbre}`, { m, song: '1', doMidi: m + 1, expected: 0, audio });
    add('range', '吹高半音不能過', `${name(m)} ${timbre}`, { m, song: '1', doMidi: m - 1, expected: 0, audio });
  }

  // ---- 雜訊：譜是「1 1」，吹著一個 1.2 秒長音（還沒收音），應該剛好前進一格 ----
  const KINDS = ['白噪音', '低頻風扇聲', '電源哼聲'];
  for (const kind of KINDS) for (const snr of [30, 20, 15, 10, 5, 0]) for (const m of [44, 51, 58, 65, 72, 79, 86]) {
    const s = seed++;
    add('noise', `${kind} 訊噪比 ${snr} dB`, name(m), {
      song: '1 1', doMidi: m, expected: 1,
      audio: () => addNoise(phrase([{ m, dur: 1.2 }], { cut: true }), kind, LEVEL * 10 ** (-snr / 20), s),
    });
  }
  // 沒有吹，只有背景聲：12 個目標音都不能自己前進
  for (const kind of KINDS) for (const rms of [0.01, 0.04]) for (let pc = 0; pc < 12; pc++) {
    const s = seed++;
    add('noise', `沒吹、只有${kind}`, `音量 ${rms} 目標 ${NAMES[pc]}`, {
      song: '1', doMidi: 60 + pc, expected: 0, audio: () => noise(kind, 48000 * 1.5, s).map(v => v * rms),
    });
  }

  // 遠處很小聲的樂音（比吹奏小約 29 dB，低於預設靈敏度的門檻），不能當成自己吹的
  for (const m of [44, 55, 66, 77, 88])
    add('noise', '沒吹、遠處有微弱樂音', name(m), {
      song: '1', doMidi: m, expected: 0, audio: () => phrase([{ m, dur: 1 }]).map(v => v * 0.003 / LEVEL) });

  // ---- 走音 ----
  for (const m of [46, 56, 66, 76, 86]) {
    for (const c of [10, 20, 30, 40, 45]) for (const sg of [1, -1])
      add('detune', `單音偏 ${c} 音分，仍應算對`, `${name(m)} ${sg > 0 ? '偏高' : '偏低'}`, {
        song: '1', doMidi: m, expected: 1, audio: () => phrase([{ m: m + sg * c / 100, dur: 0.5 }]) });
    for (const c of [60, 80]) for (const sg of [1, -1])
      add('detune', `單音偏 ${c} 音分，應算錯`, `${name(m)} ${sg > 0 ? '偏高' : '偏低'}`, {
        song: '1', doMidi: m, expected: 0, audio: () => phrase([{ m: m + sg * c / 100, dur: 0.5 }]) });
    for (const v of [20, 40, 60])
      add('detune', `抖音 ±${v} 音分`, name(m), {
        song: '1 1', doMidi: m, expected: 1, audio: () => phrase([{ m, dur: 1.2 }], { vibrato: v, cut: true }) });
  }
  // 整支樂器偏掉：先吹 Do 定調，再吹 1 2 3 5，每個音各有 ±10 音分的自然誤差
  for (const m of [50, 60, 70]) for (const off of [0, 20, 35, 45]) for (const sg of off ? [1, -1] : [1])
    add('detune', `定調後整支偏 ${off} 音分`, `Do=${name(m)} ${off ? (sg > 0 ? '偏高' : '偏低') : ''}`.trim(), {
      song: '1 2 3 5', doMidi: null, expected: 4,
      audio: () => {
        const o = sg * off / 100, n = (s, j) => ({ m: m + s + o + j / 100, dur: 0.4, gap: 0.15 });
        return phrase([{ m: m + o, dur: 0.8, gap: 0.3 }, n(0, 10), n(2, -10), n(4, 10), n(7, -10)]);
      } });

  // ---- 連續同音：譜上有 8 個同音，只吹 4 個：應該前進 4 格，而且每一格都在那個音響起之後才前進 ----
  const GAPS = [['停 200 毫秒', { gap: 0.2 }], ['停 120 毫秒', { gap: 0.12 }], ['停 80 毫秒', { gap: 0.08 }],
    ['停 50 毫秒', { gap: 0.05 }], ['停 30 毫秒', { gap: 0.03 }],
    ['沒停、音量降到 2 成', { dip: 0.2 }], ['沒停、音量降到 5 成', { dip: 0.5 }]];
  for (const [label, g] of GAPS) for (const m of [48, 55, 62, 69, 76, 83]) for (const place of ['無回音', '房間回音']) for (const fps of [60, 30])
    add('repeat', label, `${name(m)} ${place} 每秒${fps}次`, {
      song: '1 1 1 1 1 1 1 1', doMidi: m, expected: 4, fps, place, timed: true,
      audio: () => {
        const x = phrase([1, 2, 3, 4].map(() => ({ m, dur: 0.35, ...g })));
        return place === '房間回音' ? room(x) : x;
      } });
  // 吹一個長音再收掉，不能被當成好幾個
  for (const m of [48, 55, 62, 69, 76, 83]) for (const rel of [0.025, 0.08, 0.2]) for (const place of ['無回音', '房間回音'])
    add('repeat', `吹一個長音，收音 ${rel * 1000} 毫秒`, `${name(m)} ${place}`, {
      song: '1 1 1 1', doMidi: m, expected: 1, place,
      audio: () => {
        const x = phrase([{ m, dur: 1.2 }], { release: rel, tail: 0.5 });
        return place === '房間回音' ? room(x) : x;
      } });

  // ---- 滑音與圓滑換音：兩個音之間不斷氣 ----
  for (const glide of [0, 0.03, 0.06, 0.12, 0.2]) for (const iv of [1, 2, -2, 4, 7, -5, 12]) for (const m of [50, 60, 72]) for (const fps of [60, 30])
    add('slide', glide ? `換音，滑 ${glide * 1000} 毫秒` : '換音，直接接上', `${name(m)}→${name(m + iv)} 每秒${fps}次`, {
      song: `1 ${deg(iv)}${iv === 12 ? "'" : ''}`, doMidi: m, expected: 2, fps, timed: true,
      audio: () => phrase([{ m, dur: 0.4, glide }, { m: m + iv, dur: 0.4 }]) });
  for (const m of [50, 60, 72]) {
    for (const from of [1, 2]) for (const g of [0.08, 0.15])
      add('slide', '從下方滑進目標音', `${name(m)} 低 ${from} 半音 ${g * 1000} 毫秒`, {
        song: '1', doMidi: m, expected: 1, audio: () => phrase([{ m: m - from, dur: 0.02, glide: g }, { m, dur: 0.4 }]) });
    for (const g of [0.1, 0.2, 0.4, 0.8])
      add('slide', `路過目標音 ${g * 1000} 毫秒，不能算`, name(m), {
        song: '1', doMidi: m, expected: 0, audio: () => phrase([{ m: m - 3, dur: 0.3, glide: g }, { m: m + 3, dur: 0.3 }]) });
  }

  // ---- 整首歌：app 內建的小星星、歡樂頌，每拍 0.5 秒，每個音中間斷開 ----
  const SEMI = [0, 2, 4, 5, 7, 9, 11];
  const SONGS = {
    小星星: '1 1 5 5 6 6 5 - 4 4 3 3 2 2 1 - 5 5 4 4 3 3 2 - 5 5 4 4 3 3 2 - 1 1 5 5 6 6 5 - 4 4 3 3 2 2 1 -',
    歡樂頌: '3 3 4 5 5 4 3 2 1 1 2 3 3 - 2 2 3 3 4 5 5 4 3 2 1 1 2 3 2 - 1 1',
  };
  for (const [title, song] of Object.entries(SONGS)) for (const gap of [0.08, 0.15]) for (const place of ['無回音', '房間回音']) {
    const beats = song.split(' ').reduce((a, t) => { if (t === '-') a.at(-1).n++; else a.push({ d: +t, n: 1 }); return a; }, []);
    add('song', title, `每音停 ${gap * 1000} 毫秒 ${place}`, {
      song, doMidi: 60, expected: beats.length, place, timed: true,
      audio: () => {
        const x = phrase(beats.map(b => ({ m: 60 + SEMI[b.d - 1], dur: 0.5 * b.n - gap, gap })));
        return place === '房間回音' ? room(x) : x;
      } });
  }
  return out;
}
export const CASES = build();
if (new Set(CASES.map(c => c.id)).size !== CASES.length) throw new Error('測試編號重複');

// 單次判讀：不經過「連續 3 次相同」與斷音判斷，直接看 detect 一次讀出來的音
export function* readings() {
  for (let m = LOW; m <= HIGH; m++) for (const timbre of Object.keys(TIMBRES)) for (const sr of [44100, 48000]) for (const phase of [0, 2, 4])
    yield { m, timbre, sr, x: tone({ pitch: [[0, m]], amp: [[0, 1]], len: 2048 / sr + 1e-6, sr, timbre, phase }).subarray(0, 2048) };
}
