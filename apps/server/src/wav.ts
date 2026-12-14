import { AUDIO, WAV_HEADER_BYTES } from '@walkie/protocol';

/** Wraps raw PCM16 mono audio in a 44-byte WAV header so any player can open it. */
export function pcmToWav(pcm: Buffer, sampleRate: number = AUDIO.sampleRate): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  const byteRate = sampleRate * AUDIO.channels * AUDIO.bytesPerSample;

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(AUDIO.channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(AUDIO.channels * AUDIO.bytesPerSample, 32); // block align
  header.writeUInt16LE(AUDIO.bytesPerSample * 8, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

export function pcmDurationMs(bytes: number): number {
  return Math.round((bytes / (AUDIO.sampleRate * AUDIO.bytesPerSample * AUDIO.channels)) * 1000);
}
