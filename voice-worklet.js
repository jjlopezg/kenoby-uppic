"use strict";

// Collect contiguous 20 ms frames without playing the microphone through the speakers.
class UpicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(320);
    this.offset = 0;
  }
  process(inputs) {
    const samples = inputs[0][0];
    if (!samples) return true;
    for (const sample of samples) {
      this.frame[this.offset++] = sample;
      if (this.offset === this.frame.length) {
        this.port.postMessage({ samples: this.frame, time: currentTime }, [this.frame.buffer]);
        this.frame = new Float32Array(320);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("upic-capture", UpicCapture);
