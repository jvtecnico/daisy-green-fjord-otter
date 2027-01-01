import { i as __toESM } from "../_runtime.mjs";
import { K as require_react, b as require_jsx_runtime } from "../_libs/@tanstack/react-router+[...].mjs";
import { a as FileAudio, i as ScanSearch, o as Download, r as Sparkles, t as Waves } from "../_libs/lucide-react.mjs";
//#region node_modules/.nitro/vite/services/ssr/assets/routes-Dxo5fGFM.js
var import_react = /* @__PURE__ */ __toESM(require_react());
var import_jsx_runtime = require_jsx_runtime();
function demoSignal(sr = 44100) {
	const n = sr * 3;
	const L = new Float32Array(n);
	const R = new Float32Array(n);
	let s = 1;
	const rand = () => {
		s = s * 16807 % 2147483647;
		return s / 2147483647 * 2 - 1;
	};
	for (let i = 0; i < n; i++) {
		const t = i / sr;
		let v = .2 * Math.sin(2 * Math.PI * 220 * t) + .1 * Math.sin(2 * Math.PI * 440 * t) + .05 * Math.sin(2 * Math.PI * 659.25 * t) + .06 * Math.sin(2 * Math.PI * 3150 * t) + rand() * .012;
		if (i === sr || i === sr + 1) v += i === sr ? .9 : -.65;
		L[i] = v;
		R[i] = v * .98;
	}
	return [L, R];
}
function encodeWav24(channels, sampleRate) {
	const frames = channels[0].length;
	const ch = channels.length;
	const dataBytes = frames * ch * 3;
	const buffer = new ArrayBuffer(44 + dataBytes);
	const view = new DataView(buffer);
	const write = (offset, text) => {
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
	for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) {
		const dither = (Math.random() + Math.random() - 1) / 8388608;
		const sample = Math.max(-1, Math.min(1, channels[c][i] + dither));
		let q = Math.round(sample * 8388607);
		if (q < 0) q += 16777216;
		view.setUint8(offset, q & 255);
		view.setUint8(offset + 1, q >> 8 & 255);
		view.setUint8(offset + 2, q >> 16 & 255);
		offset += 3;
	}
	return new Blob([buffer], { type: "audio/wav" });
}
function peaks(channel, buckets) {
	const out = [];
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
		out.push({
			min: lo,
			max: hi
		});
	}
	return out;
}
function Waveform({ data, label }) {
	const ref = (0, import_react.useRef)(null);
	(0, import_react.useEffect)(() => {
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
			const x = i / Math.max(1, data.length - 1) * (width - 8) + 4;
			const mid = height / 2;
			const y1 = mid - p.max * (height * .42);
			const y2 = mid - p.min * (height * .42);
			ctx.moveTo(x, y1);
			ctx.lineTo(x, y2);
		});
		ctx.stroke();
	}, [data]);
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("figure", {
		className: "flex flex-col gap-2",
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("figcaption", {
			className: "text-sm text-muted",
			children: label
		}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("canvas", {
			ref,
			width: 640,
			height: 120,
			className: "h-28 w-full rounded-lg border border-fg/15 bg-bg"
		})]
	});
}
function Metric({ label, value }) {
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
		className: "rounded-lg border border-fg/15 bg-bg px-3 py-3",
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
			className: "text-xs tracking-wide text-muted uppercase",
			children: label
		}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
			className: "mt-1 font-display text-2xl text-fg tabular-nums",
			children: value
		})]
	});
}
function Studio() {
	const [mode, setMode] = (0, import_react.useState)("clean");
	const [preset, setPreset] = (0, import_react.useState)("equilibrada");
	const [lufs, setLufs] = (0, import_react.useState)(-14);
	const [ceiling, setCeiling] = (0, import_react.useState)(-1);
	const [outName, setOutName] = (0, import_react.useState)("audio_limpio.wav");
	const [busy, setBusy] = (0, import_react.useState)(false);
	const [status, setStatus] = (0, import_react.useState)("El original no se modifica. La salida es un WAV de 24 bit.");
	const [error, setError] = (0, import_react.useState)(null);
	const [before, setBefore] = (0, import_react.useState)(null);
	const [after, setAfter] = (0, import_react.useState)(null);
	const [clean, setClean] = (0, import_react.useState)(null);
	const [analysis, setAnalysis] = (0, import_react.useState)(null);
	const [href, setHref] = (0, import_react.useState)(null);
	(0, import_react.useEffect)(() => () => {
		if (href) URL.revokeObjectURL(href);
	}, [href]);
	async function run(channels, sr, sourceName) {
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
			ceiling
		};
		const done = new Promise((resolve, reject) => {
			worker.onmessage = (event) => {
				const msg = event.data;
				if (!msg.ok) {
					reject(new Error(msg.error || "No se pudo procesar"));
					return;
				}
				if (mode === "analyze") resolve({
					ok: true,
					report: msg.report
				});
				else resolve({
					ok: true,
					channels: msg.channels || [],
					report: msg.report
				});
			};
			worker.onerror = () => reject(/* @__PURE__ */ new Error("El proceso de audio se interrumpió."));
		});
		worker.postMessage(payload);
		try {
			const result = await done;
			if (mode === "analyze") {
				setAnalysis(result.report);
				const text = Object.entries(result.report).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join("\n");
				const blob = new Blob([text + "\n"], { type: "text/plain" });
				setHref(URL.createObjectURL(blob));
				setOutName(sourceName.replace(/\.[^.]+$/, "") + "_analisis.txt");
				setStatus("Análisis listo. El archivo de audio no se ha tocado.");
			} else {
				const cleaned = result.channels;
				setClean(result.report);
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
	async function fromFile(file) {
		setStatus(`Leyendo ${file.name}…`);
		setError(null);
		try {
			const ctx = new AudioContext();
			const raw = await file.arrayBuffer();
			const audio = await ctx.decodeAudioData(raw.slice(0));
			await ctx.close();
			if (audio.duration > 480) {
				setError("Este archivo es muy largo para el navegador. Usa el motor auditoriamusicalv2.py: pide la ruta real y aguanta el tema entero.");
				setStatus("Tema demasiado largo para esta vista.");
				return;
			}
			const channels = [];
			for (let c = 0; c < Math.min(2, audio.numberOfChannels); c++) channels.push(Float32Array.from(audio.getChannelData(c)));
			if (mode === "clean") setOutName(file.name.replace(/\.[^.]+$/, "") + "_v2.wav");
			await run(channels, audio.sampleRate, file.name);
		} catch {
			setError("No se pudo leer el archivo. Prueba WAV, MP3, FLAC u OGG.");
			setStatus("Lectura fallida.");
		}
	}
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("main", {
		className: "mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 sm:px-6 sm:py-12",
		children: [
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", {
				className: "flex flex-col gap-4 border-b border-fg/15 pb-6 sm:flex-row sm:items-end sm:justify-between",
				children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
						className: "text-sm tracking-[0.18em] text-accent uppercase",
						children: "Estudio"
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("h1", {
						className: "mt-1 font-display text-4xl text-fg sm:text-5xl",
						children: "Auditoría Musical v2"
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
						className: "mt-3 max-w-xl text-base text-muted",
						children: "Limpieza de rayas, clics y grano con la menor pérdida de música. El análisis mira WAV y MP3 sin escribir encima."
					})
				] }), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("a", {
					href: "/auditoriamusicalv2.py",
					download: "auditoriamusicalv2.py",
					className: "inline-flex min-h-11 items-center gap-2 self-start rounded-lg border border-fg/15 px-4 text-sm text-fg",
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Download, { className: "size-4" }), "Motor completo .py"]
				})]
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
				className: "grid gap-3 sm:grid-cols-2",
				children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", {
					type: "button",
					onClick: () => setMode("clean"),
					className: `min-h-11 rounded-lg border px-4 py-4 text-left ${mode === "clean" ? "border-accent bg-accent text-bg" : "border-fg/15 bg-surface text-fg"}`,
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", {
						className: "flex items-center gap-2 font-medium",
						children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Sparkles, { className: "size-4" }), "Limpiar y masterizar"]
					}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
						className: `mt-1 block text-sm ${mode === "clean" ? "text-bg/80" : "text-muted"}`,
						children: "Opción principal. Pide el original y el nombre del WAV de salida."
					})]
				}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", {
					type: "button",
					onClick: () => setMode("analyze"),
					className: `min-h-11 rounded-lg border px-4 py-4 text-left ${mode === "analyze" ? "border-accent bg-accent text-bg" : "border-fg/15 bg-surface text-fg"}`,
					children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", {
						className: "flex items-center gap-2 font-medium",
						children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(ScanSearch, { className: "size-4" }), "Solo analizar"]
					}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
						className: `mt-1 block text-sm ${mode === "analyze" ? "text-bg/80" : "text-muted"}`,
						children: "WAV o MP3. Informe de pico, LUFS, clics y rayas. No limpia."
					})]
				})]
			}),
			/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", {
				className: "grid gap-6 lg:grid-cols-[1.1fr_0.9fr]",
				children: [/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
					className: "flex flex-col gap-4 rounded-lg border border-fg/15 bg-surface p-4 sm:p-5",
					children: [
						/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", {
							className: "flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-fg/25 px-4 py-8 text-center",
							children: [
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)(FileAudio, { className: "size-6 text-accent" }),
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
									className: "text-fg",
									children: "Archivo original"
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
									className: "text-sm text-muted",
									children: "WAV, MP3, FLAC u OGG"
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", {
									type: "file",
									accept: "audio/*,.wav,.mp3,.flac,.ogg,.m4a,.aif,.aiff",
									className: "sr-only",
									disabled: busy,
									onChange: (event) => {
										const file = event.target.files?.[0];
										if (file) fromFile(file);
									}
								})
							]
						}),
						/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", {
							type: "button",
							disabled: busy,
							onClick: () => {
								const channels = demoSignal();
								setOutName(mode === "clean" ? "muestra_limpia.wav" : "muestra_analisis.txt");
								run(channels, 44100, "muestra.wav");
							},
							className: "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-fg/15 px-4 text-sm text-fg disabled:opacity-50",
							children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Waves, { className: "size-4" }), "Probar con una muestra sucia"]
						}),
						mode === "clean" && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
							className: "grid gap-4",
							children: [
								/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", {
									className: "flex flex-col gap-2 text-sm text-muted",
									children: ["Nombre del archivo procesado", /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", {
										value: outName,
										onChange: (event) => setOutName(event.target.value),
										className: "min-h-11 rounded-lg border border-fg/15 bg-bg px-3 text-fg"
									})]
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
									className: "flex flex-wrap gap-2",
									children: [
										"pura",
										"equilibrada",
										"exhaustiva"
									].map((name) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", {
										type: "button",
										onClick: () => setPreset(name),
										className: `min-h-11 rounded-lg px-3 text-sm capitalize ${preset === name ? "bg-accent text-bg" : "bg-bg text-fg"}`,
										children: name
									}, name))
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", {
									className: "flex flex-col gap-2 text-sm text-muted",
									children: [
										"LUFS objetivo",
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", {
											className: "font-display text-xl text-fg tabular-nums",
											children: lufs.toFixed(1)
										}),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", {
											type: "range",
											min: -18,
											max: -9,
											step: .5,
											value: lufs,
											onChange: (e) => setLufs(Number(e.target.value))
										})
									]
								}),
								/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", {
									className: "flex flex-col gap-2 text-sm text-muted",
									children: [
										"Techo true-peak",
										/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", {
											className: "font-display text-xl text-fg tabular-nums",
											children: [ceiling.toFixed(1), " dBTP"]
										}),
										/* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", {
											type: "range",
											min: -2,
											max: -.5,
											step: .1,
											value: ceiling,
											onChange: (e) => setCeiling(Number(e.target.value))
										})
									]
								})
							]
						})
					]
				}), /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("aside", {
					className: "flex flex-col gap-4",
					children: [
						/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
							className: "text-sm text-muted",
							children: status
						}),
						error && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
							className: "rounded-lg border border-accent/50 bg-surface px-3 py-3 text-sm text-fg",
							children: error
						}),
						before && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Waveform, {
							data: before,
							label: "Original"
						}),
						after && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Waveform, {
							data: after,
							label: "Después de limpiar"
						}),
						href && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("a", {
							href,
							download: outName.endsWith(".txt") || mode === "analyze" ? outName.replace(/\.wav$/i, ".txt") : outName.endsWith(".wav") ? outName : `${outName}.wav`,
							className: "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 font-medium text-bg",
							children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Download, { className: "size-4" }), mode === "analyze" ? "Descargar informe" : "Descargar WAV limpio"]
						})
					]
				})]
			}),
			clean && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", {
				className: "grid gap-3 sm:grid-cols-4",
				children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "Rayas",
						value: String(clean.linesCut)
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "Clics",
						value: String(clean.declick.reduce((a, b) => a + b, 0))
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "LUFS",
						value: clean.lufsAfter == null ? "—" : clean.lufsAfter.toFixed(1)
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "True peak",
						value: `${clean.truePeakDbtp.toFixed(1)}`
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", {
						className: "text-sm text-muted sm:col-span-4",
						children: [
							"La banda musical intacta se movió ",
							clean.intactDeltaDb.toFixed(2),
							" dB. Las rayas que no son música sí se han cortado."
						]
					})
				]
			}),
			analysis && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", {
				className: "grid gap-3 sm:grid-cols-4",
				children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "Pico",
						value: `${analysis.peakDbfs.toFixed(1)}`
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "LUFS",
						value: analysis.lufs == null ? "—" : analysis.lufs.toFixed(1)
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "Clics",
						value: String(analysis.clicks)
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)(Metric, {
						label: "Rayas",
						value: String(analysis.suspectLines)
					}),
					analysis.frequenciesHz.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", {
						className: "text-sm text-muted sm:col-span-4",
						children: [
							"Frecuencias sospechosas: ",
							analysis.frequenciesHz.join(" Hz, "),
							" Hz"
						]
					})
				]
			}),
			busy && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
				className: "text-sm text-accent",
				children: "Trabajando. Un tema de unos minutos puede tardar."
			})
		]
	});
}
var SplitComponent = Studio;
//#endregion
export { SplitComponent as component };
