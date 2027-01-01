#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Auditoria Musical v2 — limpieza espectral exhaustiva con la menor perdida de calidad,
y analisis sin tocar el audio (.wav / .mp3).

La opcion principal pide la ruta del original y la ruta del WAV procesado.
El guard compara solo bins que no se tocaron: cortar una raya ya no deshace la limpieza.
No se inyecta ruido de relleno. El piso de ruido no se pega a los tonos estables.
El declick no reescribe un tono grave (el MAD del residual ya no puede caer a cero).

Cadena principal:
  DC -> declick -> espectro (rayas con enmascaramiento local + denoiser solo
  cerca del piso) -> paso-alto 25 Hz -> EQ suave -> compresor glue ->
  LUFS -> limitador true-peak 4x.

Uso:
  python auditoriamusicalv2.py
  python auditoriamusicalv2.py --clean --src in.wav --dst out.wav --lufs -14 --ceiling -1
  python auditoriamusicalv2.py --analyze --src in.mp3 --report informe.txt
  python auditoriamusicalv2.py --selftest
"""
from __future__ import annotations

import argparse
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
from scipy import signal
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import minimum_filter1d

APP = "Auditoria Musical"
VERSION = "2.0.0"
EXT_OK = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aif", ".aiff"}

PRESETS: dict[str, dict[str, float]] = {
    "pura": {
        "strength": 0.24,
        "bb_cut_db": 6.0,
        "line_cut_db": 24.0,
        "prom_low": 6.0,
        "prom_high": 2.8,
        "hot_ratio": 2.15,
        "bb_gate": 4.0,
        "std_db_low": 7.0,
        "std_db_high": 10.0,
    },
    "equilibrada": {
        "strength": 0.40,
        "bb_cut_db": 10.0,
        "line_cut_db": 36.0,
        "prom_low": 5.0,
        "prom_high": 2.2,
        "hot_ratio": 1.80,
        "bb_gate": 6.0,
        "std_db_low": 9.0,
        "std_db_high": 13.0,
    },
    "exhaustiva": {
        "strength": 0.62,
        "bb_cut_db": 14.0,
        "line_cut_db": 42.0,
        "prom_low": 4.2,
        "prom_high": 1.85,
        "hot_ratio": 1.55,
        "bb_gate": 9.0,
        "std_db_low": 12.0,
        "std_db_high": 16.0,
    },
}


def db(val: float) -> float:
    return 20.0 * math.log10(max(abs(val), 1e-12))


def pedir_ruta(mensaje: str, debe_existir: bool) -> Path:
    while True:
        raw = input(mensaje).strip().strip('"').strip("'")
        if not raw:
            print("  [!] Ruta vacia.")
            continue
        path = Path(raw).expanduser()
        if debe_existir and not path.is_file():
            print(f"  [!] No existe el archivo: {path}")
            continue
        if debe_existir and path.suffix.lower() not in EXT_OK:
            print(f"  [!] Formato no soportado: {path.suffix}")
            continue
        return path


def load_audio(path: Path) -> tuple[np.ndarray, int, Any, str | None]:
    try:
        data, sr = sf.read(str(path), dtype="float64", always_2d=True)
        return data, int(sr), sf.info(str(path)), None
    except Exception as first:
        fd, tmp_name = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            proc = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", str(path), tmp_name],
                check=False,
                capture_output=True,
            )
            if proc.returncode != 0 or not os.path.getsize(tmp_name):
                err = proc.stderr.decode("utf-8", "replace")[-400:]
                raise RuntimeError(f"No se pudo leer {path.name}: {first} / ffmpeg: {err}") from first
            data, sr = sf.read(tmp_name, dtype="float64", always_2d=True)
            return data, int(sr), sf.info(tmp_name), f"decodificado con ffmpeg ({first})"
        finally:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass


def remove_dc(audio: np.ndarray) -> np.ndarray:
    return audio - np.mean(audio, axis=0, keepdims=True)


def declick_conservative(
    audio: np.ndarray,
    sr: int,
    sensitivity: float = 9.0,
    max_burst: int = 48,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Impulsos cortos y glitches de hasta 40 ms, solo si contrastan con el vecindario."""
    out = np.array(audio, dtype=np.float64, copy=True)
    n, ch = out.shape
    repaired = [0] * ch
    long_repairs = [0] * ch
    long_cap = min(4096, max(64, int(0.040 * sr)))
    if n < 64:
        return out, {"repaired_samples_per_channel": repaired, "long_repairs_per_channel": long_repairs}

    for c in range(ch):
        x = out[:, c]
        med = signal.medfilt(x, kernel_size=5)
        resid = np.abs(x - med)
        center = float(np.median(resid))
        mad = float(1.4826 * np.median(np.abs(resid - center)))
        p95 = float(np.percentile(resid, 95))
        scale = max(mad, 0.45 * p95, float(np.std(x)) * 1e-4, 1e-6)
        thr = center + max(6.0, sensitivity * 0.65) * scale
        cand = resid > thr
        idx = np.flatnonzero(cand)
        if idx.size:
            for run in np.split(idx, np.where(np.diff(idx) > 1)[0] + 1):
                b = int(run.size)
                if int(run[0]) < 12 or int(run[-1]) > n - 13:
                    continue
                if b <= max(4, max_burst):
                    left = int(run[0])
                    right = int(run[-1])
                    xp = np.array(
                        [left - 3, left - 2, left - 1, right + 1, right + 2, right + 3],
                        dtype=np.int64,
                    )
                    x[run] = np.interp(run.astype(np.float64), xp.astype(np.float64), x[xp])
                    repaired[c] += b
                elif b <= long_cap:
                    left = int(run[0])
                    right = int(run[-1])
                    pre = float(np.median(np.abs(x[left - 48 : left - 4])))
                    post = float(np.median(np.abs(x[right + 5 : right + 49])))
                    inside = float(np.median(np.abs(x[run])))
                    if inside <= max(pre, post, 1e-8) * 5.5:
                        continue
                    xp = np.concatenate((np.arange(left - 8, left), np.arange(right + 1, right + 9)))
                    x[run] = PchipInterpolator(xp, x[xp])(run.astype(np.float64))
                    repaired[c] += b
                    long_repairs[c] += b
        d = np.abs(np.diff(x))
        dm = float(np.median(d))
        dmad = float(1.4826 * np.median(np.abs(d - dm)))
        dscale = max(dmad, float(np.percentile(d, 95)) * 0.35, 1e-7)
        thr_d = dm + 10.0 * dscale
        bad = np.flatnonzero(d > thr_d)
        derivative_fixes = 0
        for i in bad:
            if derivative_fixes >= 40 or i < 2 or i >= n - 3:
                continue
            if d[i - 1] > thr_d * 0.5 or (i + 1 < d.size and d[i + 1] > thr_d * 0.5):
                continue
            x[i] = 0.5 * (x[i - 1] + x[i + 1])
            repaired[c] += 1
            derivative_fixes += 1
        out[:, c] = x
    return out, {
        "sensitivity": sensitivity,
        "max_burst": max_burst,
        "repaired_samples_per_channel": repaired,
        "long_repairs_per_channel": long_repairs,
    }


