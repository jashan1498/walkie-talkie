/** Speech-to-text with OpenAI Whisper. Without an API key there is no transcriber. */
export function createTranscriber(apiKey: string | undefined) {
  if (!apiKey) return null;

  return async function transcribe(wav: Buffer): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'message.wav');
    form.append('model', 'whisper-1');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Transcription failed (${res.status}): ${await res.text()}`);
    const json = (await res.json()) as { text?: string };
    return (json.text ?? '').trim();
  };
}
