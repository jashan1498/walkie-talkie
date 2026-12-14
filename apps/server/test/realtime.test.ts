import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { FRAME_BYTES, WAV_HEADER_BYTES, type BurstItem, type ServerMessage } from '@walkie/protocol';
import { TestClient, startServer, type Server } from './helpers';

let server: Server;
let clients: TestClient[] = [];
let channelId: string;

async function user(name: string) {
  const client = await TestClient.create(server, name);
  clients.push(client);
  return client;
}

const isFloor = (m: ServerMessage, talking: boolean) => m.t === 'floor' && (m.floor !== null) === talking;
const itemOf = (m: ServerMessage) => (m.t === 'item' ? m.item : null);

beforeEach(async () => {
  server = await startServer();
  const probe = await user('probe');
  channelId = (await probe.channels())[0]!.id;
});

afterEach(async () => {
  clients.forEach((c) => c.close());
  clients = [];
  await server.app.close();
});

describe('push-to-talk', () => {
  it('relays live audio to listeners and saves the transmission', async () => {
    const anna = await user('Anna');
    const ben = await user('Ben');
    await anna.join(channelId);
    const joined = await ben.join(channelId);
    expect(joined.t === 'joined' && joined.members.map((m) => m.name).sort()).toEqual(['Anna', 'Ben']);

    anna.send({ t: 'talk_start' });
    await anna.waitFor((m) => m.t === 'talk_granted');
    const floor = await ben.waitFor((m) => isFloor(m, true));
    expect(floor.t === 'floor' && floor.floor?.user.name).toBe('Anna');

    anna.sendFrames(10); // 400 ms
    await ben.waitForAudio(10);
    expect(ben.audio[0]).toEqual(Buffer.alloc(FRAME_BYTES, 1));
    expect(anna.audio).toHaveLength(0); // the talker doesn't hear itself

    anna.send({ t: 'talk_end' });
    await ben.waitFor((m) => isFloor(m, false));
    const saved = (await ben.waitFor((m) => m.t === 'item')) as { item: BurstItem };
    expect(saved.item).toMatchObject({ seq: 1, durationMs: 400, endReason: 'released' });

    // Someone who was offline gets it through REST, audio included.
    const carl = await user('Carl');
    const missed = await carl.timeline(channelId, 0);
    expect(missed.map((i) => i.id)).toEqual([saved.item.id]);
    const res = await fetch(`${server.http}/api/bursts/${saved.item.id}/audio`, {
      headers: { Authorization: `Bearer ${carl.session.token}` },
    });
    const wav = Buffer.from(await res.arrayBuffer());
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.length).toBe(WAV_HEADER_BYTES + 10 * FRAME_BYTES);
  });

  it('gives the floor to one talker at a time', async () => {
    const anna = await user('Anna');
    const ben = await user('Ben');
    await anna.join(channelId);
    await ben.join(channelId);

    anna.send({ t: 'talk_start' });
    await anna.waitFor((m) => m.t === 'talk_granted');
    ben.send({ t: 'talk_start' });
    const denied = await ben.waitFor((m) => m.t === 'talk_denied');
    expect(denied).toMatchObject({ reason: 'busy', floor: { user: { name: 'Anna' } } });

    // Ben's frames are ignored while he doesn't hold the floor.
    ben.sendFrames(5);
    anna.send({ t: 'talk_end' });
    await ben.waitFor((m) => isFloor(m, false));
    ben.send({ t: 'talk_start' });
    await ben.waitFor((m) => m.t === 'talk_granted');
    expect(anna.audio).toHaveLength(0);
  });

  it('ends a transmission when the talker drops off', async () => {
    const anna = await user('Anna');
    const ben = await user('Ben');
    await anna.join(channelId);
    await ben.join(channelId);

    anna.send({ t: 'talk_start' });
    await anna.waitFor((m) => m.t === 'talk_granted');
    anna.sendFrames(15);
    await ben.waitForAudio(15);
    anna.ws.terminate();

    const ended = await ben.waitFor((m) => isFloor(m, false));
    expect(ended).toMatchObject({ endReason: 'disconnected' });
    const saved = await ben.waitFor((m) => m.t === 'item');
    expect(itemOf(saved)).toMatchObject({ endReason: 'disconnected', durationMs: 600 });
  });

  it('frees the floor when the talker goes silent', async () => {
    const anna = await user('Anna');
    const ben = await user('Ben');
    await anna.join(channelId);
    await ben.join(channelId);

    anna.send({ t: 'talk_start' });
    await anna.waitFor((m) => m.t === 'talk_granted');
    anna.sendFrames(10);
    // No talk_end: the app froze or the network dropped mid-sentence.
    const ended = await ben.waitFor((m) => isFloor(m, false), 2000);
    expect(ended).toMatchObject({ endReason: 'silence' });
  });

  it('discards accidental taps', async () => {
    const anna = await user('Anna');
    const ben = await user('Ben');
    await anna.join(channelId);
    await ben.join(channelId);

    anna.send({ t: 'talk_start' });
    await anna.waitFor((m) => m.t === 'talk_granted');
    anna.sendFrames(3); // 120 ms
    anna.send({ t: 'talk_end' });
    await ben.waitFor((m) => isFloor(m, false));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ben.messages.some((m) => m.t === 'item')).toBe(false);
    expect(await ben.timeline(channelId)).toEqual([]);
  });

  it('numbers items so a reconnecting client can fetch exactly what it missed', async () => {
    const anna = await user('Anna');
    const ben = await user('Ben');
    await anna.join(channelId);
    await ben.join(channelId);

    for (let i = 0; i < 3; i++) {
      anna.send({ t: 'talk_start' });
      await anna.waitFor((m) => m.t === 'talk_granted' && anna.messages.filter((x) => x.t === 'talk_granted').length === i + 1);
      anna.sendFrames(10);
      anna.send({ t: 'talk_end' });
      await anna.waitFor(() => anna.messages.filter((m) => m.t === 'item').length === i + 1);
    }

    const all = await ben.timeline(channelId);
    expect(all.map((i) => i.seq)).toEqual([1, 2, 3]);
    const afterFirst = await ben.timeline(channelId, 1);
    expect(afterFirst.map((i) => i.seq)).toEqual([2, 3]);
  });
});

describe('api', () => {
  it('rejects requests and sockets without a valid token', async () => {
    const res = await fetch(`${server.http}/api/channels`);
    expect(res.status).toBe(401);
    const status = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${server.ws}/ws?token=nope`);
      ws.on('unexpected-response', (_req, response) => resolve(response.statusCode ?? 0));
      ws.on('open', () => resolve(101));
    });
    expect(status).toBe(401);
  });

  it('returns a canned handover for an empty channel without calling the model', async () => {
    const anna = await user('Anna');
    const res = await anna.api<{ itemCount: number; summary: { headline: string } }>(
      `/api/channels/${channelId}/handover`,
      { method: 'POST', body: JSON.stringify({ hours: 12 }) },
    );
    expect(res.status).toBe(200);
    expect(res.body.itemCount).toBe(0);
    expect(res.body.summary.headline).toMatch(/Quiet shift/);
  });
});
