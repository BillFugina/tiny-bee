import type Anthropic from '@anthropic-ai/sdk'
import { TRPCError } from '@trpc/server'
import { and, asc, count, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  DRIVE_LIMIT,
  PLAN_STEP_TARGETS,
  shortlistNoteField,
  venueNameField,
  venueNeedsField,
  venueTokenField,
  VENUE_KINDS,
  VENUE_PAGE,
} from '../../shared/schemas.js'
import type { TravelTimeProvider } from '../../domain/index.js'
import type { Db } from '../db/client.js'
import { memberConstraint } from '../db/schema.js'
import { clearMyExactStart, fairAreas, getMeetup, setMyExactAddress, setMyStart } from '../meetups/meetups.js'
import { myVenueNeeds, setMyVenueNeeds } from '../meetups/needs.js'
import { applyProfileToMeetup, profileForMeetup, saveProfileFromMeetup } from '../meetups/profile.js'
import { viewShortlist } from '../meetups/shortlist.js'
import { addOwnVenue, addVenue, findVenue, searchVenues } from '../meetups/venues.js'
import { voteStatus } from '../meetups/vote.js'
import { addressLookups, type AddressSearch } from '../places/address.js'
import { configuredAddressSearch } from '../places/configuredAddress.js'
import type { VenueTools } from '../places/configuredVenues.js'
import { townLabel, type TownDirectory } from '../places/directory.js'

/**
 * Everything a tool may touch. A tool acts as this one member in this one
 * meetup and can reach nothing else: there is no tool input that names
 * another member or another meetup.
 */
export interface ToolContext {
  db: Db
  towns: TownDirectory
  meetupId: string
  userId: string
  /** The app's public origin, for the invite link; null gives a path instead. */
  origin?: string | null
  /** Real drive times, or null/absent to use estimates. */
  travelTimes?: TravelTimeProvider | null
  /** Whether the exact-address option is on; absent reads it from the env. */
  exactAddressOffered?: boolean
  /** Address lookup for an exact start; absent reads it from the env, null switches it off. */
  addressSearch?: AddressSearch | null
  /** Venue search and the key for its tokens, or null when switched off. */
  venues?: VenueTools | null
}

/** Most private notes a member can keep, so one chat can't grow without end. */
export const CONSTRAINTS_MAX = 20

export const CONSTRAINT_KINDS = ['budget', 'food', 'accessibility', 'timing', 'travel', 'other'] as const

interface PlannerTool<S extends z.ZodType> {
  description: string
  input: S
  run(ctx: ToolContext, input: z.output<S>): Promise<unknown>
}

const tool = <S extends z.ZodType>(t: PlannerTool<S>) => t

const noInput = z.strictObject({})

/** The member's own notes, oldest first. Only ever read for that member. */
export function listConstraints(db: Db, meetupId: string, userId: string) {
  return db
    .select({ id: memberConstraint.id, kind: memberConstraint.kind, detail: memberConstraint.detail })
    .from(memberConstraint)
    .where(and(eq(memberConstraint.meetupId, meetupId), eq(memberConstraint.userId, userId)))
    .orderBy(asc(memberConstraint.createdAt), asc(memberConstraint.id))
}

/** The context's address lookup, or the env's when the context doesn't say. */
function addressSearchFor(ctx: ToolContext): AddressSearch | null {
  return ctx.addressSearch === undefined ? configuredAddressSearch() : ctx.addressSearch
}

