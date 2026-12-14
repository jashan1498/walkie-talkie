import { PermissionsAndroid, Platform } from 'react-native';
import { AudioManager, AudioRecorder } from 'react-native-audio-api';
import { AUDIO, FRAME_SAMPLES } from '@walkie/protocol';
import { AutoGain, Framer, Resampler } from './pcm';

let sessionConfigured = false;

/**
 * Sets up the iOS audio session for push-to-talk: record and play, loud
 * speaker by default, Bluetooth headsets allowed. Android needs nothing here.
 */
export function configureAudioSession(): void {
  if (sessionConfigured) return;
  sessionConfigured = true;
  AudioManager.setSystemOptions({
    ios: {
      category: 'playAndRecord',
      mode: 'default',
      options: ['defaultToSpeaker', 'allowBluetoothHFP', 'allowBluetoothA2DP'],
    },
  });
}

let micAllowed = false;

/**
 * Asks for the microphone once. iOS would prompt on first use anyway, but
 * Android only grants it through an explicit runtime request: without this the
 * recorder fails with "Failed to open audio stream". Android uses React
 * Native's own PermissionsAndroid, the standard route there.
 */
export async function ensureMicPermission(): Promise<boolean> {
  if (micAllowed) return true;
  if (Platform.OS === 'android') {
    const mic = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
    micAllowed = (await PermissionsAndroid.check(mic)) || (await PermissionsAndroid.request(mic)) === PermissionsAndroid.RESULTS.GRANTED;
    return micAllowed;
  }
  let status = await AudioManager.checkRecordingPermissions();
  if (status !== 'Granted') status = await AudioManager.requestRecordingPermissions();
  micAllowed = status === 'Granted';
  return micAllowed;
}

/**
 * Captures the mic as 16 kHz mono PCM16 frames of 40 ms, with automatic gain
 * so quiet microphones still reach the others at a normal level.
 */
export class Microphone {
  private recorder: AudioRecorder | null = null;
  private readonly gain = new AutoGain();
  private framer: Framer | null = null;
  private resampler: Resampler | null = null;

  private starting: Promise<void> | null = null;

  /** Starts capturing. stop() waits for a start that is still in progress. */
  start(onFrame: (frame: ArrayBuffer) => void): Promise<void> {
    this.starting = this.doStart(onFrame);
    return this.starting;
  }

  private async doStart(onFrame: (frame: ArrayBuffer) => void): Promise<void> {
    configureAudioSession();
    this.recorder ??= new AudioRecorder();
    this.framer = new Framer(onFrame, (frame) => this.gain.process(frame));
    this.resampler = null;

    const result = this.recorder.onAudioReady(
      { sampleRate: AUDIO.sampleRate, bufferLength: FRAME_SAMPLES, channelCount: 1 },
      ({ buffer }) => {
        const samples = buffer.getChannelData(0);
        // The device may not honour 16 kHz; resample if it didn't.
        if (buffer.sampleRate !== AUDIO.sampleRate) {
          if (this.resampler?.fromRate !== buffer.sampleRate) {
            this.resampler = new Resampler(buffer.sampleRate, AUDIO.sampleRate);
          }
          this.framer?.push(this.resampler.process(samples));
        } else {
          this.framer?.push(samples);
        }
      },
    );
    if (result.status === 'error') throw new Error(result.message);

    const started = await this.recorder.start();
    if (started.status === 'error') throw new Error(started.message);
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => undefined);
    this.starting = null;
    if (!this.recorder) return;
    if (this.recorder.isRecording()) await this.recorder.stop();
    this.recorder.clearOnAudioReady();
    this.framer?.flush();
    this.framer = null;
  }
}
