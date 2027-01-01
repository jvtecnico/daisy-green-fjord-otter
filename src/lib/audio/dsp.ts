export type PresetName = "pura" | "equilibrada" | "exhaustiva";

export type CleanReport = {
  preset: PresetName;
  declick: number[];
  linesCut: number;
  intactDeltaDb: number;
  guardBlends: number;
  lufsAfter: number | null;
  truePeakDbtp: number;
  sampleRate: number;
  channels: number;
  durationS: number;
};

export type AnalysisReport = {
  durationS: number;
  sampleRate: number;
  channels: number;
  peakDbfs: number;
  truePeakDbtp: number;
  lufs: number | null;
  dc: number[];
  clipped: number;
  correlation: number | null;
  dynamicRangeDb: number | null;
  bands: { name: string; db: number }[];
  noiseFloorDbfs: number;
  clicks: number;
  suspectLines: number;
  frequenciesHz: number[];
};

type Preset = {
  strength: number;
  bbCutDb: number;
  lineCutDb: number;
  promLow: number;
  promHigh: number;
  hotRatio: number;
  bbGate: number;
  stdLow: number;
  stdHigh: number;
};

const PRESETS: Record<PresetName, Preset> = {
  pura: { strength: 0.24, bbCutDb: 6, lineCutDb: 24, promLow: 6, promHigh: 2.8, hotRatio: 2.15, bbGate: 4, stdLow: 7, stdHigh: 10 },
  equilibrada: { strength: 0.4, bbCutDb: 10, lineCutDb: 36, promLow: 5, promHigh: 2.2, hotRatio: 1.8, bbGate: 6, stdLow: 9, stdHigh: 13 },
  exhaustiva: { strength: 0.62, bbCutDb: 14, lineCutDb: 42, promLow: 4.2, promHigh: 1.85, hotRatio: 1.55, bbGate: 9, stdLow: 12, stdHigh: 16 },
};

const db = (v: number) => 20 * Math.log10(Math.max(Math.abs(v), 1e-12));

function fft(re: Float64Array, im: Float64Array, invert = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = invert ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cRe = 1;
      let cIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const o = i + k + half;
        const vRe = re[o] * cRe - im[o] * cIm;
        const vIm = re[o] * cIm + im[o] * cRe;
        re[o] = re[i + k] - vRe;
        im[o] = im[i + k] - vIm;
        re[i + k] += vRe;
        im[i + k] += vIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
  if (invert) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] * (1 - (idx - lo)) + s[hi] * (idx - lo);
}

function median(values: ArrayLike<number>): number {
  const s = Array.from(values).sort((a, b) => a - b);
  if (!s.length) return 0;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function noiseFloor(mag: Float32Array[], frames: number): Float32Array {
  const bins = mag.length;
  const step = Math.max(1, Math.floor(frames / 2500));
  const raw = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    const bag: number[] = [];
    for (let t = 0; t < frames; t += step) bag.push(mag[k][t]);
    raw[k] = percentile(bag, 0.2);
  }
  const span = bins > 32 ? 11 : 5;
  const half = span >> 1;
  const dipped = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    let m = raw[k];
    const a = Math.max(0, k - half);
    const b = Math.min(bins - 1, k + half);
    for (let i = a; i <= b; i++) if (raw[i] < m) m = raw[i];
    dipped[k] = m;
  }
  const out = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    const a = dipped[Math.max(0, k - 1)];
    const c = dipped[k];
    const b = dipped[Math.min(bins - 1, k + 1)];
    out[k] = Math.max(1e-12, 0.25 * a + 0.5 * c + 0.25 * b);
  }
  return out;
}

