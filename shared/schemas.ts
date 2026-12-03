import { z } from 'zod'

// Zod schemas shared by the browser (TanStack Form) and the server (tRPC input),
// so both sides validate the same way. Keep this file free of server-only imports.

export const createMeetupInput = z.object({
  title: z.string().trim().min(3, 'Give it at least 3 characters').max(120),
})
export type CreateMeetupInput = z.infer<typeof createMeetupInput>

export const meetupIdInput = z.object({ meetupId: z.uuid() })

/** How long a drive a member can set, in minutes. */
export const DRIVE_LIMIT = { min: 15, max: 600 } as const
/** One-tap longest-drive choices on the start form; the slider covers anything else. */
export const DRIVE_PRESETS = [30, 45, 60, 90, 120] as const

/** Steps of the meetup page that the planner can offer a button for. */
export const PLAN_STEP_TARGETS = ['invite', 'towns'] as const
export type PlanStepTarget = (typeof PLAN_STEP_TARGETS)[number]

export const startFields = z.object({
  townId: z.number().int().positive('Pick a town from the list'),
  maxMinutes: z
    .number('Enter a number of minutes')
    .int('Whole minutes only')
    .min(DRIVE_LIMIT.min, `At least ${DRIVE_LIMIT.min} minutes`)
    .max(DRIVE_LIMIT.max, `At most ${DRIVE_LIMIT.max / 60} hours`),
})
export const setStartInput = meetupIdInput.extend(startFields.shape)
export type SetStartInput = z.infer<typeof setStartInput>

export const fairAreasInput = meetupIdInput.extend({
  /** 0 ranks by the longest single trip, 1 by the average trip. */
  averageWeight: z.number().min(0).max(1).default(0),
})

export const townSearchInput = z.object({ q: z.string().trim().min(2).max(80) })

/** Fewest characters before an address lookup, so each keystroke doesn't cost a credit. */
export const ADDRESS_QUERY_MIN = 3

export const addressSearchInput = meetupIdInput.extend({
  q: z.string().trim().min(ADDRESS_QUERY_MIN).max(120),
})

/** A picked address suggestion's point; the server rounds it and checks it's near the member's town. */
export const setExactStartInput = meetupIdInput.extend({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
})

/** Most places a shortlist can hold, so a ballot stays quick to rank. */
export const SHORTLIST_MAX = 8
/**
 * What "fair" means for the meetup page's Favor choice, as weights for the
 * fairness engine: 0 ranks towns by the longest single drive, 1 by the
 * group's average drive, and anything between blends the two.
 */
export const FAVOR_CHOICES = [
  {
    key: 'equal',
    label: 'Equal drives',
    hint: 'Keeps the longest drive as short as it can, so nobody drives much more than anyone else.',
    weight: 0,
  },
  {
    key: 'balanced',
    label: 'Balanced',
    hint: "Counts the longest drive and the group's average drive the same.",
    weight: 0.5,
  },
  {
    key: 'least',
    label: 'Least total driving',
    hint: "Keeps the group's total driving as low as it can, even if one person drives longer.",
    weight: 1,
  },
] as const
export type FavorChoice = (typeof FAVOR_CHOICES)[number]['key']
/** Venues shown per page of a search, and looked up on Google at once. */
export const VENUE_PAGE = 10
/** Most venues one search shows, after pressing "Show more". */
export const VENUES_MAX = 40
/** Longest a vote can stay open. */
export const VOTING_MAX_DAYS = 30

export const shortlistNoteField = z.string().trim().max(200, 'Keep the note under 200 characters')

export const shortlistItemInput = meetupIdInput.extend({ itemId: z.uuid() })

export const openVotingFields = z.object({
  /** Null leaves voting open until the organizer closes it or everyone has voted. */
  deadline: z.date().nullable(),
})
export const openVotingInput = meetupIdInput.extend(openVotingFields.shape)

/** A ballot token: random, handed to the voter once, never stored in the clear. */
export const ballotToken = z.string().regex(/^[A-Za-z0-9_-]{32}$/, 'Not a ballot token')

export const castBallotInput = meetupIdInput.extend({
  /** Every shortlist item id, best first. */
  ranking: z
    .array(z.uuid())
    .min(1, 'Rank every place on the shortlist')
    .max(SHORTLIST_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'Each place can be ranked once'),
  /** Present when changing a ballot already cast. */
  token: ballotToken.optional(),
})

export const myBallotInput = meetupIdInput.extend({ token: ballotToken })

// ---------------------------------------------------------------------------
// When the group meets, for the calendar invite.
// ---------------------------------------------------------------------------

/** How long the meetup lasts, in minutes, as offered in the picker. 2 hours unless the organizer picks another. */
export const MEETUP_LENGTHS = [60, 90, 120, 180, 240] as const
export const DEFAULT_MEETUP_MINUTES = 120
/** How often the organizer can set the time, so a meetup can't be used to flood members with updates. */
export const TIME_CHANGES_MAX = 10

