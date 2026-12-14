import { AUDIO, FRAME_SAMPLES } from '@walkie/protocol';

export function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]!));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function int16ToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i]! / 0x8000;
  return out;
}

/**
 * Streaming linear-interpolation resampler. It keeps its position between
 * chunks, so frames resampled one by one join without clicks.
 */
export class Resampler {
  private readonly step: number;
  private pos = 0;
  private last = 0;

  constructor(
    readonly fromRate: number,
    readonly toRate: number,
  ) {
    this.step = fromRate / toRate;
  }

  reset(): void {
    this.pos = 0;
    this.last = 0;
  }

  process(input: Float32Array): Float32Array {
    if (this.fromRate === this.toRate || input.length === 0) return input;
    const out = new Float32Array(Math.ceil((input.length + 1) / this.step) + 1);
    let n = 0;
    // Position -1 refers to the last sample of the previous chunk.
    while (this.pos < input.length - 1) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = i < 0 ? this.last : input[i]!;
      const b = input[i + 1]!;
      out[n++] = a + (b - a) * frac;
      this.pos += this.step;
    }
    this.pos -= input.length;
    this.last = input[input.length - 1]!;
    return out.subarray(0, n);
  }
}

/**
 * Automatic gain for speech, so every message is heard at about the same
 * loudness whatever the phone's microphone or how far away it is held.
 *
 * Gain only rises on frames that stand out from the room's background, it is
 * capped so the background is never lifted above NOISE_CEILING_DB, and it
 * drops at once before anything would clip. It persists between messages, so
 * the second message starts at the right level.
 */
export class AutoGain {
  static readonly TARGET_DB = -20;
  static readonly MAX_GAIN_DB = 30;
  static readonly MIN_GAIN_DB = -10;
  static readonly NOISE_CEILING_DB = -38;
  static readonly PEAK_LIMIT = 0.9;
  /** How far above the background a frame must be to count as speech. */
  static readonly SPEECH_MARGIN_DB = 9;

  private gainDb = 0;
  private noiseDb: number | null = null;

  get currentGainDb(): number {
    return this.gainDb;
  }

  /** Applies the gain to one frame in place. */
  process(frame: Float32Array): void {
    const n = frame.length;
    if (n === 0) return;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += frame[i]! * frame[i]!;
    const levelDb = 10 * Math.log10(sum / n + 1e-12);

    // Background level: eases towards quieter frames and creeps up slowly
    // (1.25 dB/s), so the pauses between words keep it honest. Near-silent
    // frames (a muted mic, the first samples) say nothing about the room.
    if (levelDb > -80) {
      if (this.noiseDb === null) this.noiseDb = levelDb;
      else if (levelDb < this.noiseDb) this.noiseDb += (levelDb - this.noiseDb) * 0.3;
      else this.noiseDb += 0.05;
    }
    const noiseDb = this.noiseDb ?? -80;

    // The estimate follows the quiet end of the background; its average sits about 4 dB higher.
    const ceiling = Math.max(0, Math.min(AutoGain.MAX_GAIN_DB, AutoGain.NOISE_CEILING_DB - (noiseDb + 4)));
    let next = this.gainDb;
    if (levelDb > noiseDb + AutoGain.SPEECH_MARGIN_DB) {
      const wanted = Math.max(AutoGain.MIN_GAIN_DB, Math.min(AutoGain.TARGET_DB - levelDb, ceiling));
      // Down at once, up by at most 1 dB per 40 ms frame.
      next = wanted < next ? wanted : Math.min(wanted, next + 1);
    } else if (next > ceiling) {
      next = ceiling;
    }

    // Ramp across the frame so gain changes don't click.
    const from = 10 ** (this.gainDb / 20);
    const to = 10 ** (next / 20);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const value = frame[i]! * (from + ((to - from) * (i + 1)) / n);
      frame[i] = value;
      peak = Math.max(peak, Math.abs(value));
    }
    if (peak > AutoGain.PEAK_LIMIT) {
      const scale = AutoGain.PEAK_LIMIT / peak;
      for (let i = 0; i < n; i++) frame[i] = frame[i]! * scale;
      next += 20 * Math.log10(scale);
    }
    this.gainDb = next;
  }
}

/** Collects samples and hands out fixed 40 ms frames for the socket. */
export class Framer {
  private buffer = new Float32Array(FRAME_SAMPLES);
  private filled = 0;

  /** shape, if given, processes each frame in place before it is sent (e.g. AutoGain). */
  constructor(
    private readonly onFrame: (frame: ArrayBuffer) => void,
    private readonly shape?: (frame: Float32Array) => void,
  ) {}

  push(samples: Float32Array): void {
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(FRAME_SAMPLES - this.filled, samples.length - offset);
      this.buffer.set(samples.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === FRAME_SAMPLES) {
        this.shape?.(this.buffer);
        this.onFrame(floatToInt16(this.buffer).buffer as ArrayBuffer);
        this.filled = 0;
      }
    }
  }

  /** Sends whatever is left as a short final frame. */
  flush(): void {
    if (this.filled > 0) {
      const rest = this.buffer.subarray(0, this.filled);
      this.shape?.(rest);
      this.onFrame(floatToInt16(rest).buffer as ArrayBuffer);
    }
    this.filled = 0;
  }
}

/** True for a frame of exact zeros: what a muted or busy microphone delivers, as opposed to a quiet room. */
export function isDigitalSilence(frame: ArrayBuffer): boolean {
  const samples = new Int16Array(frame);
  for (let i = 0; i < samples.length; i++) if (samples[i] !== 0) return false;
  return samples.length > 0;
}

export const msToSamples = (ms: number) => Math.round((ms / 1000) * AUDIO.sampleRate);