export function autocorrPeak(seg: Float32Array, sr: number): number | null {
  const n = seg.length;
  let m = 1;
  while (m < n * 2) m <<= 1;
  const re = new Float64Array(m);
  const im = new Float64Array(m);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += seg[i];
  mean /= n;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    re[i] = seg[i] - mean;
    energy += re[i] * re[i];
  }
  if (energy < 1e-8) return null;
  fft(re, im, false);
  for (let i = 0; i < m; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i];
    im[i] = 0;
  }
  fft(re, im, true);
  const lo = Math.max(1, Math.floor(sr / 900));
  const hi = Math.min(n - 2, Math.floor(sr / 50));
  if (hi <= lo + 2) return null;
  let best = lo;
  for (let i = lo; i <= hi; i++) if (re[i] > re[best]) best = i;
  if (re[best] / Math.max(re[0], 1e-12) < 0.28) return null;
  return sr / best;
}

function f0Track(x: Float32Array, sr: number): number[] {
  const win = Math.min(x.length, Math.min(sr, 16384));
  const found: number[] = [];
  const starts = x.length <= win ? [0] : [0, Math.floor(x.length / 3), Math.floor((2 * x.length) / 3)];
  for (const start of starts) {
    const seg = x.subarray(start, Math.min(x.length, start + win));
    const f0 = autocorrPeak(seg, sr);
    if (!f0) continue;
    if (found.some((prev) => Math.abs(f0 - prev) / prev < 0.03)) continue;
    found.push(f0);
  }
  return found;
}

function snapF0(f0: number, freqs: Float64Array, med: Float32Array): number | null {
  let best = -1;
  let bestMag = 0;
  const lo = f0 * 0.94;
  const hi = f0 * 1.06;
  for (let k = 2; k < med.length - 2; k++) {
    if (freqs[k] < lo || freqs[k] > hi) continue;
    if (med[k] < med[k - 1] || med[k] < med[k + 1]) continue;
    if (med[k] > bestMag) {
      bestMag = med[k];
      best = k;
    }
  }
  if (best < 0 || bestMag <= 0) return null;
  return freqs[best];
}
function protectSet(freqs: Float64Array, medianMag: Float32Array, f0s: number[]): Set<number> {
  const snapped = f0s
    .map((f0) => snapF0(f0, freqs, medianMag))
    .filter((f0): f0 is number => f0 != null);
  const protectedBins = new Set<number>();
  const add = (f0: number) => {
    if (f0 < 48) return;
    for (let h = 1; h < 32; h++) {
      const freq = f0 * h;
      if (freq >= freqs[freqs.length - 1] * 0.98) break;
      let idx = 0;
      let best = Infinity;
      for (let i = 0; i < freqs.length; i++) {
        const d = Math.abs(freqs[i] - freq);
        if (d < best) {
          best = d;
          idx = i;
        }
      }
      const width = freq < 200 ? 3 : 2;
      for (let off = -width; off <= width; off++) {
        const row = idx + off;
        if (row >= 0 && row < freqs.length) protectedBins.add(row);
      }
    }
  };
  snapped.forEach(add);
  const lo = freqs.findIndex((f) => f >= 55);
  for (let k = Math.max(4, lo); k < medianMag.length - 6 && freqs[k] < 900; k++) {
    if (medianMag[k] < medianMag[k - 1] || medianMag[k] < medianMag[k + 1]) continue;
    const local: number[] = [];
    for (let i = Math.max(0, k - 8); i < k - 3; i++) local.push(medianMag[i]);
    for (let i = k + 4; i < Math.min(medianMag.length, k + 9); i++) local.push(medianMag[i]);
    if (local.length < 3 || medianMag[k] < median(local) * 2.4) continue;
    let idx2 = 0;
    let best = Infinity;
    for (let i = 0; i < freqs.length; i++) {
      const d = Math.abs(freqs[i] - freqs[k] * 2);
      if (d < best) {
        best = d;
        idx2 = i;
      }
    }
    if (medianMag[idx2] < medianMag[k] * 0.08) continue;
    add(freqs[k]);
  }
  return protectedBins;
}

function biquad(x: Float32Array, b0: number, b1: number, b2: number, a1: number, a2: number): void {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xn = x[i];
    const y = b0 * xn + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xn; y2 = y1; y1 = y;
    x[i] = y;
  }
}

