import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { distanceKm } from '../domain/fairness/geo.js'
import { createTownDirectory, townLabel, type TownRow } from '../server/places/directory.js'
import { EXCLUDED_TOWNS } from '../scripts/towns-excluded.js'

const rows = JSON.parse(readFileSync('server/places/towns.json', 'utf8')) as TownRow[]

/**
 * Town names a US state really has more than once in the list, each a separate
 * census place (checked against USGS GNIS and its Census codes, Dec 2026). A
 * name that turns up here unchecked, after a data refresh say, is most likely
 * a GeoNames second copy: see scripts/towns-excluded.ts.
 */
const REPEATED_NAMES: Record<string, number> = {
  'Salem, AR': 2,
  'Alta Sierra, CA': 2,
  'Bayview, CA': 2,
  'Green Valley, CA': 2,
  'Greenfield, CA': 2,
  'Live Oak, CA': 2,
  'Mountain View, CA': 2,
  'Lake Butler, FL': 2,
  'Lakewood Park, FL': 2,
  'Miami Gardens, FL': 2,
  'Midway, FL': 3,
  'Pine Ridge, FL': 2,
  'Plantation, FL': 2,
  'Georgetown, GA': 2,
  'Waimea, HI': 2,
  'Willowbrook, IL': 2,
  'Georgetown, IN': 2,
  'Highland, IN': 2,
  'Middlebury, IN': 2,
  'Worthington, KY': 2,
  'Bel Air, MD': 2,
  'Woodlawn, MD': 2,
  'Madawaska, ME': 2,
  'Lakeview, MI': 2,
  'Shelby, MI': 2,
  'Saint Augusta, MN': 2,
  'Fairview, NC': 2,
  'Flat Rock, NC': 2,
  'Fairview, NJ': 2,
  'Shrewsbury, NJ': 2,
  'Fairview, NY': 2,
  'Inwood, NY': 2,
  'Kensington, NY': 2,
  'Milton, NY': 2,
  'Northville, NY': 2,
  'Washington Heights, NY': 2,
  'Woodbury, NY': 2,
  'Mayfield, OH': 2,
  'Northridge, OH': 2,
  'Oakwood, OH': 2,
  'Bryn Mawr, PA': 2,
  'Edgewood, PA': 2,
  'Georgetown, PA': 2,
  'Maple Glen, PA': 2,
  'Middletown, PA': 2,
  'Morrisville, PA': 2,
  'Oakland, PA': 2,
  'Sun Valley, PA': 2,
  'Valley View, PA': 2,
  'Wilson, PA': 2,
  'Elgin, SC': 2,
  'Red Hill, SC': 2,
  'Springdale, SC': 2,
  'Fairmount, TN': 2,
  'Fairview, TX': 2,
  'Pinehurst, TX': 2,
  'Reno, TX': 2,
  'Shamrock, TX': 2,
  'Fairlawn, VA': 2,
  'Woodlawn, VA': 2,
  'Fairwood, WA': 2,
  'Newport, WA': 2,
  'Seymour, WI': 2,
}

describe('the town list', () => {
  it('leaves out every misplaced or duplicate row the build excludes', () => {
    const present = rows
      .filter(([id]) => EXCLUDED_TOWNS.has(id))
      .map(([id, name, region]) => `${id} ${name}, ${region}`)
    expect(present).toEqual([])
  })

  it('repeats a name within a US state only where the state really has two places by that name', () => {
    const count = new Map<string, number>()
    for (const [, name, region, country] of rows) {
      if (country !== 'US') continue
      const label = `${name}, ${region}`
      count.set(label, (count.get(label) ?? 0) + 1)
    }
    const repeated = Object.fromEntries([...count].filter(([, n]) => n > 1))
    expect(repeated).toEqual(REPEATED_NAMES)
  })

  it('finds one Farmville, Green Level and Walkertown in NC, where the towns really are', () => {
    const towns = createTownDirectory(rows)
    const real = {
      'Farmville, NC': { lat: 35.5954, lng: -77.5852 }, // Pitt County
      'Green Level, NC': { lat: 36.121, lng: -79.3442 }, // Alamance County
      'Walkertown, NC': { lat: 36.1754, lng: -80.1531 }, // Forsyth County
    }
    for (const [label, where] of Object.entries(real)) {
      const found = towns.search(label, 50).filter((t) => townLabel(t) === label)
      expect(found, label).toHaveLength(1)
      expect(distanceKm(found[0]!, where), label).toBeLessThan(2)
    }
  })
})
