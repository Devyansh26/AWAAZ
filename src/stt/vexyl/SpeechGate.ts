/** What the audio so far amounts to. */
export type GateState =
  /** Speech has not begun, or is still going on. */
  | 'open'
  /** Speech began and has stopped. */
  | 'ended'
  /** Nobody spoke. */
  | 'nothing';

const RATE_BYTES_PER_MS = 32;
const END_SILENCE_MS = 800;
const NO_SPEECH_MS = 8_000;
const MIN_SPEECH_MS = 150;

/**
 * Decides from loudness alone when the user has finished speaking.
 *
 * The threshold follows the room: a fixed one would never end in a kitchen and cut people off
 * in a bedroom.
 */
export class SpeechGate {
  private floor = 200;
  private speechMs = 0;
  private silenceMs = 0;
  private totalMs = 0;

  push(pcm: Uint8Array): GateState {
    const ms = pcm.length / RATE_BYTES_PER_MS;
    const level = loudness(pcm);
    this.totalMs += ms;

    if (level > Math.max(350, this.floor * 2.5)) {
      this.speechMs += ms;
      this.silenceMs = 0;
    } else {
      this.floor = this.floor * 0.9 + level * 0.1;
      this.silenceMs += ms;
    }
    if (this.speechMs >= MIN_SPEECH_MS) {
      return this.silenceMs >= END_SILENCE_MS ? 'ended' : 'open';
    }
    return this.totalMs >= NO_SPEECH_MS ? 'nothing' : 'open';
  }
}

/** Root mean square of 16-bit little-endian samples. */
function loudness(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = Math.floor(pcm.byteLength / 2);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const value = view.getInt16(i * 2, true);
    sum += value * value;
  }
  return samples === 0 ? 0 : Math.sqrt(sum / samples);
}