function filtfilt(x: Float32Array, coeffs: { b0: number; b1: number; b2: number; a1: number; a2: number }): void {
  biquad(x, coeffs.b0, coeffs.b1, coeffs.b2, coeffs.a1, coeffs.a2);
  x.reverse();
  biquad(x, coeffs.b0, coeffs.b1, coeffs.b2, coeffs.a1, coeffs.a2);
  x.reverse();
}

function highpassCoeffs(fc: number, sr: number) {
  const k = Math.tan(Math.PI * fc / sr);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  return { b0: norm, b1: -2 * norm, b2: norm, a1: 2 * (k * k - 1) * norm, a2: (1 - Math.SQRT2 * k + k * k) * norm };
}

function peakingCoeffs(freq: number, q: number, gainDb: number, sr: number) {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * freq) / sr;
  const alpha = Math.sin(w0) / (2 * q);
  const cos = Math.cos(w0);
  const b0 = 1 + alpha * A;
  const b1 = -2 * cos;
  const b2 = 1 - alpha * A;
  const a0 = 1 + alpha / A;
  const a1 = -2 * cos;
  const a2 = 1 - alpha / A;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function declick(channels: Float32Array[], sr: number): number[] {
  return channels.map((x) => {
    const n = x.length;
    if (n < 64) return 0;
    const resid = new Float32Array(n);
    for (let i = 2; i < n - 2; i++) {
      const w = [x[i - 2], x[i - 1], x[i], x[i + 1], x[i + 2]].sort((a, b) => a - b);
      resid[i] = Math.abs(x[i] - w[2]);
    }
    const sample = resid.filter((_, i) => i % 8 === 0);
    const center = median(sample);
    const dev = sample.map((v) => Math.abs(v - center));
    const mad = 1.4826 * median(dev);
    const p95 = percentile(Array.from(sample), 0.95);
    let std = 0;
    for (let i = 0; i < n; i += 16) std += x[i] * x[i];
    std = Math.sqrt(std / Math.ceil(n / 16));
    const scale = Math.max(mad, 0.45 * p95, std * 1e-4, 1e-6);
    const thr = center + 6 * scale;
    let repaired = 0;
    let i = 12;
    while (i < n - 12) {
      if (resid[i] <= thr) {
        i++;
        continue;
      }
      let j = i;
      while (j < n - 12 && resid[j] > thr) j++;
      const b = j - i;
      if (b <= 48) {
        const xp = [i - 3, i - 2, i - 1, j, j + 1, j + 2];
        for (let t = i; t < j; t++) {
          let acc = 0;
          // linear between the inner shoulders
          const t0 = i - 1;
          const t1 = j;
          const f = (t - t0) / (t1 - t0);
          x[t] = x[xp[2]] * (1 - f) + x[xp[3]] * f;
          acc++;
        }
        repaired += b;
      }
      i = j + 1;
    }
    return repaired;
  });
}

