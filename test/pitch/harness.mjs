// 把 index.html 裡「原封不動」的程式放進模擬環境執行：假的畫面、假的時鐘、假的麥克風。
// 只在記憶體裡多接一條讀取用的線（目前位置、detect），不會改到檔案。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const FFT = 2048;
const HTML = new URL('../../index.html', import.meta.url);

export function loadSource() {
  const scripts = [...readFileSync(HTML, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const app = scripts.filter(s => s.includes('function detect('));
  if (app.length !== 1) throw new Error('index.html 裡找不到唯一一段音高偵測程式，測試需要更新');
  return app[0];
}

function withProbe(src) {
  const end = src.lastIndexOf('})();');
  if (end < 0) throw new Error('程式結尾的寫法變了，測試接不上');
  return src.slice(0, end) + ';globalThis.__probe = { detect, pos: () => pos, doMidi: () => doMidi, mode: () => mode };\n' + src.slice(end);
}

const compiled = new Map();
function compile(src) {
  if (!compiled.has(src)) compiled.set(src, new vm.Script(withProbe(src), { filename: 'index.html#app' }));
  return compiled.get(src);
}

function fakeElement() {
  return {
    style: {}, dataset: {}, className: '', textContent: '', innerHTML: '', value: '', hidden: false,
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {}, focus() {}, scrollIntoView() {},
  };
}

export function boot(src, { song = '1', doMidi = null, sr = 48000 } = {}) {
  const saved = new Map([
    ['sax.songs', JSON.stringify([{ id: 't', title: 't', text: song }])],
    ['sax.songId', '"t"'],
  ]);
  if (doMidi !== null) saved.set('sax.doMidi', JSON.stringify(doMidi));
  const els = new Map();
  const st = { audio: new Float32Array(0), now: 0, raf: null, sr };
  const analyser = {
    fftSize: FFT,
    getFloatTimeDomainData(out) {                    // 跟瀏覽器一樣：給「到現在為止」最後 2048 個取樣
      const end = Math.round(st.now * sr);
      for (let i = 0; i < out.length; i++) out[i] = st.audio[end - out.length + i] || 0;
    },
  };
  class AudioContext {
    state = 'running'; sampleRate = sr;
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return analyser; }
  }
  const stream = { getTracks: () => [] };
  const g = {
    console, AudioContext,
    localStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) },
    document: {
      hidden: false, addEventListener() {}, createElement: fakeElement,
      getElementById(id) { if (!els.has(id)) els.set(id, fakeElement()); return els.get(id); },
    },
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    performance: { now: () => st.now * 1000 },
    requestAnimationFrame(fn) { st.raf = fn; return 1; },
    cancelAnimationFrame() { st.raf = null; },
  };
  g.window = g;
  const c = vm.createContext(g);
  compile(src).runInContext(c);
  return { probe: g.__probe, els, st };
}

// phase（0～1）：聲音開始時，畫面更新剛好走到哪裡。真實情況是隨機的，結果會受影響
// 播一段聲音給 app 聽，回傳最後停在第幾個音、每次往前跳的時間、定到哪個 Do
export async function play(src, { song, doMidi, audio, sr = 48000, fps = 60, phase = 0 }) {
  const { probe, els, st } = boot(src, { song, doMidi, sr });
  st.audio = audio;
  els.get('startBtn').onclick();                     // 跟使用者一樣按「開始練習」
  for (let i = 0; i < 20 && !st.raf; i++) await null;
  if (!st.raf) throw new Error('按下開始後，偵測沒有跑起來');
  const steps = [];
  let last = 0;
  for (let k = 1; (k + phase) / fps <= audio.length / sr; k++) {
    st.now = (k + phase) / fps;
    const fn = st.raf; st.raf = null;
    fn();
    if (probe.pos() !== last) { last = probe.pos(); steps.push(+st.now.toFixed(3)); }
  }
  return { pos: last, steps, doMidi: probe.doMidi() };
}