/** True for a time zone this runtime knows, like "America/New_York". */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export const setMeetupTimeInput = meetupIdInput.extend({
  startsAt: z.date(),
  /** The organizer's own time zone, so emails show the meetup's local time. */
  timeZone: z.string().min(1).max(64).refine(isTimeZone, 'Unknown time zone'),
  durationMinutes: z
    .number()
    .int()
    .refine((n) => (MEETUP_LENGTHS as readonly number[]).includes(n), 'Pick one of the lengths offered'),
})
export type SetMeetupTimeInput = z.infer<typeof setMeetupTimeInput>

/** Longest message a member can send the planner. */
export const CHECKIN_TEXT_MAX = 2000

export const checkinSendInput = meetupIdInput.extend({
  text: z.string().trim().min(1, 'Say something first').max(CHECKIN_TEXT_MAX, 'Keep it under 2,000 characters'),
})

/** How many addresses one invite form can take at once. */
export const INVITE_BATCH_MAX = 10

export const inviteEmailsField = z
  .array(z.email('That doesn’t look like an email address').trim().toLowerCase().max(254))
  .min(1, 'Add at least one email address')
  .max(INVITE_BATCH_MAX, `Up to ${INVITE_BATCH_MAX} addresses at a time`)

export const sendInvitesInput = meetupIdInput.extend({ emails: inviteEmailsField })
export type SendInvitesInput = z.infer<typeof sendInvitesInput>

// ---------------------------------------------------------------------------
// Venues: real places in the fairest towns, voted on instead of the towns.
// ---------------------------------------------------------------------------

/**
 * Needs a member can have for a venue. Each one is private to that member: a
 * must-have quietly filters what the group is shown, a nice-to-have only moves
 * places up the list. Nobody else sees who needs what.
 */
export const VENUE_NEEDS = [
  'vegetarian',
  'vegan',
  'gluten_free',
  'halal',
  'kosher',
  'wheelchair',
  'dogs',
  'outdoor_seating',
] as const
export type VenueNeed = (typeof VENUE_NEEDS)[number]

export const VENUE_NEED_LABEL: Record<VenueNeed, string> = {
  vegetarian: 'Vegetarian options',
  vegan: 'Vegan options',
  gluten_free: 'Gluten-free options',
  halal: 'Halal',
  kosher: 'Kosher',
  wheelchair: 'Wheelchair access',
  dogs: 'Dogs welcome',
  outdoor_seating: 'Outdoor seating',
}

export const NEED_STRENGTHS = ['must', 'nice'] as const
export type NeedStrength = (typeof NEED_STRENGTHS)[number]

export const venueNeedsField = z
  .array(z.object({ need: z.enum(VENUE_NEEDS), strength: z.enum(NEED_STRENGTHS) }))
  .max(VENUE_NEEDS.length)
  .refine((needs) => new Set(needs.map((n) => n.need)).size === needs.length, 'Each need can be listed once')

export const setVenueNeedsInput = meetupIdInput.extend({ needs: venueNeedsField })

/** The kinds of venue the group can search for. */
export const VENUE_KINDS = ['restaurant', 'bar', 'cafe', 'activity'] as const
export type VenueKind = (typeof VENUE_KINDS)[number]

export const VENUE_KIND_LABEL: Record<VenueKind, string> = {
  restaurant: 'Restaurants',
  bar: 'Bars and pubs',
  cafe: 'Cafés',
  activity: 'Things to do',
}

export const venueSearchInput = meetupIdInput.extend({
  kind: z.enum(VENUE_KINDS),
  averageWeight: z.number().min(0).max(1).default(0),
  /** How many to show: a page, or more after "Show more". */
  limit: z.number().int().min(VENUE_PAGE).max(VENUES_MAX).multipleOf(VENUE_PAGE).default(VENUE_PAGE),
})

/** A venue from a search, as the signed token the search handed out. */
export const venueTokenField = z.string().min(10).max(4000)

export const addVenueInput = meetupIdInput.extend({
  venueToken: venueTokenField,
  note: shortlistNoteField.optional(),
})

/** Venues on screen to show Google ratings for: search results by token, shortlisted venues by id. */
export const venueRatingsInput = meetupIdInput.extend({
  venueTokens: z.array(venueTokenField).max(VENUE_PAGE).default([]),
  itemIds: z.array(z.uuid()).max(SHORTLIST_MAX).default([]),
})
export type VenueRatingsInput = z.infer<typeof venueRatingsInput>

export const venueNameField = z.string().trim().min(2, 'Give the place a name').max(120)

/** A venue a member names themselves, in one of the towns. */
export const addOwnVenueInput = meetupIdInput.extend({
  name: venueNameField,
  townId: z.number().int().positive('Pick a town'),
  note: shortlistNoteField.optional(),
})

export const findVenueInput = meetupIdInput.extend({
  name: z.string().trim().min(3).max(80),
  townId: z.number().int().positive(),
})