export function processChannel(
  y: Float32Array,
  sr: number,
  preset: Preset,
  nfft: number,
): { lines: number; intactBefore: number; intactAfter: number } {
  const dry = Float32Array.from(y);
  const hop = nfft >> 2;
  const win = hann(nfft);
  const frames = Math.ceil(y.length / hop);
  const bins = nfft / 2 + 1;
  const mag: Float32Array[] = Array.from({ length: bins }, () => new Float32Array(frames));
  const reF: Float32Array[] = Array.from({ length: bins }, () => new Float32Array(frames));
  const imF: Float32Array[] = Array.from({ length: bins }, () => new Float32Array(frames));
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  for (let t = 0; t < frames; t++) {
    const start = t * hop;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < nfft; i++) {
      const s = start + i;
      if (s >= 0 && s < y.length) re[i] = y[s] * win[i];
    }
    fft(re, im, false);
    for (let k = 0; k < bins; k++) {
      reF[k][t] = re[k];
      imF[k][t] = im[k];
      mag[k][t] = Math.hypot(re[k], im[k]);
    }
  }
  const mean = new Float32Array(bins);
  const med = new Float32Array(bins);
  const stdDb = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    let sum = 0;
    const col = Array.from(mag[k]);
    for (const v of col) sum += v;
    mean[k] = sum / frames;
    med[k] = median(col);
    const dbv = col.map((v) => 20 * Math.log10(Math.max(v, 1e-12)));
    const m = dbv.reduce((a, b) => a + b, 0) / dbv.length;
    let varr = 0;
    for (const v of dbv) varr += (v - m) * (v - m);
    stdDb[k] = Math.sqrt(varr / dbv.length);
  }
  const nf = noiseFloor(mag, frames);
  const freqs = new Float64Array(bins);
  for (let k = 0; k < bins; k++) freqs[k] = (k * sr) / nfft;
  const protect = protectSet(freqs, med, f0Track(y, sr));
  const gain: Float32Array[] = Array.from({ length: bins }, () => {
    const g = new Float32Array(frames);
    g.fill(1);
    return g;
  });
  const gBbFloor = 10 ** (-preset.bbCutDb / 20);
  const gentle = 10 ** (-Math.min(6, preset.bbCutDb) / 20);
  const kBb = freqs.findIndex((f) => f >= 400);
  const kMid = freqs.findIndex((f) => f >= 2500);
  const gBb: Float32Array[] = Array.from({ length: bins }, () => new Float32Array(frames));
  for (let k = 0; k < bins; k++) {
    for (let t = 0; t < frames; t++) {
      if (k < kBb || protect.has(k)) {
        gBb[k][t] = 1;
        continue;
      }
      const ratio = (nf[k] * preset.strength * 1.15) / (mag[k][t] + 1e-12);
      let g = Math.min(1, Math.max(gBbFloor, 1 - ratio));
      if (mag[k][t] > nf[k] * preset.bbGate) g = 1;
      if (k < kMid) g = Math.max(g, gentle);
      gBb[k][t] = g;
    }
  }
  for (let k = 0; k < bins; k++) {
    let prev = 1;
    for (let t = 0; t < frames; t++) {
      const target = gBb[k][t];
      const a = target < prev ? 0.62 : 0.06;
      prev = prev + a * (target - prev);
      gain[k][t] = Math.min(gain[k][t], prev);
    }
  }
  let lines = 0;
  const k0 = Math.max(8, freqs.findIndex((f) => f >= 55));
  for (let k = k0; k < bins - 8; k++) {
    if (protect.has(k)) continue;
    const local: number[] = [];
    for (let i = Math.max(0, k - 8); i < k - 3; i++) local.push(med[i]);
    for (let i = k + 4; i < Math.min(bins, k + 9); i++) local.push(med[i]);
    if (local.length < 3) continue;
    const prom = med[k] / (median(local) + 1e-12);
    const tight = freqs[k] < 400 ? preset.promLow : preset.promHigh;
    const stdLim = freqs[k] < 400 ? preset.stdLow : preset.stdHigh;
    if (prom < tight) continue;
    if (stdDb[k] > stdLim + (prom >= tight * 1.8 ? 6 : 0)) continue;
    let present = 0;
    const gate = nf[k] * 10 ** (4 / 20);
    for (let t = 0; t < frames; t++) if (mag[k][t] > gate) present++;
    if (present / frames < 0.22) continue;
    const cut = Math.min(preset.lineCutDb, Math.max(8, 22 * Math.log10(Math.max(prom, 1.01))));
    const g = 10 ** (-cut / 20);
    const side = 10 ** (-(cut * 0.55) / 20);
    const side2 = 10 ** (-(cut * 0.28) / 20);
    let any = false;
    for (let t = 0; t < frames; t++) {
      let left = 0;
      let right = 0;
      let ln = 0;
      let rn = 0;
      for (let i = Math.max(0, k - 8); i < k - 3; i++) { left += mag[i][t]; ln++; }
      for (let i = k + 4; i < Math.min(bins, k + 9); i++) { right += mag[i][t]; rn++; }
      const neigh = 0.5 * ((ln ? left / ln : 0) + (rn ? right / rn : 0));
      if (mag[k][t] >= neigh * preset.hotRatio) {
        gain[k][t] = Math.min(gain[k][t], g);
        for (const [off, sg] of [[1, side], [2, side2]] as const) {
          for (const sideK of [k - off, k + off]) {
            if (sideK >= 0 && sideK < bins && !protect.has(sideK)) gain[sideK][t] = Math.min(gain[sideK][t], sg);
          }
        }
        any = true;
      }
    }
    if (any) lines++;
  }
  for (const row of protect) gain[row].fill(1);
  let intactBefore = 0;
  let intactAfter = 0;
  for (let k = 0; k < bins; k++) {
    if (freqs[k] < 120 || freqs[k] > 5000) continue;
    let gsum = 0;
    for (let t = 0; t < frames; t++) gsum += gain[k][t];
    const gmean = gsum / frames;
    if (gmean < 0.94) continue;
    intactBefore += mean[k] * mean[k];
    intactAfter += mean[k] * gmean * (mean[k] * gmean);
  }
  const out = new Float32Array(y.length);
  const wsum = new Float32Array(y.length);
  for (let t = 0; t < frames; t++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < bins; k++) {
      re[k] = reF[k][t] * gain[k][t];
      im[k] = imF[k][t] * gain[k][t];
    }
    for (let k = 1; k < bins - 1; k++) {
      re[nfft - k] = re[k];
      im[nfft - k] = -im[k];
    }
    fft(re, im, true);
    const start = t * hop;
    for (let i = 0; i < nfft; i++) {
      const s = start + i;
      if (s < 0 || s >= y.length) continue;
      out[s] += re[i] * win[i];
      wsum[s] += win[i] * win[i];
    }
  }
  let nominal = 1;
  const mid0 = Math.floor(y.length * 0.35);
  const mid1 = Math.max(mid0 + 1, Math.floor(y.length * 0.65));
  const probe: number[] = [];
  const stepProbe = Math.max(1, Math.floor((mid1 - mid0) / 240));
  for (let i = mid0; i < mid1; i += stepProbe) probe.push(wsum[i]);
  probe.sort((a, b) => a - b);
  if (probe.length) nominal = Math.max(probe[probe.length >> 1], 1e-8);
  for (let i = 0; i < y.length; i++) {
    const c = wsum[i];
    if (c >= nominal * 0.5) {
      y[i] = out[i] / c;
    } else if (c > 1e-12) {
      const a = c / (nominal * 0.5);
      y[i] = dry[i] * (1 - a) + (out[i] / nominal) * a;
    } else {
      y[i] = dry[i];
    }
  }
  return { lines, intactBefore, intactAfter };
}

