import { randomUUID } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import { TRPCError } from '@trpc/server'
import { and, asc, count, eq, isNotNull, sql } from 'drizzle-orm'
import type { PlanStepTarget } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import { checkinMessage, meetupMember } from '../db/schema.js'
import { requireMember } from '../meetups/members.js'
import { rows } from '../meetups/sql.js'
import type { VenueTools } from '../places/configuredVenues.js'
import type { TownDirectory } from '../places/directory.js'
import type { ModelRequest, ModelResponse, PlannerConfig, PlannerModel } from './model.js'
import { PLANNER_SYSTEM_PROMPT } from './prompt.js'
import { plannerToolDefinitions, runPlannerTool } from './tools.js'
import type { TravelTimeProvider } from '../../domain/index.js'

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam
type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam

/** Most model calls in one turn, so a confused loop can't run up a bill. */
export const MAX_STEPS = 8
/** Most messages a member can send in one check-in. */
export const MESSAGES_MAX = 60
/** A lease left unrenewed this long (a crashed function) can be taken over. */
const LEASE_TIMEOUT = sql`interval '5 minutes'`
/** How often a running turn renews its lease, well inside the timeout. */
export const LEASE_RENEW_MS = 60_000

export const DEFAULT_PLANNER: PlannerConfig = { model: 'claude-haiku-5-5', effort: 'low' }

/**
 * Server-side fallback retries a declined request on another model. Haiku 5.5
 * has none and rejects the setting, so it goes only to models that take it.
 */
export function fallbackSettings(model: string): Pick<ModelRequest, 'betas' | 'fallbacks'> {
  if (model.startsWith('claude-haiku')) return {}
  return { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }
}

/** The chat as the member sees it: their messages and the planner's replies. */
export async function checkinHistory(db: Db, meetupId: string, userId: string, enabled: boolean) {
  await requireMember(db, meetupId, userId)
  const stored = await db
    .select({
      id: checkinMessage.id,
      role: checkinMessage.role,
      content: checkinMessage.content,
      text: checkinMessage.text,
    })
    .from(checkinMessage)
    .where(and(eq(checkinMessage.meetupId, meetupId), eq(checkinMessage.userId, userId)))
    .orderBy(asc(checkinMessage.id))
  return { enabled, messages: visibleMessages(stored) }
}

interface Row {
  id: number
  role: 'user' | 'assistant'
  content: unknown
  text: string | null
}

export interface VisibleMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  /** A step button the planner offered with this reply. */
  offer?: PlanStepTarget
}

/**
 * The messages a member sees, in order. A step button the planner offered
 * (offer_step_button, when the call didn't fail) goes on that turn's last reply.
 */
export function visibleMessages(stored: Row[]): VisibleMessage[] {
  const out: VisibleMessage[] = []
  let offers = new Map<string, PlanStepTarget>()
  let lastReply: VisibleMessage | null = null
  const settle = () => {
    const offer = [...offers.values()].at(-1)
    if (offer && lastReply) lastReply.offer = offer
    offers = new Map()
    lastReply = null
  }
  for (const row of stored) {
    const blocks = Array.isArray(row.content) ? (row.content as Record<string, unknown>[]) : []
    if (row.role === 'user' && row.text !== null) settle()
    if (row.role === 'assistant') {
      for (const b of blocks) {
        const step = (b.input as { step?: unknown } | undefined)?.step
        if (b.type === 'tool_use' && b.name === 'offer_step_button' && (step === 'invite' || step === 'towns')) {
          offers.set(String(b.id), step)
        }
      }
    } else {
      for (const b of blocks) if (b.type === 'tool_result' && b.is_error) offers.delete(String(b.tool_use_id))
    }
    if (row.text === null) continue
    const message: VisibleMessage = { id: row.id, role: row.role, text: row.text }
    out.push(message)
    if (row.role === 'assistant') lastReply = message
  }
  settle()
  return out
}

interface StoredMessage {
  role: 'user' | 'assistant'
  content: unknown[]
  text: string | null
}

/**
 * After a fallback to another model partway through a reply, the API wants
 * thinking and tool calls from before the switch left out when the reply is
 * sent back. Anything after the last fallback marker, and the marker itself,
 * stays where it was.
 */
export function echoable(content: ContentBlock[]): ContentBlock[] {
  let boundary = -1
  content.forEach((b, i) => {
    if (b.type === 'fallback') boundary = i
  })
  if (boundary <= 0) return content
  const dropBefore = new Set(['thinking', 'redacted_thinking', 'tool_use'])
  return content.filter((b, i) => i >= boundary || !dropBefore.has(b.type))
}

