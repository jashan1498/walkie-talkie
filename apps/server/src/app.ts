import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { z } from 'zod';
import type { HandoverResponse, SessionResponse, User } from '@walkie/protocol';
import { Auth } from './auth';
import type { Config } from './config';
import { openDb } from './db';
import { HandoverError, HandoverWriter } from './handover';
import { Hub, type FinishedBurst } from './hub';
import { Repo } from './repo';
import { createStorage } from './storage';
import { createTranscriber } from './stt';
import { pcmDurationMs, pcmToWav } from './wav';

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

const sessionBody = z.object({
  name: z.string().trim().min(1).max(40),
  role: z.enum(['nurse', 'carer', 'night_lead']),
});
const channelBody = z.object({
  name: z.string().trim().min(1).max(40),
  description: z.string().trim().max(120).optional(),
});
const timelineQuery = z.object({
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const handoverBody = z.object({ hours: z.number().min(1).max(24).default(12) }).default({ hours: 12 });

export async function buildApp(config: Config) {
  const app = Fastify({
    logger:
      config.logger === false
        ? false
        : {
            level: config.LOG_LEVEL,
            // The WebSocket carries its token in the query string: keep it out of the logs.
            serializers: {
              req: (req: { method: string; url: string; ip?: string }) => ({
                method: req.method,
                url: req.url.replace(/([?&]token=)[^&]+/, '$1[redacted]'),
                ip: req.ip,
              }),
            },
          },
    bodyLimit: 1024 * 1024,
  });

  const db = await openDb({ databaseUrl: config.DATABASE_URL, dataDir: config.DATA_DIR });
  const repo = new Repo(db);
  await repo.seedChannels();
  const storage = createStorage(db);
  const transcribe = createTranscriber(config.OPENAI_API_KEY);
  const auth = new Auth(config.JWT_SECRET);
  const handover = new HandoverWriter(config.HANDOVER_MODEL, config.FACILITY_TZ);

  // -- saving a finished message -------------------------------------------------

  /** Runs after the hub has already freed the floor, so nobody waits for it. */
  async function saveBurst(burst: FinishedBurst) {
    const wav = pcmToWav(burst.pcm);
    const audioKey = `bursts/${burst.channelId}/${burst.burstId}.wav`;
    await storage.put(audioKey, wav);
    const seq = await repo.nextSeq(burst.channelId);
    const item = await repo.insertBurst({
      id: burst.burstId,
      channelId: burst.channelId,
      seq,
      userId: burst.user.id,
      startedAt: burst.startedAt,
      durationMs: pcmDurationMs(burst.pcm.length),
      audioKey,
      endReason: burst.endReason,
      transcriptStatus: transcribe ? 'pending' : 'disabled',
    });
    hub.broadcast(burst.channelId, { t: 'item', item });
    if (transcribe) void addTranscript(item.id, wav);
  }

  async function addTranscript(burstId: string, wav: Buffer) {
    let updated;
    try {
      const text = await transcribe!(wav);
      updated = await repo.setTranscript(burstId, text || null, 'done');
    } catch (error) {
      app.log.warn({ err: error, burstId }, 'transcription failed');
      updated = await repo.setTranscript(burstId, null, 'failed').catch(() => null);
    }
    if (updated) hub.broadcast(updated.channelId, { t: 'item_updated', item: updated });
  }

  const hub = new Hub({ repo, log: app.log, onBurstFinished: saveBurst, talkerSilenceMs: config.talkerSilenceMs });

  // -- plugins and auth ------------------------------------------------------------

  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  app.decorateRequest('user', null);

  async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization;
    const queryToken = (request.query as { token?: string } | undefined)?.token;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : queryToken;
    const userId = token ? await auth.verify(token) : null;
    const user = userId ? await repo.getUser(userId) : null;
    if (!user) return reply.code(401).send({ error: 'Sign in again' });
    request.user = user;
  }

  const badRequest = (reply: FastifyReply, error: z.ZodError) =>
    reply.code(400).send({ error: error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') });

  async function channelOr404(id: string, reply: FastifyReply) {
    const channel = await repo.getChannel(id);
    if (!channel) reply.code(404).send({ error: 'Channel not found' });
    return channel;
  }

  // -- routes --------------------------------------------------------------------

  app.get('/api/health', async () => ({ ok: true, transcription: transcribe ? 'openai' : 'off', ...hub.stats() }));

  app.post('/api/session', async (request, reply) => {
    const body = sessionBody.safeParse(request.body);
    if (!body.success) return badRequest(reply, body.error);
    const user = await repo.createUser(body.data.name, body.data.role);
    const response: SessionResponse = { token: await auth.sign(user), user };
    return reply.code(201).send(response);
  });

  app.register(async (api) => {
    api.addHook('preHandler', authenticate);

    api.get('/api/me', async (request) => request.user);

    api.get('/api/channels', async () => repo.listChannels());

    api.post('/api/channels', async (request, reply) => {
      const body = channelBody.safeParse(request.body);
      if (!body.success) return badRequest(reply, body.error);
      return reply.code(201).send(await repo.createChannel(body.data.name, body.data.description || null));
    });

    api.get<{ Params: { id: string } }>('/api/channels/:id/timeline', async (request, reply) => {
      const query = timelineQuery.safeParse(request.query);
      if (!query.success) return badRequest(reply, query.error);
      if (!(await channelOr404(request.params.id, reply))) return;
      return repo.timeline(request.params.id, query.data);
    });

    api.get<{ Params: { id: string } }>('/api/bursts/:id/audio', async (request, reply) => {
      const audioKey = await repo.getAudioKey(request.params.id);
      const audio = audioKey ? await storage.get(audioKey) : null;
      if (!audio) return reply.code(404).send({ error: 'Audio not found' });
      return reply
        .header('Content-Type', 'audio/wav')
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .send(audio);
    });

    api.post<{ Params: { id: string } }>('/api/channels/:id/handover', async (request, reply) => {
      const body = handoverBody.safeParse(request.body ?? undefined);
      if (!body.success) return badRequest(reply, body.error);
      const channel = await channelOr404(request.params.id, reply);
      if (!channel) return;
      const since = new Date(Date.now() - body.data.hours * 3_600_000);
      const items = await repo.timeline(channel.id, { since, limit: 200 });
      try {
        const summary = await handover.write(channel, items);
        const response: HandoverResponse = {
          channelId: channel.id,
          generatedAt: new Date().toISOString(),
          itemCount: items.length,
          summary,
        };
        return response;
      } catch (error) {
        if (error instanceof HandoverError) return reply.code(error.statusCode).send({ error: error.message });
        throw error;
      }
    });

    api.get('/ws', { websocket: true }, (socket, request) => {
      hub.attach(socket, request.user!);
    });
  });

  app.addHook('onClose', async () => {
    hub.close();
    await db.close();
  });

  app.log.info({ transcription: transcribe ? 'openai' : 'off' }, 'walkie server ready');
  return { app, hub, repo };
}