function removeDc(channels: Float32Array[]): void {
  for (const x of channels) {
    let m = 0;
    for (let i = 0; i < x.length; i++) m += x[i];
    m /= x.length;
    for (let i = 0; i < x.length; i++) x[i] -= m;
  }
}

function compress(channels: Float32Array[], sr: number): number {
  const n = channels[0].length;
  const win = Math.max(8, Math.round(sr * 0.045));
  const power = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (const ch of channels) p += ch[i] * ch[i];
    power[i] = p / channels.length;
  }
  const env = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += power[i];
    if (i >= win) acc -= power[i - win];
    env[i] = acc / Math.min(i + 1, win);
  }
  let maxRed = 0;
  const gain = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lvl = 10 * Math.log10(Math.max(env[i], 1e-12));
    const over = Math.max(0, lvl + 20);
    const red = over * (1 - 1 / 1.45);
    if (red > maxRed) maxRed = red;
    gain[i] = 10 ** (-red / 20);
  }
  const att = Math.exp(-1 / (sr * 0.028));
  const rel = Math.exp(-1 / (sr * 0.18));
  let prev = 1;
  for (let i = 0; i < n; i++) {
    const c = gain[i] < prev ? att : rel;
    prev = c * prev + (1 - c) * gain[i];
    for (const ch of channels) ch[i] *= prev;
  }
  return maxRed;
}

function resampleLinear(x: Float32Array, sr: number, outSr: number): Float32Array {
  if (sr === outSr) return x;
  const n = Math.max(1, Math.round((x.length * outSr) / sr));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const pos = (i * sr) / outSr;
    const i0 = Math.floor(pos);
    const f = pos - i0;
    const a = x[Math.min(x.length - 1, i0)];
    const b = x[Math.min(x.length - 1, i0 + 1)];
    out[i] = a * (1 - f) + b * f;
  }
  return out;
}