const visibleText = (content: ContentBlock[]) =>
  content
    .flatMap((b) => (b.type === 'text' ? [b.text.trim()] : []))
    .filter(Boolean)
    .join('\n\n') || null

/**
 * One turn of a member's private check-in: their message, then the planner
 * thinking and calling tools until it replies. The whole turn is saved in one
 * statement at the end, so a failure leaves the stored conversation as it was
 * (tools that already ran, like saving a start, keep their effect).
 */
export async function sendCheckin(
  db: Db,
  towns: TownDirectory,
  planner: { model: PlannerModel; config: PlannerConfig } | null,
  input: { meetupId: string; text: string },
  userId: string,
  /** The app's public origin, for the invite link; null leaves the link as a path. */
  origin: string | null = null,
  /** Real drive times for the planner's fair-areas tool, or null for estimates. */
  travelTimes: TravelTimeProvider | null = null,
  /** Venue search and its signing key, for the planner's venue tools. */
  venues: VenueTools | null = null,
) {
  const { meetupId } = input
  await requireMember(db, meetupId, userId)
  if (!planner) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "The planner isn't switched on yet." })
  }

  const [sent] = await db
    .select({ n: count() })
    .from(checkinMessage)
    .where(
      and(
        eq(checkinMessage.meetupId, meetupId),
        eq(checkinMessage.userId, userId),
        eq(checkinMessage.role, 'user'),
        isNotNull(checkinMessage.text),
      ),
    )
  if ((sent?.n ?? 0) >= MESSAGES_MAX) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'This check-in has reached its message limit.' })
  }

  // Claim the turn with a token of its own. Concurrent sends from the same
  // member queue on this row, and only one finds it free.
  const lease = await claimLease(db, meetupId, userId)
  if (!lease) {
    throw new TRPCError({ code: 'CONFLICT', message: 'Still answering your last message.' })
  }

  try {
    const history = await db
      .select({ role: checkinMessage.role, content: checkinMessage.content })
      .from(checkinMessage)
      .where(and(eq(checkinMessage.meetupId, meetupId), eq(checkinMessage.userId, userId)))
      .orderBy(asc(checkinMessage.id))

    // The message goes to the model in exactly the form it's stored in, so the
    // next turn replays the same conversation byte for byte.
    const userContent = [{ type: 'text' as const, text: input.text }]
    const turn: StoredMessage[] = [{ role: 'user', content: userContent, text: input.text }]
    const messages: MessageParam[] = history.map((m) => ({ role: m.role, content: m.content }) as MessageParam)
    messages.push({ role: 'user', content: userContent })

    const toolCtx = { db, towns, meetupId, userId, origin, travelTimes, venues }

    // Set once a model call is refused because older thinking no longer fits
    // today's prompt and tools; the rest of the turn then asks the API to drop it.
    let dropStaleThinking = false

    for (let step = 0; ; step++) {
      if (step >= MAX_STEPS) throw plannerFailed('The planner took too many steps on that one.')
      await lease.check()
      const request: ModelRequest = {
        model: planner.config.model,
        max_tokens: 16000,
        system: PLANNER_SYSTEM_PROMPT,
        tools: plannerToolDefinitions,
        messages,
        output_config: { effort: planner.config.effort },
        cache_control: { type: 'ephemeral' },
        ...fallbackSettings(planner.config.model),
      }
      let response: ModelResponse
      try {
        response = await callModel(planner.model, dropStaleThinking ? withStaleThinkingDropped(request) : request)
      } catch (error) {
        if (dropStaleThinking || !isStaleThinking(error)) throw error
        console.warn('[planner] saved thinking no longer fits the prompt or tools; dropping it for this turn')
        dropStaleThinking = true
        response = await callModel(planner.model, withStaleThinkingDropped(request))
      }

      // A model call can outlast the lease; a turn that was taken over while
      // waiting stops here, before it acts on the reply.
      await lease.check()
      if (response.stop_reason === 'refusal') throw plannerFailed("The planner can't help with that one.")
      if (response.stop_reason === 'max_tokens' || response.stop_reason === 'model_context_window_exceeded') {
        throw plannerFailed('The planner ran out of room on that one.')
      }

      const content = echoable(response.content)
      messages.push({ role: 'assistant', content } as MessageParam)
      turn.push({ role: 'assistant', content, text: visibleText(content) })

      if (response.stop_reason === 'pause_turn') continue
      const calls = content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === 'tool_use')
      if (response.stop_reason !== 'tool_use' || calls.length === 0) break

      // All results go back together in one message.
      const results: ToolResult[] = []
      for (const call of calls) {
        // Tools can change shared state (a start, the shortlist), so each one
        // runs only while this turn still holds the lease.
        await lease.check()
        const outcome = await runPlannerTool(toolCtx, call.name, call.input)
        results.push({ type: 'tool_result', tool_use_id: call.id, content: outcome.content, is_error: outcome.isError })
      }
      messages.push({ role: 'user', content: results })
      turn.push({ role: 'user', content: results, text: null })
    }

    // Renewing just before the save means no one can take over in between,
    // so a turn that lost its lease never writes into a newer one.
    await lease.check()
    const saved = await db
      .insert(checkinMessage)
      .values(turn.map((m) => ({ meetupId, userId, role: m.role, content: m.content, text: m.text })))
      .returning({ id: checkinMessage.id, role: checkinMessage.role, text: checkinMessage.text })
    // Rows come back in the order they were inserted.
    return { messages: visibleMessages(saved.map((m, i) => ({ ...m, content: turn[i]?.content ?? [] }))) }
  } finally {
    await lease.release()
  }
}