export const plannerTools = {
  get_meetup: tool({
    description:
      "The meetup's title and phase, this member's own start, drive limit, private notes, venue needs and whether they've added an exact address, their saved usual preferences (if any) and whether this meetup matches them, and who else is in the group (names and starting towns only).",
    input: noInput,
    async run(ctx) {
      const meetup = await getMeetup(ctx.db, ctx.meetupId, ctx.userId)
      const me = meetup.members.find((m) => m.isMe)
      const profile = await profileForMeetup(ctx.db, ctx.meetupId, ctx.userId)
      return {
        title: meetup.title,
        phase: meetup.phase,
        me: me && {
          name: me.name,
          role: me.role,
          start: me.start?.label ?? null,
          maxMinutes: me.maxMinutes,
          // Only whether the option is on and used; the point itself never reaches the model.
          exactAddress: {
            offered: ctx.exactAddressOffered ?? addressSearchFor(ctx) !== null,
            saved: meetup.myExactStart,
          },
          privateNotes: await listConstraints(ctx.db, ctx.meetupId, ctx.userId),
          venueNeeds: await myVenueNeeds(ctx.db, ctx.meetupId, ctx.userId),
          // Their usual start, drive limit and venue needs, which new meetups start from.
          savedPreferences: profile.saved && {
            start: profile.saved.start?.label ?? null,
            maxMinutes: profile.saved.maxMinutes,
            exactAddressSaved: profile.saved.exactStart,
            venueNeeds: profile.saved.venueNeeds,
          },
          matchesSavedPreferences: profile.matchesSaved,
        },
        // Others by name and town only. Their limits and notes are theirs.
        others: meetup.members
          .filter((m) => !m.isMe)
          .map((m) => ({ name: m.name, role: m.role, checkedIn: m.start !== null, startTown: m.start?.label ?? null })),
      }
    },
  }),

  get_invite_link: tool({
    description:
      "The link that invites friends to this meetup, and a short invite message ready to paste into a text or email. Anyone with the link can sign in and join. The member sends it themselves: you can't message anyone.",
    input: noInput,
    async run(ctx) {
      const meetup = await getMeetup(ctx.db, ctx.meetupId, ctx.userId)
      const link = `${ctx.origin ?? ''}/m/${ctx.meetupId}`
      return {
        link,
        inviteMessage: `Help me pick a place for "${meetup.title}" on Tiny Bee. It finds somewhere that's a fair drive for everyone. Join here: ${link}`,
        membersSoFar: meetup.members.length,
        whereOnThePage: 'The same link is in the box at the top of the meetup page, with Copy link and Share buttons.',
      }
    },
  }),

  search_towns: tool({
    description: 'Find towns by name. Returns up to 8 matches with the townId other tools need.',
    input: z.strictObject({ query: z.string().trim().min(2).max(80).describe('Part of a town name, like "Ashev"') }),
    async run(ctx, { query }) {
      return ctx.towns
        .search(query)
        .slice(0, 8)
        .map((t) => ({ townId: t.id, label: townLabel(t) }))
    },
  }),

  set_my_start: tool({
    description: "Save this member's starting town and the longest drive they'll do, replacing any earlier one.",
    input: z.strictObject({
      townId: z.number().int().positive().describe('From search_towns'),
      maxMinutes: z.number().int().min(DRIVE_LIMIT.min).max(DRIVE_LIMIT.max).describe('Longest drive, in minutes'),
    }),
    run: (ctx, input) => setMyStart(ctx.db, ctx.towns, { meetupId: ctx.meetupId, ...input }, ctx.userId),
  }),

  set_my_exact_address: tool({
    description:
      'Save the street address this member gave you as the exact start for their drive times in this meetup, replacing any earlier one. Needs a starting town first; the address must be within about 60 km of it. A unit or apartment number is fine and is ignored. Only a point within about 100 m is kept, never the address, and no one else sees it. Returns the address it matched, to check with the member. Only with an address the member gave you for this.',
    input: z.strictObject({
      address: z
        .string()
        .trim()
        .min(5)
        .max(200)
        .describe('The address as the member gave it, like "100 Main St #4, Chapel Hill, NC"'),
    }),
    run: (ctx, { address }) =>
      setMyExactAddress(
        ctx.db,
        addressSearchFor(ctx),
        (id) => addressLookups.take(id),
        { meetupId: ctx.meetupId, address },
        ctx.userId,
      ),
  }),

  clear_my_exact_address: tool({
    description:
      "Remove this member's exact address from this meetup, so their drive times start from their town again. Only when the member asked for it.",
    input: noInput,
    run: (ctx) => clearMyExactStart(ctx.db, ctx.meetupId, ctx.userId),
  }),

  save_my_preferences: tool({
    description:
      "Save this member's start, drive limit, exact address (if they added one) and venue needs in this meetup as their usual, so every new meetup they start or join fills them in. Replaces what was saved before and changes no meetup. Needs a start first. Only when this member asked for it or said yes when you offered.",
    input: noInput,
    run: (ctx) => saveProfileFromMeetup(ctx.db, ctx.meetupId, ctx.userId),
  }),

  use_my_saved_preferences: tool({
    description:
      "Put this member's saved usual start, drive limit, exact address and venue needs on this meetup, replacing what they set here. For a meetup they joined before saving, or to go back to their usual. Only when this member asked for it or said yes when you offered.",
    input: noInput,
    run: (ctx) => applyProfileToMeetup(ctx.db, ctx.meetupId, ctx.userId),
  }),

  save_constraint: tool({
    description:
      'Save one private note about what this member needs, like a budget, a food need or a time they must leave. Only this member and you can see it.',
    input: z.strictObject({
      kind: z.enum(CONSTRAINT_KINDS),
      detail: z.string().trim().min(2).max(300).describe('Short, in your own words, like "Under $40 a head"'),
    }),
    async run(ctx, input) {
      const [row] = await ctx.db
        .select({ n: count() })
        .from(memberConstraint)
        .where(and(eq(memberConstraint.meetupId, ctx.meetupId), eq(memberConstraint.userId, ctx.userId)))
      if ((row?.n ?? 0) >= CONSTRAINTS_MAX) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `There are already ${CONSTRAINTS_MAX} notes. Remove one first.`,
        })
      }
      const [saved] = await ctx.db
        .insert(memberConstraint)
        .values({ meetupId: ctx.meetupId, userId: ctx.userId, ...input })
        .returning({ id: memberConstraint.id })
      return { saved: saved?.id }
    },
  }),

  remove_constraint: tool({
    description: "Remove one of this member's private notes by its id from get_meetup.",
    input: z.strictObject({ constraintId: z.uuid() }),
    async run(ctx, { constraintId }) {
      const removed = await ctx.db
        .delete(memberConstraint)
        .where(
          and(
            eq(memberConstraint.id, constraintId),
            eq(memberConstraint.meetupId, ctx.meetupId),
            eq(memberConstraint.userId, ctx.userId),
          ),
        )
        .returning({ id: memberConstraint.id })
      if (removed.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'No note with that id.' })
      return { removed: constraintId }
    },
  }),

  get_fair_areas: tool({
    description:
      "Areas that are fairest on driving time for everyone who has set a start, with each person's time. Lists who hasn't set a start yet. estimated is true when times are rough estimates from distance rather than real road times.",
    input: z.strictObject({
      averageWeight: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('0 (default) ranks by the longest single trip, 1 by the average trip'),
    }),
    async run(ctx, { averageWeight }) {
      const result = await fairAreas(
        ctx.db,
        ctx.towns,
        { meetupId: ctx.meetupId, averageWeight: averageWeight ?? 0 },
        ctx.userId,
        ctx.travelTimes,
      )
      // Each person's time stays (the whole group sees it), but only this
      // member's own limit goes to the model.
      const present = (area: (typeof result.areas)[number]) => ({
        name: area.name,
        longestMinutes: area.longest,
        averageMinutes: area.average,
        peopleOverTheirLimit: area.overLimitCount,
        times: area.times.map((t) => ({
          name: t.isMe ? `${t.name} (you)` : t.name,
          minutes: t.minutes,
          ...(t.isMe ? { myLimit: t.maxMinutes } : {}),
        })),
      })
      return {
        estimated: result.estimated,
        waitingOn: result.waitingOn,
        areas: result.areas.map(present),
        closestMisses: result.closestMisses.map(present),
      }
    },
  }),

  get_shortlist: tool({
    description:
      "The places on the shortlist the group will vote on, with notes and who added them. The group votes on venues; a few older meetups voted on towns. For a venue, suitsEveryone is true when the map confirms every member's private needs, and fitsMe is checked against this member's own needs only.",
    input: noInput,
    async run(ctx) {
      const list = await viewShortlist(ctx.db, ctx.meetupId, ctx.userId)
      return {
        phase: list.phase,
        max: list.max,
        kind: list.kind,
        items: list.items.map((i) => ({
          itemId: i.id,
          kind: i.kind,
          townId: i.townId,
          label: i.label,
          note: i.note,
          addedBy: i.addedBy,
          ...(i.venue
            ? {
                venue: {
                  name: i.venue.name,
                  town: i.venue.town,
                  address: i.venue.address,
                  category: i.venue.category,
                  suitsEveryone: i.venue.suitsEveryone,
                  fitsMe: i.venue.fitsMe,
                },
              }
            : {}),
        })),
      }
    },
  }),

  set_venue_needs: tool({
    description:
      "Replace this member's private venue needs, like vegetarian options or wheelchair access. 'must' leaves out places the map says lack it; 'nice' moves places that have it up the list. Nobody else ever sees whose need it is. Pass the whole list each time; an empty list clears it.",
    input: z.strictObject({ needs: venueNeedsField }),
    run: (ctx, { needs }) => setMyVenueNeeds(ctx.db, { meetupId: ctx.meetupId, needs }, ctx.userId),
  }),

  search_venues: tool({
    description:
      "Real places of one kind (restaurants, bars and pubs, cafés, or things to do like cinemas, bowling and museums) in the fairest few towns, with each person's drive time. Everyone's private must-haves filter the list quietly and nice-to-haves move places up. Each result has a venueToken for add_venue, good for a day. Each search uses part of a small daily allowance, so search once per kind and reuse the results.",
    input: z.strictObject({
      kind: z.enum(VENUE_KINDS),
      averageWeight: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('0 (default) ranks by the longest single trip, 1 by the average'),
    }),
    async run(ctx, { kind, averageWeight }) {
      const result = await searchVenues(
        ctx.db,
        ctx.towns,
        ctx.venues,
        ctx.travelTimes,
        { meetupId: ctx.meetupId, kind, averageWeight: averageWeight ?? 0, limit: VENUE_PAGE },
        ctx.userId,
      )
      return {
        estimated: result.estimated,
        searchedTowns: result.searchedAreas,
        alsoSearchedNearHalfwayPoint: result.nearHalfway,
        venues: result.venues.map((v) => ({
          venueToken: v.token,
          name: v.name,
          category: v.category,
          town: v.town,
          address: v.address,
          openingHours: v.hours,
          website: v.website,
          features: v.features,
          longestMinutes: v.longest,
          averageMinutes: v.average,
          peopleOverTheirLimit: v.overLimitCount,
          times: v.times.map((t) => ({
            name: t.isMe ? `${t.name} (you)` : t.name,
            minutes: t.minutes,
            ...(t.isMe ? { myLimit: t.maxMinutes } : {}),
          })),
          suitsEveryone: v.suitsEveryone,
          fitsMe: v.fitsMe,
          onShortlist: v.onShortlist,
        })),
      }
    },
  }),

  find_venue: tool({
    description:
      'Look up a place by name near one town, for a member who wants to add somewhere they know. Returns matches with a venueToken for add_venue.',
    input: z.strictObject({
      name: z.string().trim().min(3).max(80).describe('The place name, like "Blue Plate Diner"'),
      townId: z.number().int().positive().describe('From search_towns or get_fair_areas'),
    }),
    async run(ctx, input) {
      const found = await findVenue(ctx.db, ctx.towns, ctx.venues, { meetupId: ctx.meetupId, ...input }, ctx.userId)
      return found.map((v) => ({
        venueToken: v.token,
        name: v.name,
        category: v.category,
        town: v.town,
        address: v.address,
      }))
    },
  }),

  add_venue: tool({
    description:
      'Add a venue from search_venues or find_venue to the shortlist everyone sees. Only when this member asked for it or said yes when you offered.',
    input: z.strictObject({ venueToken: venueTokenField, note: shortlistNoteField.optional() }),
    run: (ctx, input) => addVenue(ctx.db, ctx.towns, ctx.venues, { meetupId: ctx.meetupId, ...input }, ctx.userId),
  }),

  add_own_venue: tool({
    description:
      "Add a place by name when find_venue can't find it. It goes on the shortlist in that town with no map details, so it may show as not suiting everyone. Only when this member asked for it or said yes.",
    input: z.strictObject({
      name: venueNameField,
      townId: z.number().int().positive().describe('From search_towns or get_fair_areas'),
      note: shortlistNoteField.optional(),
    }),
    run: (ctx, input) => addOwnVenue(ctx.db, ctx.towns, { meetupId: ctx.meetupId, ...input }, ctx.userId),
  }),

  get_vote_status: tool({
    description:
      "Where the vote stands: phase, deadline, turnout, whether this member has voted, and the result once decided. Never shows anyone's ballot.",
    input: noInput,
    async run(ctx) {
      const status = await voteStatus(ctx.db, ctx.meetupId, ctx.userId)
      return {
        phase: status.phase,
        deadline: status.deadline,
        turnout: status.turnout,
        iVoted: status.iVoted,
        candidates: status.candidates.map((c) => c.label),
        result: status.result,
      }
    },
  }),

  offer_step_button: tool({
    description:
      "Shows a button under your reply that takes the member to a step of the meetup page. 'invite' is the organizer's step for inviting the group. 'towns' is the Venues step (finding venues, the shortlist and the vote), which opens once at least two members have a starting town. Use it when you suggest that step as what to do next, like when their check-in is done.",
    input: z.strictObject({ step: z.enum(PLAN_STEP_TARGETS).describe('The step the button opens') }),
    async run(ctx, { step }) {
      const meetup = await getMeetup(ctx.db, ctx.meetupId, ctx.userId)
      if (meetup.phase !== 'planning') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'The group is past planning, so there are no steps to open.',
        })
      }
      const me = meetup.members.find((m) => m.isMe)
      if (step === 'invite' && me?.role !== 'organizer') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Only the organizer has the invite step. Give this member the link from get_invite_link instead.',
        })
      }
      if (step === 'towns' && meetup.members.filter((m) => m.start && m.maxMinutes).length < 2) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'The Venues step opens once at least two members have a starting town. Nothing to show yet.',
        })
      }
      return { shown: true, step }
    },
  }),
}

