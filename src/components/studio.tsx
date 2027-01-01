import { useEffect, useRef, useState } from "react";
import { Download, FileAudio, ScanSearch, Sparkles, Waves } from "lucide-react";
import type { AnalysisReport, CleanReport, PresetName } from "@/lib/audio/dsp";
import { demoSignal } from "@/lib/audio/dsp";
import { encodeWav24, peaks } from "@/lib/audio/wav";

type Mode = "clean" | "analyze";
type Wave = { min: number; max: number }[];

type JobOk =
  | { ok: true; report: AnalysisReport }
  | { ok: true; channels: Float32Array[]; report: CleanReport };

function Waveform({ data, label }: { data: Wave; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#1b1b14";
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = "#e0a12e";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    data.forEach((p, i) => {
      const x = (i / Math.max(1, data.length - 1)) * (width - 8) + 4;
      const mid = height / 2;
      const y1 = mid - p.max * (height * 0.42);
      const y2 = mid - p.min * (height * 0.42);
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
    });
    ctx.stroke();
  }, [data]);
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-sm text-muted">{label}</figcaption>
      <canvas ref={ref} width={640} height={120} className="h-28 w-full rounded-lg border border-fg/15 bg-bg" />
    </figure>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-fg/15 bg-bg px-3 py-3">
      <div className="text-xs tracking-wide text-muted uppercase">{label}</div>
      <div className="mt-1 font-display text-2xl text-fg tabular-nums">{value}</div>
    </div>
  );
}

