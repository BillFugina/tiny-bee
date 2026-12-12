import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTRPCClient } from '@trpc/client'
import { describe, expect, it } from 'vitest'
import type { AppRouter } from '../server/routers/index.js'
import { estimateMinutes } from '../domain/index.js'
import { FAVOR_CHOICES, VENUE_KINDS } from '../shared/schemas.js'
import { findHandler, sampleLink } from '../src/sample/link.js'
import { whyItWon } from '../src/pages/meetup/explainResult.js'
import {
  newSampleState,
  SAMPLE_MEETUP_ID,
  SAMPLE_READ_ONLY,
  sampleHandlers,
  type SampleStage,
  type SampleState,
} from '../src/sample/meetup.js'
import { SAMPLE_TOWNS } from '../src/sample/towns.js'

const STAGES: SampleStage[] = ['planning', 'voting', 'decided']
const WEIGHTS = FAVOR_CHOICES.map((c) => c.weight)
const meetupId = SAMPLE_MEETUP_ID

/** Reads the meetup page makes that the sample switches off, and why they never run. */
const NOT_CALLED: Record<string, string> = {
  'meetups.preview': 'only for people who have not joined; the sample viewer is a member',
  'meetups.invitePreview': 'only for signed-out visitors to a real invite link; the sample renders the member view',
  'meetups.suggestAddresses': 'exact addresses are off (addressSearch is false)',
  'venues.ratings': 'ratings are off (venues.available.ratings is false)',
}

/** Every tRPC read the meetup page's code makes, found by reading the source. */
function readsInMeetupPage(): string[] {
  const files = [
    'src/pages/MeetupPage.tsx',
    ...readdirSync('src/pages/meetup').map((f) => join('src/pages/meetup', f)),
    ...readdirSync('src/lib').map((f) => join('src/lib', f)),
  ]
  const found = new Set<string>()
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const m of source.matchAll(/trpc\.(\w+)\.(\w+)\.queryOptions|client\.(\w+)\.(\w+)\.query\(/g)) {
      found.add(m[1] ? `${m[1]}.${m[2]}` : `${m[3]}.${m[4]}`)
    }
  }
  return [...found].sort()
}

function client(stage: SampleStage, state?: SampleState, onStage?: (next: SampleStage) => void) {
  return createTRPCClient<AppRouter>({ links: [sampleLink(stage, { state, onStage })] })
}