export type PlannerToolName = keyof typeof plannerTools

/** The tool list sent to the model, built from the same zod schemas that check the input. */
export const plannerToolDefinitions: Anthropic.Beta.Messages.BetaTool[] = Object.entries(plannerTools).map(
  ([name, t]) => {
    const schema = z.toJSONSchema(t.input, { io: 'input' }) as Record<string, unknown>
    delete schema.$schema
    return {
      name,
      description: t.description,
      input_schema: schema as Anthropic.Beta.Messages.BetaTool.InputSchema,
    }
  },
)

export interface ToolOutcome {
  content: string
  isError: boolean
}

/** Runs one tool call. Bad input and refused actions come back as errors the model can read. */
export async function runPlannerTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome> {
  const entry = Object.hasOwn(plannerTools, name) ? plannerTools[name as PlannerToolName] : undefined
  if (!entry) return { content: `There is no tool called ${name}.`, isError: true }
  const parsed = entry.input.safeParse(input)
  if (!parsed.success) return { content: `Invalid input: ${z.prettifyError(parsed.error)}`, isError: true }
  try {
    // Each entry's run matches its own schema; TypeScript can't see that through the union.
    const result = await (entry.run as (c: ToolContext, i: unknown) => Promise<unknown>)(ctx, parsed.data)
    return { content: JSON.stringify(result ?? null), isError: false }
  } catch (error) {
    if (error instanceof TRPCError && error.code !== 'INTERNAL_SERVER_ERROR') {
      return { content: error.message, isError: true }
    }
    throw error
  }
}
