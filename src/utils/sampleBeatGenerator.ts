/**
 * Synthesizes a clean 8-bar (16 second, 120 BPM) stereo WAV file in memory
 * so users can test multi-device audio synchronization immediately without local MP3s.
 */

export function generateSamplePartyBeatWav(): File {
  const sampleRate = 44100;
  const durationSec = 16;
  const numSamples = sampleRate * durationSec;
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = numSamples * numChannels * bytesPerSample;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  // Standard RIFF/WAVE PCM header
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const beatLenSec = 0.5; // 120 BPM
  const bassNotes = [110, 110, 130.81, 146.83]; // A2, A2, C3, D3
  const arpNotes = [440, 523.25, 659.25, 783.99]; // A4, C5, E5, G5

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const beatPos = (t % beatLenSec) / beatLenSec;
    const beatIndex = Math.floor(t / beatLenSec);
    const barIndex = Math.floor(beatIndex / 4);

    // Punchy four-on-the-floor kick
    const kickEnv = Math.exp(-beatPos * 14);
    const kickFreq = 48 + 110 * Math.exp(-beatPos * 28);
    const kick = Math.sin(2 * Math.PI * kickFreq * (t % beatLenSec)) * kickEnv * 0.55;

    // Off-beat crisp hi-hat click (great for ear/waveform sync checking)
    const hatPhase = ((t + beatLenSec / 2) % beatLenSec) / beatLenSec;
    const hatEnv = Math.exp(-hatPhase * 42);
    const noise = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 2 - 1;
    const hat = noise * hatEnv * 0.14;

    // Warm sub bass
    const bassFreq = bassNotes[barIndex % bassNotes.length];
    const bassEnv = Math.exp(-beatPos * 3.5);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * bassEnv * 0.28;

    // Stereo shimmer synth arp
    const stepIdx = Math.floor(t / 0.25);
    const stepPos = (t % 0.25) / 0.25;
    const arpFreq = arpNotes[stepIdx % arpNotes.length];
    const arpEnv = Math.exp(-stepPos * 7);
    const arpL = Math.sin(2 * Math.PI * arpFreq * t) * arpEnv * 0.16;
    const arpR = Math.sin(2 * Math.PI * arpFreq * 1.003 * t) * arpEnv * 0.16;

    const sampleL = Math.max(-0.98, Math.min(0.98, kick + hat + bass + arpL));
    const sampleR = Math.max(-0.98, Math.min(0.98, kick + hat + bass + arpR));

    view.setInt16(offset, Math.round(sampleL * 32767), true);
    view.setInt16(offset + 2, Math.round(sampleR * 32767), true);
    offset += 4;
  }

  return new File([buffer], 'SyncBeat - 120 BPM Party Loop.wav', { type: 'audio/wav' });
}