/**
 * A member's check-in lease for one turn. While held it renews itself every
 * LEASE_RENEW_MS; every renewal, check and release only touches the row while
 * it still carries this turn's token, so a turn that was taken over can't
 * renew, save into or clear the newer turn's lease.
 */
async function claimLease(db: Db, meetupId: string, userId: string) {
  const token = randomUUID()
  const mine = sql`meetup_id = ${meetupId} and user_id = ${userId} and checkin_claim = ${token}`
  const claimed = await rows(
    db.execute(sql`
      update ${meetupMember} set checkin_busy_since = now(), checkin_claim = ${token}
      where meetup_id = ${meetupId} and user_id = ${userId}
        and (checkin_busy_since is null or checkin_busy_since < now() - ${LEASE_TIMEOUT})
      returning user_id
    `),
  )
  if (claimed.length === 0) return null

  let lost = false
  const renew = async () => {
    const held = await rows(
      db.execute(sql`update ${meetupMember} set checkin_busy_since = now() where ${mine} returning user_id`),
    )
    if (held.length === 0) lost = true
  }
  const timer = setInterval(() => {
    renew().catch((error: unknown) => console.error('[planner] lease renewal failed:', error))
  }, LEASE_RENEW_MS)
  timer.unref?.()

  return {
    /** Renews the lease now, and stops the turn if a newer one took it over. */
    async check() {
      if (!lost) await renew()
      if (lost) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'A newer message took over this one. Your latest message is the one being answered.',
        })
      }
    },
    async release() {
      clearInterval(timer)
      await db.execute(sql`update ${meetupMember} set checkin_busy_since = null, checkin_claim = null where ${mine}`)
    },
  }
}

export const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01'

/**
 * Saved thinking is bound to the system prompt and tools it was written
 * under, so a deploy that changes either makes the API refuse older chats
 * with this 400.
 */
export function isStaleThinking(error: unknown): boolean {
  return (
    error instanceof Anthropic.APIError &&
    error.status === 400 &&
    /bound to a different conversation/i.test(error.message)
  )
}

/**
 * The same request, asking the API to leave out saved thinking that no longer
 * fits instead of refusing it. The chat and tool results all stay; only the
 * planner's old private reasoning is skipped.
 */
export function withStaleThinkingDropped(request: ModelRequest): ModelRequest {
  return {
    ...request,
    betas: [...(request.betas ?? []), THINKING_BINDING_BETA],
    thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
  }
}

async function callModel(model: PlannerModel, request: Parameters<PlannerModel['create']>[0]) {
  try {
    return await model.create(request)
  } catch (error) {
    if (!(error instanceof Anthropic.APIError)) throw error
    if (isStaleThinking(error)) throw error
    console.error('[planner] model call failed:', error.status, error.message)
    if (error.status === 401 || error.status === 403) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "The planner's API key isn't working." })
    }
    if (error.status === undefined || error.status === 429 || error.status >= 500) {
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'The planner is busy. Try again in a minute.' })
    }
    throw error
  }
}

function plannerFailed(message: string) {
  return new TRPCError({ code: 'UNPROCESSABLE_CONTENT', message: `${message} Try saying it another way.` })
}