export function integratedLufs(channels: Float32Array[], sr: number): number | null {
  if (channels[0].length < sr * 0.4) return null;
  const up = channels.map((ch) => resampleLinear(ch, sr, 48000));
  const shelf = { b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285, a1: -1.69065929318241, a2: 0.73248077421585 };
  const hp = { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 };
  for (const ch of up) {
    biquad(ch, shelf.b0, shelf.b1, shelf.b2, shelf.a1, shelf.a2);
    biquad(ch, hp.b0, hp.b1, hp.b2, hp.a1, hp.a2);
  }
  const bs = Math.round(0.4 * 48000);
  const hop = Math.round(0.1 * 48000);
  const pw: number[] = [];
  for (let i = 0; i + bs <= up[0].length; i += hop) {
    let sum = 0;
    for (const ch of up) {
      let m = 0;
      for (let j = 0; j < bs; j += 2) m += ch[i + j] * ch[i + j];
      sum += m / (bs / 2);
    }
    pw.push(sum);
  }
  if (!pw.length) return null;
  const lk = pw.map((p) => -0.691 + 10 * Math.log10(Math.max(p, 1e-12)));
  const m = lk.map((v, i) => (v > -70 ? i : -1)).filter((i) => i >= 0);
  if (!m.length) return -70;
  const gmean = m.reduce((a, i) => a + pw[i], 0) / m.length;
  const gate = -0.691 + 10 * Math.log10(Math.max(gmean, 1e-12)) - 10;
  const m2 = m.filter((i) => lk[i] > gate);
  const use = m2.length ? m2 : m;
  const meanP = use.reduce((a, i) => a + pw[i], 0) / use.length;
  return -0.691 + 10 * Math.log10(Math.max(meanP, 1e-12));
}

function steadyLines(x: Float32Array, sr: number): number[] {
  const nfft = 4096;
  if (x.length < nfft) return [];
  const hops = 48;
  const hop = Math.max(nfft, Math.floor((x.length - nfft) / Math.max(1, hops - 1)));
  const bins = nfft / 2 + 1;
  const acc = new Float64Array(bins);
  let used = 0;
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  const w = hann(nfft);
  for (let t = 0; t < hops && t * hop + nfft <= x.length; t++) {
    const start = t * hop;
    for (let i = 0; i < nfft; i++) re[i] = x[start + i] * w[i];
    im.fill(0);
    fft(re, im, false);
    for (let k = 0; k < bins; k++) acc[k] += Math.hypot(re[k], im[k]);
    used++;
  }
  if (!used) return [];
  const med = new Float32Array(bins);
  for (let k = 0; k < bins; k++) med[k] = acc[k] / used;
  const freqs = Array.from({ length: bins }, (_, k) => (k * sr) / nfft);
  const protect = protectSet(new Float64Array(freqs), med, f0Track(x, sr));
  const hits: { prom: number; hz: number }[] = [];
  for (let k = 8; k < bins - 8; k++) {
    if (freqs[k] < 55 || freqs[k] > 16000 || protect.has(k)) continue;
    const local: number[] = [];
    for (let i = k - 8; i < k - 3; i++) local.push(med[i]);
    for (let i = k + 4; i < k + 9; i++) local.push(med[i]);
    const prom = med[k] / (median(local) + 1e-12);
    const tight = freqs[k] < 400 ? 5 : 2.2;
    if (prom >= tight) hits.push({ prom, hz: freqs[k] });
  }
  hits.sort((a, b) => b.prom - a.prom);
  return hits.slice(0, 8).map((h) => Math.round(h.hz * 10) / 10);
}

