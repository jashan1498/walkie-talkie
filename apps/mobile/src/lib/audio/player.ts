import { AudioContext, type AudioBufferSourceNode } from 'react-native-audio-api';
import { AUDIO } from '@walkie/protocol';
import { int16ToFloat, Resampler } from './pcm';

/** How much audio to buffer before playing live speech, to ride out network jitter. */
const JITTER_BUFFER_S = 0.15;
/** Saved clips are fed to the player in chunks of this many samples. */
const CLIP_CHUNK = AUDIO.sampleRate / 2;

/**
 * Plays 16 kHz PCM16 audio gaplessly, both for live frames as they arrive
 * and for saved messages. Uses the Web Audio API, which
 * react-native-audio-api implements natively on iOS and Android.
 */
export class Player {
  private context: AudioContext | null = null;
  private resampler: Resampler | null = null;
  private nextTime = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private clipDone: (() => void) | null = null;
  private clipTimer: ReturnType<typeof setTimeout> | null = null;

  private get ctx(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
      this.resampler = new Resampler(AUDIO.sampleRate, this.context.sampleRate);
    }
    return this.context;
  }

  /** Resumes output if the OS suspended it (after a phone call, for example). */
  async unlock(): Promise<void> {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  /** Starts a new stream: forget timing and resampler state from the last one. */
  beginStream(): void {
    this.stop();
  }

  /** Queues one live frame right after the previous one. */
  enqueue(frame: ArrayBuffer | Int16Array): void {
    const ctx = this.ctx;
    const pcm = frame instanceof Int16Array ? frame : new Int16Array(frame);
    const samples = this.resampler!.process(int16ToFloat(pcm));
    if (samples.length === 0) return;

    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    // First frame, or the network stalled and we ran dry: re-buffer a little.
    if (this.nextTime < ctx.currentTime + 0.02) this.nextTime = ctx.currentTime + JITTER_BUFFER_S;
    source.start(this.nextTime);
    this.nextTime += buffer.duration;

    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }

  /** Plays a saved transmission. Resolves when it ends or is interrupted by stop(). */
  playClip(pcm: Int16Array): Promise<void> {
    this.stop();
    for (let i = 0; i < pcm.length; i += CLIP_CHUNK) this.enqueue(pcm.subarray(i, i + CLIP_CHUNK));
    const remainingMs = Math.max(0, (this.nextTime - this.ctx.currentTime) * 1000);
    return new Promise((resolve) => {
      this.clipDone = resolve;
      this.clipTimer = setTimeout(() => this.finishClip(), remainingMs + 50);
    });
  }

  /** Silences everything that is queued. */
  stop(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    }
    this.sources.clear();
    this.nextTime = 0;
    this.resampler?.reset();
    this.finishClip();
  }

  private finishClip(): void {
    if (this.clipTimer) clearTimeout(this.clipTimer);
    this.clipTimer = null;
    const done = this.clipDone;
    this.clipDone = null;
    done?.();
  }
}