def _fundamental_hz(y: np.ndarray, sr: int) -> float | None:
    if y.size < 2048:
        return None
    seg = np.asarray(y[: min(y.size, sr)], dtype=np.float64)
    seg = seg - float(seg.mean())
    if float(np.dot(seg, seg)) < 1e-8:
        return None
    corr = np.correlate(seg, seg, mode="full")
    corr = corr[corr.size // 2 :]
    lo = max(1, int(sr / 900.0))
    hi = min(corr.size - 1, int(sr / 50.0))
    if hi <= lo + 2:
        return None
    lag = lo + int(np.argmax(corr[lo:hi]))
    if corr[lag] / max(corr[0], 1e-12) < 0.28:
        return None
    return float(sr / lag)


def _f0_track(y: np.ndarray, sr: int) -> list[float]:
    found: list[float] = []
    win = min(y.size, sr)
    if y.size <= win:
        starts = [0]
    else:
        step = max(1, (y.size - win) // 5)
        starts = list(range(0, y.size - win + 1, step))[:6]
    for start in starts:
        f0 = _fundamental_hz(y[start : start + win], sr)
        if f0 is None:
            continue
        if any(abs(f0 - prev) / prev < 0.03 for prev in found):
            continue
        found.append(f0)
        if len(found) >= 4:
            break
    return found


def _harmonic_bins(freqs: np.ndarray, f0: float | None, collar: int = 1) -> set[int]:
    protected: set[int] = set()
    if not f0 or f0 < 48.0:
        return protected
    last = len(freqs) - 1
    for k in range(1, 32):
        freq = f0 * k
        if freq >= float(freqs[-1]) * 0.98:
            break
        idx = int(np.argmin(np.abs(freqs - freq)))
        width = collar + (1 if freq < 180.0 else 0)
        for off in range(-width, width + 1):
            row = idx + off
            if 0 <= row <= last:
                protected.add(row)
    return protected


def _snap_f0(f0: float, freqs: np.ndarray, med: np.ndarray) -> float | None:
    """Ajusta la fundamental al pico real. Si no hay pico cerca, no se protege esa estimación."""
    lo, hi = f0 * 0.94, f0 * 1.06
    best_k = -1
    best_mag = 0.0
    for k in range(2, med.size - 2):
        if freqs[k] < lo or freqs[k] > hi:
            continue
        if med[k] < med[k - 1] or med[k] < med[k + 1]:
            continue
        if float(med[k]) > best_mag:
            best_mag = float(med[k])
            best_k = k
    if best_k < 0:
        return None
    return float(freqs[best_k])


def _protect_musical(freqs: np.ndarray, median_mag: np.ndarray, f0s: list[float]) -> set[int]:
    protected: set[int] = set()
    for f0 in f0s:
        snapped = _snap_f0(f0, freqs, median_mag)
        if snapped:
            protected |= _harmonic_bins(freqs, snapped, collar=1)
    k_lo = int(np.searchsorted(freqs, 55.0))
    k_hi = int(np.searchsorted(freqs, 900.0))
    med = median_mag
    for k in range(max(4, k_lo), min(med.size - 6, k_hi)):
        if med[k] < med[k - 1] or med[k] < med[k + 1]:
            continue
        local = _lobe_neighborhood(med, k)
        if local.size < 3 or med[k] < float(np.median(local)) * 2.4:
            continue
        f0 = float(freqs[k])
        idx2 = int(np.argmin(np.abs(freqs - f0 * 2.0)))
        if med[idx2] < med[k] * 0.08:
            continue
        protected |= _harmonic_bins(freqs, f0, collar=1)
    return protected


def _lobe_neighborhood(curve: np.ndarray, k: int) -> np.ndarray:
    """Vecinos fuera del lobulo principal de una ventana Hann (unos 3 bins)."""
    left = curve[max(0, k - 8) : max(0, k - 3)]
    right = curve[k + 4 : min(curve.size, k + 9)]
    if left.size == 0 and right.size == 0:
        return curve[0:0]
    return np.concatenate((left, right))


def _noise_floor(mag: np.ndarray) -> np.ndarray:
    """Percentil temporal, hundido con un minimo espectral para no seguir a las rayas."""
    sub = max(1, mag.shape[1] // 2500)
    raw = np.percentile(mag[:, ::sub], 20, axis=1).astype(np.float32)
    span = 11 if raw.size > 32 else 5
    dipped = minimum_filter1d(raw, size=span, mode="nearest").astype(np.float32)
    smooth = signal.convolve(dipped, np.array([0.25, 0.5, 0.25], np.float32), mode="same")
    return np.maximum(smooth, np.float32(1e-12))


def _smooth_gain_time(gain: np.ndarray, attack: float = 0.62, release: float = 0.06) -> np.ndarray:
    bins, frames = gain.shape
    sm = np.empty_like(gain)
    prev = np.ones(bins, dtype=np.float32)
    att = np.float32(attack)
    rel = np.float32(release)
    for t in range(frames):
        target = gain[:, t]
        coef = np.where(target < prev, att, rel).astype(np.float32)
        prev = prev + coef * (target - prev)
        sm[:, t] = prev
    return sm


def limpieza_espectral(
    audio: np.ndarray,
    sr: int,
    preset: str = "equilibrada",
    n_fft: int = 4096,
    min_hz: float = 55.0,
) -> tuple[np.ndarray, dict[str, Any]]:
    cfg = PRESETS.get(preset, PRESETS["equilibrada"])
    out = np.array(audio, dtype=np.float64, copy=True)
    n, ch = out.shape
    while n_fft > n and n_fft > 512:
        n_fft //= 2
    if n < n_fft or n_fft < 512:
        return out, {"applied": False, "reason": "clip_shorter_than_fft"}

    hop = n_fft // 4
    max_cut = float(cfg["line_cut_db"])
    bb_cut = float(cfg["bb_cut_db"])
    g_floor_line = np.float32(10.0 ** (-max_cut / 20.0))
    g_floor_bb = np.float32(10.0 ** (-bb_cut / 20.0))
    lines_cut = 0
    intact_before = 0.0
    intact_after = 0.0
    f0s_all: list[float] = []

    for c in range(ch):
        y = out[:, c]
        freqs, _, zxx = signal.stft(
            y, fs=sr, window="hann", nperseg=n_fft, noverlap=n_fft - hop, boundary="zeros", padded=True
        )
        zxx = zxx.astype(np.complex64)
        mag = np.abs(zxx).astype(np.float32)
        mean_mag = np.mean(mag, axis=1)
        median_mag = np.median(mag, axis=1)
        std_db = np.std(20.0 * np.log10(np.maximum(mag, 1e-12)), axis=1)
        noise = _noise_floor(mag)
        gain = np.ones(mag.shape, dtype=np.float32)
        f0s = _f0_track(y, sr)
        f0s_all.extend(f0s)
        protect = _protect_musical(freqs, median_mag, f0s)

        k_bb = max(2, int(np.searchsorted(freqs, 400.0)))
        ratio = (noise[:, None] * np.float32(cfg["strength"]) * np.float32(1.15)) / (mag + np.float32(1e-12))
        g_bb = np.clip(1.0 - ratio, g_floor_bb, 1.0).astype(np.float32)
        near_floor = mag <= (noise[:, None] * np.float32(cfg["bb_gate"]))
        g_bb = np.where(near_floor, g_bb, np.float32(1.0))
        k_mid = int(np.searchsorted(freqs, 2500.0))
        gentle = np.float32(10.0 ** (-min(6.0, bb_cut) / 20.0))
        g_bb[:k_mid, :] = np.maximum(g_bb[:k_mid, :], gentle)
        g_bb[:k_bb, :] = np.float32(1.0)
        for row in protect:
            if 0 <= row < g_bb.shape[0]:
                g_bb[row, :] = np.float32(1.0)
        g_bb = _smooth_gain_time(g_bb)
        np.minimum(gain, g_bb, out=gain)

        k0 = max(8, int(np.searchsorted(freqs, min_hz)))
        hot_ratio = float(cfg["hot_ratio"])
        for k in range(k0, mag.shape[0] - 8):
            if k in protect:
                continue
            local = _lobe_neighborhood(median_mag, k)
            if local.size < 3:
                continue
            prom = float(median_mag[k] / (float(np.median(local)) + 1e-12))
            tight = float(cfg["prom_low"] if freqs[k] < 400.0 else cfg["prom_high"])
            std_lim = float(cfg["std_db_low"] if freqs[k] < 400.0 else cfg["std_db_high"])
            if prom < tight:
                continue
            very_tonal = prom >= tight * 1.8
            if float(std_db[k]) > (std_lim + (6.0 if very_tonal else 0.0)):
                continue
            present = mag[k, :] > noise[k] * np.float32(10.0 ** (4.0 / 20.0))
            if float(np.mean(present)) < 0.22:
                continue
            cut = min(max_cut, max(8.0, 22.0 * math.log10(max(prom, 1.01))))
            left = np.median(mag[max(0, k - 8) : k - 3, :], axis=0)
            right = np.median(mag[k + 4 : k + 9, :], axis=0)
            neigh = (0.5 * (left + right)).astype(np.float32)
            hot = mag[k, :] >= neigh * np.float32(hot_ratio)
            if not np.any(hot):
                continue
            g = np.float32(10.0 ** (-cut / 20.0))
            gain[k, hot] = np.minimum(gain[k, hot], g)
            side_g = np.float32(10.0 ** (-(cut * 0.45) / 20.0))
            for side in (k - 1, k + 1):
                if side in protect or side < 0 or side >= gain.shape[0]:
                    continue
                gain[side, hot] = np.minimum(gain[side, hot], side_g)
            lines_cut += 1

        kernel = np.array([[0.2, 0.6, 0.2]], dtype=np.float32)
        gain = signal.convolve2d(gain, kernel, mode="same", boundary="symm").astype(np.float32)
        np.clip(gain, g_floor_line, np.float32(1.0), out=gain)
        for row in protect:
            if 0 <= row < gain.shape[0]:
                gain[row, :] = np.float32(1.0)

        gmean = np.mean(gain, axis=1)
        band = (freqs >= 120.0) & (freqs <= 5000.0)
        intact = band & (gmean >= 0.94)
        if int(np.count_nonzero(intact)) < 12:
            intact = band
        intact_before += float(np.sum(np.square(mean_mag[intact])))
        intact_after += float(np.sum(np.square(mean_mag[intact] * gmean[intact])))

        _, rec = signal.istft(
            (zxx * gain).astype(np.complex64),
            fs=sr,
            window="hann",
            nperseg=n_fft,
            noverlap=n_fft - hop,
            input_onesided=True,
            boundary=True,
        )
        rec = np.asarray(rec[:n], dtype=np.float64)
        if rec.size < n:
            rec = np.pad(rec, (0, n - rec.size))
        out[:, c] = rec

    guard = 0
    intact_drop = 20.0 * math.log10((math.sqrt(max(intact_after, 0.0)) + 1e-12) / (math.sqrt(max(intact_before, 0.0)) + 1e-12))
    while guard < 2 and intact_drop < -1.15:
        out = (0.85 * out + 0.15 * audio).astype(np.float64)
        intact_drop = 20.0 * math.log10(0.85 * (10.0 ** (intact_drop / 20.0)) + 0.15)
        guard += 1

    if ch == 2:
        def _corr(a: np.ndarray) -> float:
            left, right = a[:, 0], a[:, 1]
            denom = math.sqrt(float(np.dot(left, left) * np.dot(right, right))) + 1e-12
            return float(np.dot(left, right) / denom)

        if abs(_corr(out) - _corr(audio)) > 0.07:
            out = (0.88 * out + 0.12 * audio).astype(np.float64)
            guard += 1

    return out, {
        "applied": True,
        "preset": preset,
        "n_fft": n_fft,
        "lines_cut": lines_cut,
        "f0_hz": [round(f, 2) for f in f0s_all[:8]],
        "intact_band_delta_db": round(intact_drop, 3),
        "music_guard_blends": guard,
        "artificial_noise_injected": False,
        "inaudible_fill": False,
    }


def highpass(audio: np.ndarray, sr: int, hz: float = 25.0) -> np.ndarray:
    nyq = sr * 0.5
    if hz <= 1.0 or hz >= nyq * 0.9 or audio.shape[0] < 64:
        return audio
    sos = signal.butter(2, min(hz, nyq * 0.9), btype="highpass", fs=sr, output="sos")
    return signal.sosfiltfilt(sos, audio, axis=0)


def peaking_eq(audio: np.ndarray, sr: int, freq: float, q: float, gain_db: float) -> np.ndarray:
    if abs(gain_db) < 0.05 or freq <= 10.0 or freq >= sr * 0.45:
        return audio
    A = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * freq / sr
    alpha = math.sin(w0) / (2.0 * max(q, 0.15))
    cosw = math.cos(w0)
    b = np.array([1 + alpha * A, -2 * cosw, 1 - alpha * A], dtype=np.float64)
    a = np.array([1 + alpha / A, -2 * cosw, 1 - alpha / A], dtype=np.float64)
    b /= a[0]
    a /= a[0]
    return signal.filtfilt(b, a, audio, axis=0)


def compress_rms(
    audio: np.ndarray,
    sr: int,
    threshold_db: float = -20.0,
    ratio: float = 1.45,
    attack_ms: float = 28.0,
    release_ms: float = 180.0,
) -> tuple[np.ndarray, dict[str, Any]]:
    if ratio <= 1.01 or audio.shape[0] < 8:
        return audio, {"enabled": False, "reduction_max_db": 0.0}
    win = max(8, int(sr * 0.045))
    mono_sq = np.mean(np.square(audio), axis=1)
    kernel = np.ones(min(win, mono_sq.size), dtype=np.float64) / min(win, mono_sq.size)
    power = signal.convolve(mono_sq, kernel, mode="same")
    norm = signal.convolve(np.ones_like(mono_sq), kernel, mode="same")
    power = power / np.maximum(norm, 1e-12)
    lvl = 10.0 * np.log10(np.maximum(power, 1e-12))
    over = np.maximum(lvl - threshold_db, 0.0)
    red = over * (1.0 - 1.0 / ratio)
    target = 10.0 ** (-red / 20.0)
    att = math.exp(-1.0 / max(1.0, sr * attack_ms / 1000.0))
    rel = math.exp(-1.0 / max(1.0, sr * release_ms / 1000.0))
    step = 32
    n = target.size
    n_blocks = (n + step - 1) // step
    padded = np.pad(target, (0, n_blocks * step - n), mode="edge")
    block_min = padded.reshape(n_blocks, step).min(axis=1)
    env_b = np.empty(n_blocks, dtype=np.float64)
    prev = 1.0
    up = att**step
    down = rel**step
    for i in range(n_blocks):
        t_val = float(block_min[i])
        coef = up if t_val < prev else down
        prev = coef * prev + (1.0 - coef) * t_val
        env_b[i] = prev
    env = np.repeat(env_b, step)[:n]
    return audio * env[:, None], {
        "enabled": True,
        "reduction_max_db": round(float(np.max(red)), 2),
        "ratio": ratio,
        "threshold_db": threshold_db,
    }


def integrated_lufs(audio: np.ndarray, sr: int) -> float | None:
    if audio.shape[0] < int(sr * 0.4):
        return None
    if sr != 48000:
        g = math.gcd(int(sr), 48000)
        a = signal.resample_poly(audio.astype(np.float64), 48000 // g, int(sr) // g, axis=0)
    else:
        a = audio
    b1 = np.array([1.53512485958697, -2.69169618940638, 1.19839281085285])
    a1 = np.array([1.0, -1.69065929318241, 0.73248077421585])
    b2 = np.array([1.0, -2.0, 1.0])
    a2 = np.array([1.0, -1.99004745483398, 0.99007225036621])
    y = signal.lfilter(b2, a2, signal.lfilter(b1, a1, a, axis=0), axis=0)
    bs = int(0.4 * 48000)
    hop = int(0.1 * 48000)
    if y.shape[0] < bs:
        return None
    pw = [
        float(np.sum(np.mean(y[i : i + bs] * y[i : i + bs], axis=0)))
        for i in range(0, y.shape[0] - bs + 1, hop)
    ]
    pw_a = np.asarray(pw, dtype=np.float64)
    lk = -0.691 + 10.0 * np.log10(np.maximum(pw_a, 1e-12))
    m = lk > -70.0
    if not np.any(m):
        return -70.0
    gate = -0.691 + 10.0 * math.log10(max(float(np.mean(pw_a[m])), 1e-12)) - 10.0
    m2 = m & (lk > gate)
    if not np.any(m2):
        return float(lk[m][-1])
    return float(-0.691 + 10.0 * math.log10(float(np.mean(pw_a[m2]))))


def true_peak_db(audio: np.ndarray, oversample: int = 4) -> float:
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    n = audio.shape[0]
    if n < 32:
        return db(peak)
    block = 262144
    margin = 1024
    for start in range(0, n, block):
        a0 = max(0, start - margin)
        a1 = min(n, start + block + margin)
        try:
            up = signal.resample_poly(audio[a0:a1], oversample, 1, axis=0)
        except Exception:
            continue
        left = (start - a0) * oversample
        right = min(up.shape[0], left + (min(start + block, n) - start) * oversample)
        if right > left:
            peak = max(peak, float(np.max(np.abs(up[left:right]))))
    return db(peak)


def _intersample_envelope(x: np.ndarray, oversample: int = 4) -> np.ndarray:
    n = x.size
    env = np.empty(n, dtype=np.float64)
    block = 65536
    edge = 48
    for i in range(0, n, block):
        a = max(0, i - edge)
        b = min(n, i + block + edge)
        seg = np.ascontiguousarray(x[a:b], dtype=np.float64)
        up = signal.resample_poly(seg, oversample, 1)
        groups = seg.size
        need = groups * oversample
        if up.size < need:
            up = np.pad(up, (0, need - up.size))
        else:
            up = up[:need]
        pk = np.maximum(np.max(np.abs(up.reshape(groups, oversample)), axis=1), np.abs(seg))
        take = min(block, n - i)
        env[i : i + take] = pk[(i - a) : (i - a) + take]
    return env


def limiter_true_peak(
    audio: np.ndarray,
    sr: int,
    ceiling_db: float = -1.0,
    lookahead_ms: float = 5.0,
    release_ms: float = 60.0,
) -> np.ndarray:
    ceiling = 10.0 ** (ceiling_db / 20.0)
    n, ch = audio.shape
    look = max(1, int(sr * lookahead_ms / 1000.0))
    rel = math.exp(-1.0 / max(1.0, sr * release_ms / 1000.0))
    req = np.ones(n, dtype=np.float64)
    for c in range(ch):
        env = _intersample_envelope(audio[:, c], 4)
        req = np.minimum(req, ceiling / np.maximum(env, 1e-12))
    pad = np.pad(req, (look, look), mode="edge")
    smoothed = np.empty(n, dtype=np.float64)
    win = 2 * look + 1
    step = 4096
    for i in range(0, n, step):
        j = min(n, i + step)
        view = pad[i : j + win - 1]
        windows = np.lib.stride_tricks.as_strided(
            view, shape=(j - i, win), strides=(view.strides[0], view.strides[0])
        )
        smoothed[i:j] = windows.min(axis=1)
    prev = 1.0
    for i in range(n):
        if smoothed[i] > prev:
            smoothed[i] = rel * prev + (1.0 - rel) * smoothed[i]
        prev = float(smoothed[i])
    out = audio * np.minimum(smoothed, 1.0)[:, None]
    tp = true_peak_db(out)
    if tp > ceiling_db + 0.02:
        out *= 10.0 ** ((ceiling_db - tp) / 20.0)
    return out


def normalize_lufs(audio: np.ndarray, sr: int, target: float) -> tuple[np.ndarray, float | None]:
    measured = integrated_lufs(audio, sr)
    if measured is None:
        return audio, None
    gain_db = max(-24.0, min(24.0, target - measured))
    return audio * (10.0 ** (gain_db / 20.0)), measured


def limit_and_normalize(
    audio: np.ndarray,
    sr: int,
    target_lufs: float | None = -14.0,
    ceiling_dbtp: float = -1.0,
    glue: bool = True,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Compresor suave, despues LUFS, al final true-peak. Nunca limitar antes de normalizar."""
    out = audio
    info: dict[str, Any] = {"target_lufs": target_lufs, "ceiling_dbtp": ceiling_dbtp, "glue": glue}
    if glue and target_lufs is not None:
        out, comp = compress_rms(out, sr, threshold_db=-20.0, ratio=1.45)
        info["compressor"] = comp
    if target_lufs is not None:
        out, before = normalize_lufs(out, sr, target_lufs)
        info["lufs_before"] = None if before is None else round(before, 2)
    out = limiter_true_peak(out, sr, ceiling_dbtp)
    after = integrated_lufs(out, sr)
    info["lufs_after"] = None if after is None else round(after, 2)
    info["true_peak_dbtp"] = round(true_peak_db(out), 2)
    if target_lufs is not None and after is not None and info["true_peak_dbtp"] < ceiling_dbtp - 0.25:
        gap = target_lufs - after
        if gap > 0.6:
            boost = min(gap, ceiling_dbtp - 0.15 - info["true_peak_dbtp"])
            if boost > 0.05:
                out *= 10.0 ** (boost / 20.0)
                out = limiter_true_peak(out, sr, ceiling_dbtp)
                info["lufs_trim_recovered_db"] = round(boost, 2)
                again = integrated_lufs(out, sr)
                info["lufs_after"] = None if again is None else round(again, 2)
                info["true_peak_dbtp"] = round(true_peak_db(out), 2)
    return out, info


def dither_24(audio: np.ndarray) -> np.ndarray:
    rng_a = np.random.default_rng(0xA2D10)
    rng_b = np.random.default_rng(0xB2D10)
    tpdf = rng_a.random(audio.shape) + rng_b.random(audio.shape) - 1.0
    return np.clip(audio + tpdf / 8388608.0, -1.0, 1.0)


def limpieza_exhaustiva(
    audio: np.ndarray,
    sr: int,
    preset: str = "equilibrada",
    target_lufs: float = -14.0,
    ceiling_dbtp: float = -1.0,
) -> tuple[np.ndarray, dict[str, Any]]:
    y = remove_dc(audio)
    y, clk = declick_conservative(y, sr)
    y, spec = limpieza_espectral(y, sr, preset=preset)
    y = highpass(y, sr, 25.0)
    y = peaking_eq(y, sr, 230.0, 0.9, -0.4)
    y = peaking_eq(y, sr, 3200.0, 1.0, 0.3)
    y, master = limit_and_normalize(y, sr, target_lufs=target_lufs, ceiling_dbtp=ceiling_dbtp, glue=True)
    return y, {"preset": preset, "declick": clk, "spectral": spec, "master": master}


def _band_db(audio: np.ndarray, sr: int, lo: float, hi: float) -> float | None:
    hi = min(hi, sr * 0.49)
    if hi <= lo + 10 or audio.shape[0] < 128:
        return None
    sos = signal.butter(4, [lo, hi], btype="bandpass", fs=sr, output="sos")
    y = signal.sosfiltfilt(sos, audio, axis=0)
    return round(db(float(np.sqrt(np.mean(y * y)))), 1)


def _click_count(x: np.ndarray) -> int:
    med = signal.medfilt(x, kernel_size=5)
    resid = np.abs(x - med)
    center = float(np.median(resid))
    mad = float(1.4826 * np.median(np.abs(resid - center)))
    p95 = float(np.percentile(resid, 95))
    scale = max(mad, 0.45 * p95, 1e-6)
    return int(np.sum(resid > center + 6.0 * scale))


def analizar(audio: np.ndarray, sr: int, info: Any, path: Path) -> dict[str, Any]:
    n, ch = audio.shape
    lufs = integrated_lufs(audio, sr)
    report: dict[str, Any] = {
        "archivo": path.name,
        "duracion_s": round(n / sr, 2),
        "samplerate": sr,
        "canales": ch,
        "formato": f"{getattr(info, 'format', '?')} / {getattr(info, 'subtype', '?')}",
        "pico_dbfs": round(db(float(np.max(np.abs(audio)))), 2),
        "true_peak_dbtp": round(true_peak_db(audio), 2),
        "lufs_integrado": None if lufs is None else round(lufs, 2),
        "offset_dc": [round(float(np.mean(audio[:, c])), 6) for c in range(ch)],
        "muestras_clipeadas": int(np.count_nonzero(np.abs(audio) >= 0.999)),
        "clics_aprox": _click_count(audio[:, 0]),
    }
    if ch >= 2:
        left, right = audio[:, 0], audio[:, 1]
        denom = math.sqrt(float(np.dot(left, left) * np.dot(right, right))) + 1e-12
        report["correlacion_estereo"] = round(float(np.dot(left, right) / denom), 3)
    report["bandas_dbfs"] = {}
    for lo, hi, name in (
        (20, 120, "sub_bajo"),
        (120, 500, "bajo_medio"),
        (500, 2000, "medio"),
        (2000, 6000, "presencia"),
        (6000, 18000, "aire"),
    ):
        val = _band_db(audio, sr, lo, hi)
        if val is not None:
            report["bandas_dbfs"][name] = val
    bs = max(1, int(sr * 0.05))
    nb = n // bs
    if nb >= 8:
        rms = np.sqrt(np.mean(np.square(audio[: nb * bs].reshape(nb, bs, ch)), axis=(1, 2)))
        rms_db = 20.0 * np.log10(np.maximum(rms, 1e-12))
        report["rango_dinamico_db"] = round(float(np.percentile(rms_db, 95) - np.percentile(rms_db, 10)), 1)
    else:
        report["rango_dinamico_db"] = None

    n_fft = 4096 if n >= 4096 else 1024
    freqs, _, zxx = signal.stft(
        audio[:, 0], fs=sr, window="hann", nperseg=n_fft, noverlap=n_fft * 3 // 4, boundary="zeros", padded=True
    )
    mag = np.abs(zxx).astype(np.float32)
    median_mag = np.median(mag, axis=1)
    std_db = np.std(20.0 * np.log10(np.maximum(mag, 1e-12)), axis=1)
    noise = _noise_floor(mag)
    protect = _protect_musical(freqs, median_mag, _f0_track(audio[:, 0], sr))
    hits: list[tuple[float, float]] = []
    k0 = max(8, int(np.searchsorted(freqs, 55.0)))
    for k in range(k0, len(freqs) - 8):
        if freqs[k] > 16000 or k in protect:
            continue
        local = _lobe_neighborhood(median_mag, k)
        if local.size < 3:
            continue
        prom = float(median_mag[k] / (float(np.median(local)) + 1e-12))
        tight = 5.0 if freqs[k] < 400 else 2.2
        std_lim = 9.0 if freqs[k] < 400 else 13.0
        if prom < tight or float(std_db[k]) > std_lim + (6.0 if prom >= tight * 1.8 else 0.0):
            continue
        present = float(np.mean(mag[k] > noise[k] * np.float32(10.0 ** (4.0 / 20.0))))
        if present < 0.22:
            continue
        hits.append((prom, float(freqs[k])))
    hits.sort(reverse=True)
    report["sospecha_lineas"] = len(hits)
    report["frecuencias_hz"] = [round(freq, 1) for _prom, freq in hits[:8]]
    report["piso_ruido_dbfs_aprox"] = round(db(float(np.median(noise))), 1)
    return report


def imprimir_informe(r: dict[str, Any]) -> None:
    print("\n" + "=" * 62)
    print(f"  ANALISIS — {r['archivo']}")
    print("=" * 62)
    print(f"  {r['formato']} | {r['samplerate']} Hz | {r['canales']} ch | {r['duracion_s']} s")
    print(f"  Pico {r['pico_dbfs']} dBFS | True peak {r['true_peak_dbtp']} dBTP | LUFS {r['lufs_integrado']}")
    print(f"  Rango dinamico {r['rango_dinamico_db']} dB | DC {r['offset_dc']} | Clipping {r['muestras_clipeadas']}")
    if "correlacion_estereo" in r:
        print(f"  Correlacion estereo {r['correlacion_estereo']}")
    for name, val in r.get("bandas_dbfs", {}).items():
        print(f"    {name:<12} {val} dBFS")
    nivel = "alta" if r["sospecha_lineas"] >= 3 else ("media" if r["sospecha_lineas"] else "sin indicios")
    print(f"  Piso de ruido {r['piso_ruido_dbfs_aprox']} dBFS | Clics ~{r['clics_aprox']}")
    print(f"  Rayas estables: {r['sospecha_lineas']} ({nivel}) {r['frecuencias_hz']}")
    print("  El audio no se ha modificado.")
    print("=" * 62)


def write_wav(path: Path, audio: np.ndarray, sr: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = dither_24(audio)
    try:
        sf.write(str(path), data, sr, subtype="PCM_24")
    except Exception:
        sf.write(str(path), data, sr, subtype="PCM_16")


def _tone_db(y: np.ndarray, sr: int, freq: float) -> float:
    spec = np.fft.rfft(y * np.hanning(y.size))
    freqs = np.fft.rfftfreq(y.size, 1.0 / sr)
    k = int(np.argmin(np.abs(freqs - freq)))
    return db(float(np.abs(spec[k])))


def _demo_signal(sr: int = 44100) -> np.ndarray:
    n = sr * 2
    t = np.arange(n, dtype=np.float64) / sr
    music = 0.22 * np.sin(2 * math.pi * 220 * t) + 0.11 * np.sin(2 * math.pi * 440 * t)
    watermark = 0.07 * np.sin(2 * math.pi * 3150 * t)
    rng = np.random.default_rng(7)
    dirty = music + watermark + rng.normal(0.0, 0.012, size=n)
    dirty[sr] += 0.95
    dirty[sr + 1] -= 0.7
    return np.column_stack((dirty, dirty * 0.97))


def run_selftest() -> int:
    sr = 44100
    stereo = _demo_signal(sr)
    clicked, clk = declick_conservative(stereo, sr)
    assert 0 < sum(clk["repaired_samples_per_channel"]) < 400, clk
    before_line = _tone_db(clicked[:, 0], sr, 3150)
    before_harm = _tone_db(clicked[:, 0], sr, 440)
    spec_audio, spec = limpieza_espectral(clicked, sr, preset="equilibrada")
    line_drop = before_line - _tone_db(spec_audio[:, 0], sr, 3150)
    harm_drop = before_harm - _tone_db(spec_audio[:, 0], sr, 440)
    assert line_drop >= 8.0, line_drop
    assert harm_drop < 1.5, harm_drop
    assert spec["artificial_noise_injected"] is False
    assert spec["music_guard_blends"] <= 2
    cleaned, report = limpieza_exhaustiva(stereo, sr, preset="equilibrada", target_lufs=-16.0, ceiling_dbtp=-1.0)
    tp = true_peak_db(cleaned)
    assert tp <= -0.85, tp
    info_a = analizar(stereo, sr, type("I", (), {"format": "WAV", "subtype": "FLOAT"})(), Path("muestra.wav"))
    assert info_a["clics_aprox"] > 0
    assert info_a["sospecha_lineas"] >= 1, info_a
    assert any(abs(f - 3150) < 40 for f in info_a["frecuencias_hz"]), info_a["frecuencias_hz"]
    print(
        f"selftest ok line_drop={line_drop:.1f} dB harm_drop={harm_drop:.1f} dB "
        f"tp={tp:.2f} clicks={clk['repaired_samples_per_channel']} lines={spec['lines_cut']} "
        f"lufs={report['master']['lufs_after']}"
    )
    return 0


def limpiar_y_masterizar_cli() -> None:
    print("\n--- LIMPIEZA EXHAUSTIVA + MASTER (principal) ---")
    print("  Presets: pura (minima intervencion) | equilibrada | exhaustiva")
    src = pedir_ruta("Ruta del archivo ORIGINAL: ", True)
    raw_dst = input("Ruta de SALIDA del WAV procesado: ").strip().strip('"').strip("'")
    while not raw_dst.lower().endswith(".wav"):
        print("  [!] La salida tiene que ser .wav (PCM 24 bit).")
        raw_dst = input("Ruta de SALIDA (.wav): ").strip().strip('"').strip("'")
    dst = Path(raw_dst).expanduser()
    preset = input("Preset [equilibrada]: ").strip().lower() or "equilibrada"
    if preset not in PRESETS:
        print("  [!] Preset desconocido, uso equilibrada.")
        preset = "equilibrada"
    lufs_raw = input("LUFS objetivo [-14]: ").strip()
    ceil_raw = input("Techo true-peak dBTP [-1.0]: ").strip()
    audio, sr, _info, note = load_audio(src)
    if note:
        print(f"  [i] {note}")
    if audio.shape[1] > 2:
        print("  [i] Mas de 2 canales: se procesan los dos primeros.")
        audio = audio[:, :2]
    print(f"  [i] {sr} Hz, {audio.shape[1]} ch, {audio.shape[0] / sr:.1f} s")
    cleaned, report = limpieza_exhaustiva(
        audio,
        sr,
        preset=preset,
        target_lufs=float(lufs_raw) if lufs_raw else -14.0,
        ceiling_dbtp=float(ceil_raw) if ceil_raw else -1.0,
    )
    write_wav(dst, cleaned, sr)
    spec = report["spectral"]
    master = report["master"]
    print(
        f"  [ok] Rayas {spec.get('lines_cut')} | bins intactos {spec.get('intact_band_delta_db')} dB | "
        f"guard {spec.get('music_guard_blends')}"
    )
    print(
        f"  [ok] Declick {report['declick']['repaired_samples_per_channel']} | "
        f"LUFS {master.get('lufs_after')} | true-peak {master.get('true_peak_dbtp')} dBTP"
    )
    print(f"  [OK] Guardado {dst}\n")


def analizar_cli() -> None:
    print("\n--- ANALISIS SIN LIMPIEZA ---")
    src = pedir_ruta("Ruta del archivo a analizar (.wav/.mp3): ", True)
    raw = input("Ruta del informe .txt (vacio = junto al original): ").strip().strip('"').strip("'")
    audio, sr, info, note = load_audio(src)
    if note:
        print(f"  [i] {note}")
    if audio.shape[1] > 2:
        audio = audio[:, :2]
    report = analizar(audio, sr, info, src)
    imprimir_informe(report)
    out = Path(raw).expanduser() if raw else src.with_name(src.stem + "_analisis.txt")
    if out.suffix.lower() != ".txt":
        out = out.with_suffix(".txt")
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as fh:
        for key, val in report.items():
            fh.write(f"{key}: {val}\n")
    print(f"  [OK] Informe en {out}\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"{APP} v{VERSION}")
    parser.add_argument("--clean", action="store_true")
    parser.add_argument("--analyze", action="store_true")
    parser.add_argument("--selftest", action="store_true")
    parser.add_argument("--src", type=str)
    parser.add_argument("--dst", type=str)
    parser.add_argument("--report", type=str)
    parser.add_argument("--preset", default="equilibrada", choices=sorted(PRESETS))
    parser.add_argument("--lufs", type=float, default=-14.0)
    parser.add_argument("--ceiling", type=float, default=-1.0)
    args = parser.parse_args(argv)
    if args.selftest:
        return run_selftest()
    if args.clean:
        if not args.src or not args.dst:
            print("Hacen falta --src y --dst.")
            return 2
        audio, sr, _info, note = load_audio(Path(args.src).expanduser())
        if note:
            print(note)
        if audio.shape[1] > 2:
            audio = audio[:, :2]
        cleaned, report = limpieza_exhaustiva(
            audio, sr, preset=args.preset, target_lufs=args.lufs, ceiling_dbtp=args.ceiling
        )
        write_wav(Path(args.dst).expanduser(), cleaned, sr)
        print(Path(args.dst).expanduser())
        print(report["spectral"])
        print(report["master"])
        return 0
    if args.analyze:
        if not args.src:
            print("Hace falta --src.")
            return 2
        src = Path(args.src).expanduser()
        audio, sr, info, _note = load_audio(src)
        report = analizar(audio, sr, info, src)
        imprimir_informe(report)
        if args.report:
            out = Path(args.report).expanduser()
            out.parent.mkdir(parents=True, exist_ok=True)
            with out.open("w", encoding="utf-8") as fh:
                for key, val in report.items():
                    fh.write(f"{key}: {val}\n")
        return 0
    if not sys.stdin.isatty():
        parser.print_help()
        return 0
    print(f"\n{APP} v{VERSION}")
    print("Limpieza exhaustiva con la menor perdida de calidad, o analisis sin tocar el archivo.\n")
    while True:
        print("  1) Limpiar + masterizar  (principal: pide original y salida)")
        print("  2) Analizar sin limpiar  (.wav / .mp3)")
        print("  3) Salir")
        try:
            op = input("Opcion: ").strip()
            if op == "1":
                limpiar_y_masterizar_cli()
            elif op == "2":
                analizar_cli()
            elif op == "3":
                return 0
            else:
                print("  [!] Opcion no valida")
        except Exception as exc:
            print(f"  [ERROR] {exc}")


if __name__ == "__main__":
    raise SystemExit(main())