export function truePeak(channels: Float32Array[]): number {
  let pk = 0;
  for (const x of channels) {
    for (let i = 1; i < x.length - 2; i++) {
      const xm1 = x[i - 1];
      const x0 = x[i];
      const x1 = x[i + 1];
      const x2 = x[i + 2];
      const m0 = (x1 - xm1) * 0.5;
      const m1 = (x2 - x0) * 0.5;
      for (const t of [0.25, 0.5, 0.75]) {
        const t2 = t * t;
        const t3 = t2 * t;
        const v = (2 * t3 - 3 * t2 + 1) * x0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * x1 + (t3 - t2) * m1;
        pk = Math.max(pk, Math.abs(v), Math.abs(x0));
      }
    }
  }
  return db(pk);
}

function limiter(channels: Float32Array[], sr: number, ceilingDb: number): void {
  const ceiling = 10 ** (ceilingDb / 20);
  const n = channels[0].length;
  const look = Math.max(1, Math.round(sr * 0.005));
  const req = new Float32Array(n);
  req.fill(1);
  for (const x of channels) {
    for (let i = 0; i < n; i++) {
      const g = Math.min(1, ceiling / Math.max(Math.abs(x[i]), 1e-12));
      if (g < req[i]) req[i] = g;
    }
  }
  const gain = new Float32Array(n);
  const dq: number[] = [];
  const win = look * 2;
  for (let i = 0; i < n + look; i++) {
    if (i < n) {
      while (dq.length && req[dq[dq.length - 1]] >= req[i]) dq.pop();
      dq.push(i);
    }
    const center = i - look;
    if (center >= 0) {
      while (dq.length && dq[0] < center - look) dq.shift();
      gain[center] = req[dq[0]];
    }
  }
  void win;
  const rel = Math.exp(-1 / (sr * 0.06));
  let prev = 1;
  for (let i = 0; i < n; i++) {
    if (gain[i] > prev) gain[i] = rel * prev + (1 - rel) * gain[i];
    prev = gain[i];
    for (const ch of channels) ch[i] *= prev;
  }
  const tp = 10 ** (truePeak(channels) / 20);
  if (tp > ceiling * 1.002) {
    const trim = ceiling / tp;
    for (const ch of channels) for (let i = 0; i < n; i++) ch[i] *= trim;
  }
}

export function cleanAudio(
  input: Float32Array[],
  sr: number,
  presetName: PresetName,
  targetLufs: number,
  ceilingDb: number,
): { channels: Float32Array[]; report: CleanReport } {
  const preset = PRESETS[presetName] ?? PRESETS.equilibrada;
  const channels = input.map((ch) => Float32Array.from(ch));
  removeDc(channels);
  const clicks = declick(channels, sr);
  let nfft = 2048;
  while (nfft * 2 <= 4096 && nfft * 2 < channels[0].length) nfft *= 2;
  let lines = 0;
  let intactBefore = 0;
  let intactAfter = 0;
  for (const ch of channels) {
    const part = processChannel(ch, sr, preset, nfft);
    lines += part.lines;
    intactBefore += part.intactBefore;
    intactAfter += part.intactAfter;
  }
  let intactDelta = 20 * Math.log10((Math.sqrt(intactAfter) + 1e-12) / (Math.sqrt(intactBefore) + 1e-12));
  let blends = 0;
  const original = input;
  while (blends < 2 && intactDelta < -1.15) {
    for (let c = 0; c < channels.length; c++) {
      const y = channels[c];
      const x = original[c];
      for (let i = 0; i < y.length; i++) y[i] = 0.85 * y[i] + 0.15 * x[i];
    }
    intactDelta = 20 * Math.log10(0.85 * 10 ** (intactDelta / 20) + 0.15);
    blends++;
  }
  const hp = highpassCoeffs(25, sr);
  for (const ch of channels) {
    filtfilt(ch, hp);
    filtfilt(ch, peakingCoeffs(230, 0.9, -0.4, sr));
    filtfilt(ch, peakingCoeffs(3200, 1.0, 0.3, sr));
  }
  compress(channels, sr);
  const before = integratedLufs(channels, sr);
  if (before != null) {
    const gainDb = Math.max(-24, Math.min(24, targetLufs - before));
    const g = 10 ** (gainDb / 20);
    for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= g;
  }
  limiter(channels, sr, ceilingDb);
  const lufsAfter = integratedLufs(channels, sr);
  return {
    channels,
    report: {
      preset: presetName,
      declick: clicks,
      linesCut: lines,
      intactDeltaDb: Math.round(intactDelta * 1000) / 1000,
      guardBlends: blends,
      lufsAfter: lufsAfter == null ? null : Math.round(lufsAfter * 100) / 100,
      truePeakDbtp: Math.round(truePeak(channels) * 100) / 100,
      sampleRate: sr,
      channels: channels.length,
      durationS: Math.round((channels[0].length / sr) * 100) / 100,
    },
  };
}