/** Lets a stage change, which the sample makes after a write's result, land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('sample meetup', () => {
  it('answers every read the meetup page makes', () => {
    const reads = readsInMeetupPage()
    expect(reads).toContain('venues.search')
    const handlers = sampleHandlers('planning')
    const missing = reads.filter((path) => !findHandler(handlers, path) && !(path in NOT_CALLED))
    expect(missing).toEqual([])
  })

  it("shows a map only when the app has a map key, with each person's town and how far they drive", async () => {
    expect(await client('planning').maps.config.query()).toBeNull()
    const key = { key: 'browser-key', mapId: null }
    const trpc = createTRPCClient<AppRouter>({ links: [sampleLink('planning', { mapsConfig: async () => key })] })
    expect(await trpc.maps.config.query()).toEqual(key)
    const view = await trpc.maps.people.query({ meetupId })
    expect(view.people.map((p) => p.name)).toEqual(['Maya', 'Theo', 'Priya', 'Sam'])
    expect(view.people.filter((p) => p.isMe).map((p) => p.name)).toEqual(['Maya'])
    for (const p of view.people) {
      // Each area's edge is the person's drive limit away, by the same estimate as the cards' drive times.
      const ring = p.area?.coordinates[0]?.[0] ?? []
      expect(ring.length).toBeGreaterThan(8)
      for (const [lng = NaN, lat = NaN] of ring) {
        const minutes = estimateMinutes({ lat: p.lat, lng: p.lng }, { lat, lng })
        expect(Math.abs(minutes - p.maxMinutes) / p.maxMinutes).toBeLessThan(0.02)
      }
    }
  })

  it.each(STAGES)('refuses the writes it does not act out while %s', async (stage) => {
    const trpc = client(stage)
    await expect(trpc.meetups.setMyStart.mutate({ meetupId, townId: 1, maxMinutes: 60 })).rejects.toThrow(
      SAMPLE_READ_ONLY,
    )
    await expect(trpc.invites.send.mutate({ meetupId, emails: ['a@b.co'] } as never)).rejects.toThrow(SAMPLE_READ_ONLY)
  })

  it('adds a searched place to the shortlist, then refuses it twice and past the limit', async () => {
    const state = newSampleState()
    const trpc = client('planning', state)
    const found = await trpc.venues.search.query({ meetupId, kind: 'cafe', averageWeight: 0, limit: 40 })
    const [first, ...rest] = found.venues.filter((v) => !v.onShortlist)
    const added = await trpc.venues.add.mutate({ meetupId, venueToken: first!.token, note: 'Big tables' })
    expect(added.label).toBe(`${first!.name}, ${first!.town}`)

    const list = await trpc.shortlist.list.query({ meetupId })
    expect(list.items).toHaveLength(4)
    expect(list.items.at(-1)).toMatchObject({ label: added.label, note: 'Big tables', addedBy: 'Maya' })
    const again = await trpc.venues.search.query({ meetupId, kind: 'cafe', averageWeight: 0, limit: 40 })
    expect(again.venues.find((v) => v.token === first!.token)?.onShortlist).toBe(true)
    await expect(trpc.venues.add.mutate({ meetupId, venueToken: first!.token })).rejects.toThrow(/already/)

    for (const v of rest.slice(0, 4)) await trpc.venues.add.mutate({ meetupId, venueToken: v.token })
    await expect(trpc.venues.add.mutate({ meetupId, venueToken: rest[4]!.token })).rejects.toThrow(/full/)
    await trpc.shortlist.remove.mutate({ meetupId, itemId: added.id })
    expect((await trpc.shortlist.list.query({ meetupId })).items).toHaveLength(7)
  })

  it('gives every added place an id of its own, even after one is taken off', async () => {
    const trpc = client('planning', newSampleState())
    const found = await trpc.venues.search.query({ meetupId, kind: 'cafe', averageWeight: 0, limit: 40 })
    const [a, b, c] = found.venues.filter((v) => !v.onShortlist)
    const first = await trpc.venues.add.mutate({ meetupId, venueToken: a!.token })
    await trpc.venues.add.mutate({ meetupId, venueToken: b!.token })
    await trpc.shortlist.remove.mutate({ meetupId, itemId: first.id })
    await trpc.venues.add.mutate({ meetupId, venueToken: c!.token })
    const ids = (await trpc.shortlist.list.query({ meetupId })).items.map((i) => i.id)
    expect(ids).toHaveLength(5)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it("rechecks which places suit everyone when the visitor changes Maya's must-haves", async () => {
    const trpc = client('planning', newSampleState())
    const search = () => trpc.venues.search.query({ meetupId, kind: 'restaurant', averageWeight: 0, limit: 40 })
    const before = (await search()).venues.filter((v) => v.suitsEveryone)
    expect(before.some((v) => !v.features.includes('Vegan options'))).toBe(true)
    await trpc.venues.setMyNeeds.mutate({ meetupId, needs: [{ need: 'vegan', strength: 'must' }] })
    const after = (await search()).venues.filter((v) => v.suitsEveryone)
    expect(after.every((v) => v.features.includes('Vegan options') && v.features.includes('Wheelchair access'))).toBe(
      true,
    )
  })

  it('answers a chat message and keeps it in the history', async () => {
    const state = newSampleState()
    const trpc = client('planning', state)
    const before = await trpc.checkin.history.query({ meetupId })
    const sent = await trpc.checkin.send.mutate({ meetupId, text: 'Can we go somewhere with a patio?' })
    expect(sent.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(sent.messages[1]!.text).toMatch(/sample/)
    const after = await trpc.checkin.history.query({ meetupId })
    expect(after.messages).toHaveLength(before.messages.length + 2)
    expect(new Set(after.messages.map((m) => m.id)).size).toBe(after.messages.length)
  })

  it("carries the visitor's shortlist into the vote, and their ballot into the result", async () => {
    const state = newSampleState()
    const stages: SampleStage[] = []
    const planning = client('planning', state, (next) => stages.push(next))
    const found = await planning.venues.search.query({ meetupId, kind: 'bar', averageWeight: 0 })
    const mine = await planning.venues.add.mutate({ meetupId, venueToken: found.venues[0]!.token })
    await planning.vote.open.mutate({ meetupId, deadline: null })
    await settle()
    expect(stages).toEqual(['voting'])

    const voting = client('voting', state, (next) => stages.push(next))
    const status = await voting.vote.status.query({ meetupId })
    expect(status.candidates.map((c) => c.id)).toContain(mine.id)
    expect(status.deadline).toBeNull()
    await expect(voting.vote.cast.mutate({ meetupId, ranking: [mine.id] })).rejects.toThrow(/every place/)
    const ranking = [mine.id, ...status.candidates.map((c) => c.id).filter((id) => id !== mine.id)]
    const cast = await voting.vote.cast.mutate({ meetupId, ranking })
    expect(cast.token).toMatch(/^[A-Za-z0-9_-]{32}$/)
    await settle()
    expect(stages).toEqual(['voting', 'decided'])

    const decided = await client('decided', state).vote.status.query({ meetupId })
    expect(decided.turnout.voted).toBe(4)
    expect(decided.result?.winner).not.toBeNull()
    const firstRound = decided.result!.rounds[0]!
    expect(firstRound.tallies.find((t) => t.id === mine.id)?.votes).toBe(1)
  })

  it("explains the decided sample's tie-breaks instead of calling the winner the only place left", async () => {
    const decided = await client('decided').vote.status.query({ meetupId })
    const rounds = decided.result!.rounds
    // Three places and four ballots: a tie in round 1, then a 2-2 tie in round 2.
    expect(rounds.map((r) => r.reason)).toEqual([
      'tie-broken-by-list-order',
      'tie-broken-by-earlier-round',
      'last-standing',
    ])
    expect(rounds[1]!.tied).toHaveLength(2)
    expect(rounds[1]!.tied).toContain(decided.result!.winner!.label)
    const why = whyItWon(rounds)
    expect(why[0]).toContain(`${decided.result!.winner!.label} and `)
    expect(why[0]).toContain('tied 2–2 in round 2')
    expect(why.join(' ')).not.toContain('only place')
  })

  it('closes the vote without the visitor, and sets the meetup time', async () => {
    const state = newSampleState()
    const stages: SampleStage[] = []
    const voting = client('voting', state, (next) => stages.push(next))
    await expect(
      voting.calendar.setTime.mutate({ meetupId, startsAt: new Date(0), timeZone: 'UTC', durationMinutes: 60 }),
    ).rejects.toThrow(/future/)
    const startsAt = new Date(Date.now() + 30 * 24 * 60 * 60_000)
    await voting.calendar.setTime.mutate({ meetupId, startsAt, timeZone: 'America/New_York', durationMinutes: 90 })
    await voting.vote.close.mutate({ meetupId })
    await settle()
    expect(stages).toEqual(['decided'])
    const decided = await client('decided', state).vote.status.query({ meetupId })
    expect(decided.turnout.voted).toBe(3)
    expect(decided.when?.startsAt).toEqual(startsAt)
    expect(decided.result?.winner).not.toBeNull()
  })

  it('offers only towns whose name North Carolina has once, where they really are', () => {
    // Rows are [id, name, region, country, lat, lng, population].
    const rows = JSON.parse(readFileSync('server/places/towns.json', 'utf8')) as [
      number,
      string,
      string,
      ...unknown[],
    ][]
    const ncCount = new Map<string, number>()
    for (const [, name, region] of rows) if (region === 'NC') ncCount.set(name, (ncCount.get(name) ?? 0) + 1)
    const ambiguous = SAMPLE_TOWNS.filter(([, name]) => ncCount.get(name.replace(/, NC$/, '')) !== 1)
    expect(ambiguous.map(([, name]) => name)).toEqual([])
    expect(new Set(SAMPLE_TOWNS.map(([, name]) => name)).size).toBe(SAMPLE_TOWNS.length)
  })

  it('finds fair towns, and the Favor choice changes their order', async () => {
    const trpc = client('planning')
    const tops = []
    for (const averageWeight of WEIGHTS) {
      const fair = await trpc.meetups.fairAreas.query({ meetupId, averageWeight })
      expect(fair.areas.length).toBeGreaterThan(1)
      tops.push(fair.areas[0]!.name)
    }
    expect(new Set(tops).size).toBeGreaterThan(1)
  })

  it('lists a page of made-up places for every kind and weight, each named once', async () => {
    const trpc = client('planning')
    for (const kind of VENUE_KINDS) {
      for (const averageWeight of WEIGHTS) {
        const found = await trpc.venues.search.query({ meetupId, kind, averageWeight, limit: 10 })
        expect(found.venues).toHaveLength(10)
        expect(found.more).toBe(true)
        expect(new Set(found.venues.map((v) => v.name)).size).toBe(found.venues.length)
        expect(found.venues.every((v) => v.address === null && v.website === null)).toBe(true)
      }
    }
  })

  it('opens the vote on the shortlist and declares a winner from it', async () => {
    const shortlist = await client('voting').shortlist.list.query({ meetupId })
    expect(shortlist.items.length).toBe(3)
    const voting = await client('voting').vote.status.query({ meetupId })
    expect(voting.candidates.map((c) => c.id)).toEqual(shortlist.items.map((i) => i.id))
    expect(voting.deadline!.getTime()).toBeGreaterThan(Date.now())
    const decided = await client('decided').vote.status.query({ meetupId })
    expect(decided.result?.winner?.label).toBeTruthy()
    expect(shortlist.items.map((i) => i.label)).toContain(decided.result!.winner!.label)
  })

  it('offers a calendar file for the made-up winner once decided, with no directions', async () => {
    expect(await client('planning').calendar.mine.query({ meetupId })).toBeNull()
    expect(await client('voting').calendar.mine.query({ meetupId })).toBeNull()
    const trpc = client('decided')
    const status = await trpc.vote.status.query({ meetupId })
    const winner = (await trpc.shortlist.list.query({ meetupId })).items.find((i) => i.id === status.result!.winner!.id)
    const mine = await trpc.calendar.mine.query({ meetupId })
    expect(mine?.ics).toContain('BEGIN:VEVENT')
    expect(mine?.ics).toContain('SUMMARY:Saturday lunch (sample)')
    expect(mine?.ics.replace(/\r\n /g, '')).toContain(winner!.venue!.name)
    expect(mine?.ics).not.toMatch(/GEO:|URL:|maps/)
    expect(mine?.googleUrl).toMatch(/^https:\/\/calendar\.google\.com\//)
  })

  it('holds no email address, phone number or link', async () => {
    for (const stage of STAGES) {
      const handlers = sampleHandlers(stage)
      const outputs: unknown[] = []
      // The calendar file is the app's own, not sample data; its test is below.
      for (const path of readsInMeetupPage().filter((p) => p !== 'calendar.mine')) {
        const handler = findHandler(handlers, path)
        if (!handler) continue
        const input = { meetupId, averageWeight: 0, kind: 'restaurant', limit: 40, q: 'ra', token: 'x' }
        outputs.push(await handler(input))
      }
      const text = JSON.stringify(outputs)
      expect(text).not.toMatch(/@|https?:|www\.|\d{3}[-. )]\d{3}[-. ]\d{4}/)
    }
  })
})
