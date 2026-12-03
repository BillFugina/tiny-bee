import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTRPCClient } from '@trpc/client'
import { describe, expect, it } from 'vitest'
import type { AppRouter } from '../server/routers/index.js'
import { FAVOR_CHOICES, VENUE_KINDS } from '../shared/schemas.js'
import { findHandler, sampleLink } from '../src/sample/link.js'
import { SAMPLE_MEETUP_ID, SAMPLE_READ_ONLY, sampleHandlers, type SampleStage } from '../src/sample/meetup.js'

const STAGES: SampleStage[] = ['planning', 'voting', 'decided']
const WEIGHTS = FAVOR_CHOICES.map((c) => c.weight)
const meetupId = SAMPLE_MEETUP_ID

/** Reads the meetup page makes that the sample switches off, and why they never run. */
const NOT_CALLED: Record<string, string> = {
  'meetups.preview': 'only for people who have not joined; the sample viewer is a member',
  'meetups.invitePreview': 'only for signed-out visitors to a real invite link; the sample renders the member view',
  'meetups.suggestAddresses': 'exact addresses are off (addressSearch is false)',
  'maps.people': 'maps are off (maps.config is null)',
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

function client(stage: SampleStage) {
  return createTRPCClient<AppRouter>({ links: [sampleLink(stage)] })
}

describe('sample meetup', () => {
  it('answers every read the meetup page makes', () => {
    const reads = readsInMeetupPage()
    expect(reads).toContain('venues.search')
    const handlers = sampleHandlers('planning')
    const missing = reads.filter((path) => !findHandler(handlers, path) && !(path in NOT_CALLED))
    expect(missing).toEqual([])
  })

  it.each(STAGES)('refuses every write while %s', async (stage) => {
    const trpc = client(stage)
    await expect(trpc.vote.open.mutate({ meetupId } as never)).rejects.toThrow(SAMPLE_READ_ONLY)
    await expect(trpc.venues.add.mutate({ meetupId, venueToken: 'sample-token-x' })).rejects.toThrow(SAMPLE_READ_ONLY)
    await expect(trpc.checkin.send.mutate({ meetupId, text: 'hi' })).rejects.toThrow(SAMPLE_READ_ONLY)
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

  it('holds no email address, phone number or link', async () => {
    for (const stage of STAGES) {
      const handlers = sampleHandlers(stage)
      const outputs: unknown[] = []
      for (const path of readsInMeetupPage()) {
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