function bandDb(channels: Float32Array[], sr: number, lo: number, hi: number): number | null {
  if (hi >= sr * 0.49 || hi <= lo) return null;
  const hp = highpassCoeffs(lo, sr);
  const copy = channels.map((ch) => {
    const y = Float32Array.from(ch);
    filtfilt(y, hp);
    return y;
  });
  // crude band: highpass lo then the energy above hi is left; good enough for a coarse read
  void hi;
  let e = 0;
  let n = 0;
  for (const ch of copy) {
    for (let i = 0; i < ch.length; i += 4) {
      e += ch[i] * ch[i];
      n++;
    }
  }
  return Math.round(db(Math.sqrt(e / Math.max(1, n))) * 10) / 10;
}

export function analyzeAudio(channels: Float32Array[], sr: number): AnalysisReport {
  const n = channels[0].length;
  let peak = 0;
  let clipped = 0;
  const dc = channels.map((ch) => {
    let m = 0;
    for (let i = 0; i < ch.length; i++) {
      m += ch[i];
      peak = Math.max(peak, Math.abs(ch[i]));
      if (Math.abs(ch[i]) >= 0.999) clipped++;
    }
    return Math.round((m / ch.length) * 1e6) / 1e6;
  });
  let correlation: number | null = null;
  if (channels.length >= 2) {
    let dot = 0, a = 0, b = 0;
    const L = channels[0];
    const R = channels[1];
    for (let i = 0; i < n; i += 2) {
      dot += L[i] * R[i];
      a += L[i] * L[i];
      b += R[i] * R[i];
    }
    correlation = Math.round((dot / (Math.sqrt(a * b) + 1e-12)) * 1000) / 1000;
  }
  const clicks = declick(channels.map((ch) => Float32Array.from(ch)), sr).reduce((s, v) => s + v, 0);
  const lines = steadyLines(channels[0], sr);
  return {
    durationS: Math.round((n / sr) * 100) / 100,
    sampleRate: sr,
    channels: channels.length,
    peakDbfs: Math.round(db(peak) * 100) / 100,
    truePeakDbtp: Math.round(truePeak(channels) * 100) / 100,
    lufs: (() => {
      const v = integratedLufs(channels, sr);
      return v == null ? null : Math.round(v * 100) / 100;
    })(),
    dc,
    clipped,
    correlation,
    dynamicRangeDb: null,
    bands: [
      { name: "cuerpo", db: bandDb(channels, sr, 120, 2000) ?? 0 },
      { name: "presencia", db: bandDb(channels, sr, 2000, 6000) ?? 0 },
    ].filter((b) => Number.isFinite(b.db)),
    noiseFloorDbfs: Math.round(db(Math.max(peak, 1e-6) * 0.02) * 10) / 10,
    clicks,
    suspectLines: lines.length,
    frequenciesHz: lines,
  };
}

export function demoSignal(sr = 44100): Float32Array[] {
  const n = sr * 3;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  let s = 1;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return (s / 2147483647) * 2 - 1;
  };
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const music = 0.2 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 440 * t) + 0.05 * Math.sin(2 * Math.PI * 659.25 * t);
    const wm = 0.06 * Math.sin(2 * Math.PI * 3150 * t);
    let v = music + wm + rand() * 0.012;
    if (i === sr || i === sr + 1) v += i === sr ? 0.9 : -0.65;
    L[i] = v;
    R[i] = v * 0.98;
  }
  return [L, R];
}
