import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { ROLE_LABELS, type BurstItem, type Channel, type HandoverSummary } from '@walkie/protocol';

const HandoverSchema = z.object({
  headline: z.string().describe('One sentence on how the shift went.'),
  rooms: z
    .array(
      z.object({
        room: z.string().describe('Room number or area as written in the log.'),
        summary: z.string().describe('What happened, in one or two sentences.'),
        status: z.enum(['resolved', 'needs_follow_up', 'info']),
      }),
    )
    .describe('One entry per room or resident mentioned in the log.'),
  openItems: z.array(z.string()).describe('Things the next shift must do or check.'),
  staffNotes: z.array(z.string()).describe('Staffing, equipment or process notes. Empty if none.'),
});

const SYSTEM_PROMPT = `You write the end-of-shift handover for a care home's night team.

The input is the radio log of one channel: push-to-talk messages turned into text, in time order. The next shift reads your handover before they start, so it has to be accurate and quick to act on.

Group events by room or resident. For each, say what happened and whether it was resolved or still needs follow-up. Use only facts in the log. When a message has no transcript or is unclear, say that instead of guessing. Keep each entry to one or two sentences, and write in the language most of the log is in.`;

export class HandoverError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/** Turns a channel's radio log into a structured shift handover with Claude. */
export class HandoverWriter {
  private client: Anthropic | null = null;

  constructor(
    private readonly model: string,
    private readonly timeZone: string,
  ) {}

  async write(channel: Channel, items: BurstItem[]): Promise<HandoverSummary> {
    if (items.length === 0) {
      return { headline: 'Quiet shift: nothing was said on this channel.', rooms: [], openItems: [], staffNotes: [] };
    }

    const log = items.map((item) => this.formatItem(item)).join('\n');
    try {
      this.client ??= new Anthropic();
      const response = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: 16000,
        output_config: { effort: 'low', format: betaZodOutputFormat(HandoverSchema) },
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: `Channel: ${channel.name}${channel.description ? ` (${channel.description})` : ''}\n\n<radio_log>\n${log}\n</radio_log>`,
          },
        ],
      });

      if (response.stop_reason === 'refusal') {
        throw new HandoverError('The model declined to summarise this log.', 502);
      }
      if (!response.parsed_output) {
        throw new HandoverError(`The model returned no handover (stop reason: ${response.stop_reason}).`, 502);
      }
      return response.parsed_output;
    } catch (error) {
      if (error instanceof HandoverError) throw error;
      if (error instanceof Anthropic.AuthenticationError) {
        throw new HandoverError('The server has no valid Anthropic credentials (set ANTHROPIC_API_KEY).', 503);
      }
      if (error instanceof Anthropic.RateLimitError) {
        throw new HandoverError('The summary service is busy. Try again in a minute.', 503);
      }
      if (error instanceof Anthropic.APIError) {
        throw new HandoverError(`The summary service failed (${error.status}).`, 502);
      }
      if (error instanceof Anthropic.AnthropicError) {
        // Thrown when no credentials are configured at all.
        throw new HandoverError('Handover is not set up on this server yet (no Anthropic API key).', 503);
      }
      throw error;
    }
  }

  private formatItem(item: BurstItem): string {
    const time = new Date(item.createdAt).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: this.timeZone,
    });
    const who = `${item.user.name} (${ROLE_LABELS[item.user.role]})`;
    const seconds = Math.max(1, Math.round(item.durationMs / 1000));
    const text =
      item.transcriptStatus === 'done' && item.transcript
        ? `"${item.transcript}"`
        : '(voice message, no transcript available)';
    return `[${time}] ${who}, ${seconds}s: ${text}`;
  }
}
