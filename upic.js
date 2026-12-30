"use strict";

// Speaker-dependent, isolated-word recognizer. All audio stays in this tab until
// two of the three locally enrolled templates match a completed wake utterance.
const Upic = (() => {
  const size = 320; // 20 ms, mono, 16 kHz
  const bands = 24;
  const windowFn = Float32Array.from({ length: size }, (_, i) =>
    0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
  const bins = Array.from({ length: 136 }, (_, i) => {
    const position = (bands + 1) * Math.log1p(i * 50 / 700) / Math.log1p(6800 / 700);
    return { coeff: 2 * Math.cos(2 * Math.PI * i / size), left: Math.floor(position), weight: position % 1 };
  });

  // Log mel-band spectrum, normalized per frame to reduce microphone gain differences.
  function features(frame) {
    const signal = frame.map((sample, i) => (sample - 0.96 * (frame[i - 1] || 0)) * windowFn[i]);
    const energy = new Float64Array(bands + 2);
    for (const { coeff, left, weight } of bins) {
      let a = 0, b = 0;
      for (let i = 0; i < size; i++) {
        const value = signal[i] + coeff * a - b;
        b = a;
        a = value;
      }
      const power = a * a + b * b - coeff * a * b;
      energy[left] += power * (1 - weight);
      energy[left + 1] += power * weight;
    }
    const floor = Math.max(1e-10, Math.max(...energy) * 0.0001);
    const vector = Array.from(energy.slice(1, -1), n => Math.log(Math.max(floor, n)));
    const mean = vector.reduce((a, b) => a + b) / bands;
    const norm = Math.hypot(...vector.map(n => n - mean)) || 1;
    return vector.map(n => Math.round(1000 * (n - mean) / norm) / 1000);
  }

  // Banded dynamic time warping tolerates moderately different speaking speeds.
  function distance(a, b) {
    if (Math.max(a.length, b.length) > 1.65 * Math.min(a.length, b.length)) return Infinity;
    let prev = new Float64Array(b.length + 1).fill(Infinity);
    prev[0] = 0;
    for (let i = 1; i <= a.length; i++) {
      const row = new Float64Array(b.length + 1).fill(Infinity);
      for (let j = 1; j <= b.length; j++) {
        if (Math.abs(i / a.length - j / b.length) > 0.24) continue;
        let cost = 1;
        for (let k = 0; k < bands; k++) cost -= a[i - 1][k] * b[j - 1][k];
        row[j] = cost + Math.min(prev[j - 1], prev[j] + 0.08, row[j - 1] + 0.08);
      }
      prev = row;
    }
    return 2 * prev[b.length] / (a.length + b.length);
  }

  function valid(templates) {
    return Array.isArray(templates) && templates.length === 3 && templates.every(sample =>
      Array.isArray(sample) && sample.length >= 9 && sample.length <= 80 && sample.every(frame =>
        Array.isArray(frame) && frame.length === bands && frame.every(Number.isFinite)));
  }

  class Detector {
    constructor(templates = []) {
      this.templates = templates;
      if (templates.length === 3) {
        const [a, b, c] = templates;
        const spread = (distance(a, b) + distance(a, c) + distance(b, c)) / 3;
        this.threshold = Math.min(0.30, Math.max(0.15, spread * 1.35 + 0.04));
      }
      this.noise = 0.003;
      this.reset();
    }

    reset() {
      this.remaining = 0;
      this.frames = [];
      this.quiet = 0;
      this.lowest = Infinity;
      this.tooLong = false;
    }

    push(frame) {
      let energy = 0;
      for (const sample of frame) energy += sample * sample;
      const rms = Math.sqrt(energy / size);
      const loud = rms > Math.max(0.008, this.noise * (this.frames.length ? 2 : 3.5));
      if (!loud) this.noise += (rms - this.noise) * 0.04;
      const command = this.remaining > 0;
      if (!this.frames.length && !loud) {
        if (command && --this.remaining === 0) return { type: "timeout" };
        return;
      }
      this.quiet = loud ? 0 : this.quiet + 1;
      // Re-estimate the background if steady noise prevents the end of a word.
      // Never use a long utterance as an activation, even if its tail resembles Upic.
      if (!command && this.frames.length === 96) {
        this.noise = Math.max(this.noise, this.lowest);
        this.frames = [];
        this.lowest = Infinity;
        this.tooLong = true;
      }
      this.lowest = Math.min(this.lowest, rms);
      this.frames.push(frame);
      if (this.quiet < (command ? 38 : 16) && !(command && this.frames.length === 400)) return;

      const speech = this.frames.slice(0, this.frames.length - this.quiet);
      const tooLong = this.tooLong;
      this.reset();
      if (command) return speech.length >= 9 ? { type: "command", speech } : { type: "timeout" };
      if (tooLong || speech.length < 9 || speech.length > 80) return { type: "rejected" };
      const sample = speech.map(features);
      if (this.templates.length < 3) return { type: "sample", sample };
      const scores = this.templates.map(ref => distance(sample, ref)).sort((a, b) => a - b);
      if (scores[1] > this.threshold) return { type: "rejected" };
      this.remaining = 250; // Five seconds to begin exactly one command.
      return { type: "wake" };
    }
  }

  function wav(frames) {
    const bytes = frames.length * size * 2;
    const view = new DataView(new ArrayBuffer(44 + bytes));
    const text = (offset, value) => [...value].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
    const u32 = (offset, value) => view.setUint32(offset, value, true);
    text(0, "RIFF"); u32(4, bytes + 36); text(8, "WAVEfmt "); u32(16, 16);
    view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    u32(24, 16000); u32(28, 32000);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, "data"); u32(40, bytes);
    let offset = 44;
    for (const frame of frames) {
      for (const sample of frame) {
        view.setInt16(offset, Math.max(-32768, Math.min(32767, sample * 32767)), true);
        offset += 2;
      }
    }
    return new Blob([view.buffer], { type: "audio/wav" });
  }
  return { Detector, valid, distance, wav };
})();

if (typeof module !== "undefined") module.exports = Upic;
