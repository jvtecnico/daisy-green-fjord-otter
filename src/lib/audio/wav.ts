export function encodeWav24(channels: Float32Array[], sampleRate: number): Blob {
  const frames = channels[0].length;
  const ch = channels.length;
  const dataBytes = frames * ch * 3;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, ch, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * ch * 3, true);
  view.setUint16(32, ch * 3, true);
  view.setUint16(34, 24, true);
  write(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      const dither = (Math.random() + Math.random() - 1) / 8388608;
      const sample = Math.max(-1, Math.min(1, channels[c][i] + dither));
      let q = Math.round(sample * 8388607);
      if (q < 0) q += 0x1000000;
      view.setUint8(offset, q & 0xff);
      view.setUint8(offset + 1, (q >> 8) & 0xff);
      view.setUint8(offset + 2, (q >> 16) & 0xff);
      offset += 3;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function peaks(channel: Float32Array, buckets: number): { min: number; max: number }[] {
  const out: { min: number; max: number }[] = [];
  const size = Math.max(1, Math.floor(channel.length / buckets));
  for (let i = 0; i < buckets; i++) {
    const a = i * size;
    const b = Math.min(channel.length, a + size);
    let lo = 0;
    let hi = 0;
    for (let j = a; j < b; j += 2) {
      const v = channel[j];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    out.push({ min: lo, max: hi });
  }
  return out;
}
