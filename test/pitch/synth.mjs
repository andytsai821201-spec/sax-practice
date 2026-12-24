// 合成音。亂數固定種子，每次產生的聲音都一樣。
export const LEVEL = 0.08;                           // 吹奏音量（RMS）

// 三種音色的泛音強度
export const TIMBRES = {
  圓潤: k => 1 / (k * k),
  明亮: k => 1 / k,
  基音弱: k => (k === 1 ? 0.25 : 1 / (k - 1)),        // 手機收低音時常見：第二泛音比基音大
};

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const hz = m => 440 * 2 ** ((m - 69) / 12);

function curve(pts) {                                // 折線：[[秒, 值], ...]
  let i = 0;
  return t => {
    while (i < pts.length - 1 && pts[i + 1][0] <= t) i++;
    const [t0, v0] = pts[i], n = pts[i + 1];
    if (!n || t <= t0) return v0;
    return v0 + (n[1] - v0) * (t - t0) / (n[0] - t0);
  };
}

export function tone({ pitch, amp, len, sr = 48000, timbre = '明亮', vibrato = 0, phase = 0 }) {
  const out = new Float32Array(Math.round(len * sr)), p = curve(pitch), a = curve(amp);
  const top = hz(Math.max(...pitch.map(x => x[1])) + vibrato / 100);
  const K = Math.max(1, Math.min(16, Math.floor(sr * 0.45 / top)));
  const w = Array.from({ length: K }, (_, i) => TIMBRES[timbre](i + 1));
  const norm = Math.sqrt(2 / w.reduce((s, x) => s + x * x, 0));
  let ph = phase;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    ph += 2 * Math.PI * hz(p(t) + vibrato / 100 * Math.sin(2 * Math.PI * 5 * t)) / sr;
    const g = a(t);
    if (!g) continue;
    let s = 0;
    for (let k = 0; k < K; k++) s += w[k] * Math.sin((k + 1) * ph + k * k * 0.7);
    out[i] = s * norm * g * LEVEL;
  }
  return out;
}

// 一串音。每個音：m 音高、dur 秒、gap 後面停多久；gap 為 0 時可用 glide（滑到下一音的秒數）或 dip（音量降到幾成）
// opt.release：最後收音要幾秒；opt.cut：在最後一個音還沒收之前就結束錄音
// 回傳的聲音帶有 onsets（每個音開始的秒數）
export function phrase(notes, opt = {}) {
  const pitch = [], amp = [[0, 0]], onsets = [], release = opt.release ?? 0.025;
  let t = opt.lead ?? 0.1;
  const legatoIn = i => i > 0 && !notes[i - 1].gap;
  notes.forEach((n, i) => {
    const end = t + n.dur;
    onsets.push(legatoIn(i) ? pitch.at(-1)[0] : t);     // 沒斷開的音，從上一個音結束（開始滑）就算這個音的時間
    pitch.push([t, n.m], [end, n.m]);
    if (!legatoIn(i)) amp.push([t, 0], [t + 0.015, 1]);
    const next = notes[i + 1];
    if (n.gap || !next) {
      amp.push([end, 1], [end + (next ? Math.min(n.gap, 0.025) : release), 0]);
      t = end + (n.gap || 0);
    } else if (n.dip !== undefined) {
      amp.push([end, 1], [end + 0.02, n.dip], [end + 0.04, 1]);
      t = end + 0.04;
    } else t = end + (n.glide || 0.0001);
  });
  const x = tone({ ...opt, pitch, amp, len: opt.cut ? t - 0.02 : t + release + (opt.tail ?? 0.2) });
  x.onsets = onsets;
  return x;
}

// 像真的樂器那樣收音：每個音停下後照指數衰減，和下一個音疊在一起。tau：音量降到 37% 要幾秒
export function ringing(notes, { tau = 0.05, tail = 1, lead = 0.1, sr = 48000, timbre } = {}) {
  let t = lead;
  const spans = notes.map(n => { const s = { m: n.m, on: t, off: t + n.dur }; t = s.off + (n.gap || 0); return s; });
  const len = t + tail, out = new Float32Array(Math.round(len * sr));
  for (const { m, on, off } of spans) {
    const x = tone({ pitch: [[0, m]], amp: [[0, 1]], len, sr, timbre });
    for (let i = Math.round(on * sr); i < out.length; i++) {
      const s = i / sr;
      out[i] += x[i] * Math.min(1, (s - on) / 0.02) * (s > off ? Math.exp(-(s - off) / tau) : 1);
    }
  }
  out.onsets = spans.map(s => s.on);
  return out;
}

// 房間回音，比直接聲小約 10 dB。decay：殘響幾秒
export function room(x, sr = 48000, decay = 0.4) {
  const out = Float32Array.from(x);
  for (const d of [0.0297, 0.0371, 0.0411, 0.0437]) {
    const n = Math.round(d * sr), g = 10 ** (-3 * d / decay), y = new Float32Array(x.length);
    for (let i = n; i < x.length; i++) { y[i] = x[i - n] + g * y[i - n]; out[i] += 0.13 * y[i]; }
  }
  out.onsets = x.onsets;
  return out;
}

// 背景聲，回傳 RMS = 1 的一段
export function noise(kind, n, seed, sr = 48000) {
  const r = rng(seed), x = new Float32Array(n);
  if (kind === '電源哼聲') {                           // 台灣市電 60 Hz 與倍頻
    for (let i = 0; i < n; i++) for (let k = 1; k <= 5; k++) x[i] += Math.sin(2 * Math.PI * 60 * k * i / sr + k) / k;
  } else {
    const g = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    let lp = 0;
    for (let i = 0; i < n; i++) { const w = g(); lp += 0.05 * (w - lp); x[i] = kind === '低頻風扇聲' ? lp : w; }
  }
  const rms = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / n);
  return x.map(v => v / rms);
}

export function addNoise(x, kind, rms, seed) {
  const n = noise(kind, x.length, seed);
  return x.map((v, i) => v + n[i] * rms);
}