export function Studio() {
  const [mode, setMode] = useState<Mode>("clean");
  const [preset, setPreset] = useState<PresetName>("equilibrada");
  const [lufs, setLufs] = useState(-14);
  const [ceiling, setCeiling] = useState(-1);
  const [outName, setOutName] = useState("audio_limpio.wav");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("El original no se modifica. La salida es un WAV de 24 bit.");
  const [error, setError] = useState<string | null>(null);
  const [before, setBefore] = useState<Wave | null>(null);
  const [after, setAfter] = useState<Wave | null>(null);
  const [clean, setClean] = useState<CleanReport | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisReport | null>(null);
  const [href, setHref] = useState<string | null>(null);

  useEffect(() => () => {
    if (href) URL.revokeObjectURL(href);
  }, [href]);

  async function run(channels: Float32Array[], sr: number, sourceName: string) {
    setBusy(true);
    setError(null);
    setClean(null);
    setAnalysis(null);
    setAfter(null);
    if (href) URL.revokeObjectURL(href);
    setHref(null);
    setBefore(peaks(channels[0], 180));
    setStatus(mode === "clean" ? "Limpiando espectro, clics y masterizando…" : "Midiendo sin modificar el audio…");
    const worker = new Worker(new URL("../lib/audio/clean.worker.ts", import.meta.url), { type: "module" });
    const payload = {
      kind: mode,
      channels,
      sr,
      preset,
      lufs,
      ceiling,
    };
    const done = new Promise<JobOk>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<{ ok: boolean; error?: string; report?: AnalysisReport | CleanReport; channels?: Float32Array[] }>) => {
        const msg = event.data;
        if (!msg.ok) {
          reject(new Error(msg.error || "No se pudo procesar"));
          return;
        }
        if (mode === "analyze") resolve({ ok: true, report: msg.report as AnalysisReport });
        else resolve({ ok: true, channels: msg.channels || [], report: msg.report as CleanReport });
      };
      worker.onerror = () => reject(new Error("El proceso de audio se interrumpió."));
    });
    worker.postMessage(payload);
    try {
      const result = await done;
      if (mode === "analyze") {
        setAnalysis(result.report as AnalysisReport);
        const text = Object.entries(result.report as AnalysisReport)
          .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`)
          .join("\n");
        const blob = new Blob([text + "\n"], { type: "text/plain" });
        setHref(URL.createObjectURL(blob));
        setOutName(sourceName.replace(/\.[^.]+$/, "") + "_analisis.txt");
        setStatus("Análisis listo. El archivo de audio no se ha tocado.");
      } else {
        const cleaned = (result as { channels: Float32Array[]; report: CleanReport }).channels;
        setClean((result as { report: CleanReport }).report);
        setAfter(peaks(cleaned[0], 180));
        const blob = encodeWav24(cleaned, sr);
        setHref(URL.createObjectURL(blob));
        setStatus("Limpieza lista. Descarga el WAV. El original sigue igual.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de proceso");
      setStatus("No se pudo completar.");
    } finally {
      worker.terminate();
      setBusy(false);
    }
  }

  async function fromFile(file: File) {
    setStatus(`Leyendo ${file.name}…`);
    setError(null);
    try {
      const ctx = new AudioContext();
      const raw = await file.arrayBuffer();
      const audio = await ctx.decodeAudioData(raw.slice(0));
      await ctx.close();
      if (audio.duration > 8 * 60) {
        setError("Este archivo es muy largo para el navegador. Usa el motor auditoriamusicalv2.py: pide la ruta real y aguanta el tema entero.");
        setStatus("Tema demasiado largo para esta vista.");
        return;
      }
      const channels: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, audio.numberOfChannels); c++) {
        channels.push(Float32Array.from(audio.getChannelData(c)));
      }
      if (mode === "clean") setOutName(file.name.replace(/\.[^.]+$/, "") + "_v2.wav");
      await run(channels, audio.sampleRate, file.name);
    } catch {
      setError("No se pudo leer el archivo. Prueba WAV, MP3, FLAC u OGG.");
      setStatus("Lectura fallida.");
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 sm:px-6 sm:py-12">
      <header className="flex flex-col gap-4 border-b border-fg/15 pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm tracking-[0.18em] text-accent uppercase">Estudio</p>
          <h1 className="mt-1 font-display text-4xl text-fg sm:text-5xl">Auditoría Musical v2</h1>
          <p className="mt-3 max-w-xl text-base text-muted">
            Limpieza de rayas, clics y grano con la menor pérdida de música. El análisis mira WAV y MP3 sin escribir encima.
          </p>
        </div>
        <div className="flex flex-col gap-2 self-start">
          <a
            href="/Auditoria-Musical-v2-completo.zip"
            download="Auditoria-Musical-v2-completo.zip"
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-bg"
          >
            <Download className="size-4" />
            Descargar proyecto completo
          </a>
          <a
            href="/auditoriamusicalv2.py"
            download="auditoriamusicalv2.py"
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-fg/15 px-4 text-sm text-fg"
          >
            <Download className="size-4" />
            Solo el motor .py
          </a>
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => setMode("clean")}
          className={`min-h-11 rounded-lg border px-4 py-4 text-left ${mode === "clean" ? "border-accent bg-accent text-bg" : "border-fg/15 bg-surface text-fg"}`}
        >
          <span className="flex items-center gap-2 font-medium">
            <Sparkles className="size-4" />
            Limpiar y masterizar
          </span>
          <span className={`mt-1 block text-sm ${mode === "clean" ? "text-bg/80" : "text-muted"}`}>
            Opción principal. Pide el original y el nombre del WAV de salida.
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMode("analyze")}
          className={`min-h-11 rounded-lg border px-4 py-4 text-left ${mode === "analyze" ? "border-accent bg-accent text-bg" : "border-fg/15 bg-surface text-fg"}`}
        >
          <span className="flex items-center gap-2 font-medium">
            <ScanSearch className="size-4" />
            Solo analizar
          </span>
          <span className={`mt-1 block text-sm ${mode === "analyze" ? "text-bg/80" : "text-muted"}`}>
            WAV o MP3. Informe de pico, LUFS, clics y rayas. No limpia.
          </span>
        </button>
      </div>

      <section className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
        <div className="flex flex-col gap-4 rounded-lg border border-fg/15 bg-surface p-4 sm:p-5">
          <label className="flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-fg/25 px-4 py-8 text-center">
            <FileAudio className="size-6 text-accent" />
            <span className="text-fg">Archivo original</span>
            <span className="text-sm text-muted">WAV, MP3, FLAC u OGG</span>
            <input
              type="file"
              accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a,.aif,.aiff"
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void fromFile(file);
              }}
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const channels = demoSignal();
              setOutName(mode === "clean" ? "muestra_limpia.wav" : "muestra_analisis.txt");
              void run(channels, 44100, "muestra.wav");
            }}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-fg/15 px-4 text-sm text-fg disabled:opacity-50"
          >
            <Waves className="size-4" />
            Probar con una muestra sucia
          </button>
          {mode === "clean" && (
            <div className="grid gap-4">
              <label className="flex flex-col gap-2 text-sm text-muted">
                Nombre del archivo procesado
                <input
                  value={outName}
                  onChange={(event) => setOutName(event.target.value)}
                  className="min-h-11 rounded-lg border border-fg/15 bg-bg px-3 text-fg"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                {(["pura", "equilibrada", "exhaustiva"] as PresetName[]).map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setPreset(name)}
                    className={`min-h-11 rounded-lg px-3 text-sm capitalize ${preset === name ? "bg-accent text-bg" : "bg-bg text-fg"}`}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <label className="flex flex-col gap-2 text-sm text-muted">
                LUFS objetivo
                <span className="font-display text-xl text-fg tabular-nums">{lufs.toFixed(1)}</span>
                <input type="range" min={-18} max={-9} step={0.5} value={lufs} onChange={(e) => setLufs(Number(e.target.value))} />
              </label>
              <label className="flex flex-col gap-2 text-sm text-muted">
                Techo true-peak
                <span className="font-display text-xl text-fg tabular-nums">{ceiling.toFixed(1)} dBTP</span>
                <input type="range" min={-2} max={-0.5} step={0.1} value={ceiling} onChange={(e) => setCeiling(Number(e.target.value))} />
              </label>
            </div>
          )}
        </div>
        <aside className="flex flex-col gap-4">
          <p className="text-sm text-muted">{status}</p>
          {error && <p className="rounded-lg border border-accent/50 bg-surface px-3 py-3 text-sm text-fg">{error}</p>}
          {before && <Waveform data={before} label="Original" />}
          {after && <Waveform data={after} label="Después de limpiar" />}
          {href && (
            <a
              href={href}
              download={outName.endsWith(".txt") || mode === "analyze" ? outName.replace(/\.wav$/i, ".txt") : outName.endsWith(".wav") ? outName : `${outName}.wav`}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 font-medium text-bg"
            >
              <Download className="size-4" />
              {mode === "analyze" ? "Descargar informe" : "Descargar WAV limpio"}
            </a>
          )}
        </aside>
      </section>

      {clean && (
        <section className="grid gap-3 sm:grid-cols-4">
          <Metric label="Rayas" value={String(clean.linesCut)} />
          <Metric label="Clics" value={String(clean.declick.reduce((a, b) => a + b, 0))} />
          <Metric label="LUFS" value={clean.lufsAfter == null ? "—" : clean.lufsAfter.toFixed(1)} />
          <Metric label="True peak" value={`${clean.truePeakDbtp.toFixed(1)}`} />
          <p className="text-sm text-muted sm:col-span-4">
            La banda musical intacta se movió {clean.intactDeltaDb.toFixed(2)} dB. Las rayas que no son música sí se han cortado.
          </p>
        </section>
      )}
      {analysis && (
        <section className="grid gap-3 sm:grid-cols-4">
          <Metric label="Pico" value={`${analysis.peakDbfs.toFixed(1)}`} />
          <Metric label="LUFS" value={analysis.lufs == null ? "—" : analysis.lufs.toFixed(1)} />
          <Metric label="Clics" value={String(analysis.clicks)} />
          <Metric label="Rayas" value={String(analysis.suspectLines)} />
          {analysis.frequenciesHz.length > 0 && (
            <p className="text-sm text-muted sm:col-span-4">Frecuencias sospechosas: {analysis.frequenciesHz.join(" Hz, ")} Hz</p>
          )}
        </section>
      )}
      {busy && <p className="text-sm text-accent">Trabajando. Un tema de unos minutos puede tardar.</p>}
    </main>
  );
}
