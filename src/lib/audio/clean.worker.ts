/// <reference lib="webworker" />
import { analyzeAudio, cleanAudio, type PresetName } from "./dsp";

type Job = {
  kind: "clean" | "analyze";
  channels: Float32Array[];
  sr: number;
  preset: PresetName;
  lufs: number;
  ceiling: number;
};

self.onmessage = (event: MessageEvent<Job>) => {
  const data = event.data;
  try {
    if (data.kind === "analyze") {
      self.postMessage({ ok: true, report: analyzeAudio(data.channels, data.sr) });
      return;
    }
    const result = cleanAudio(data.channels, data.sr, data.preset, data.lufs, data.ceiling);
    self.postMessage(
      { ok: true, channels: result.channels, report: result.report },
      result.channels.map((ch) => ch.buffer),
    );
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
