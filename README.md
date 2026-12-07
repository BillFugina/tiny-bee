# Tiny Bee

A group meetup planner where an agent talks with each member privately, finds
places that are fair for everyone, and runs the vote. Members can also take part
through their own agents over MCP.

Live at https://tiny-bee.billfugina.com. See [Features](#features) for what
works today and what's planned.

## Features

### Live

- **Sign-in:** email and password, or a sign-in link by email.
- **Meetups:** create one, share its invite link, or email invites from the
  meetup page and see who was invited and who joined. Someone who opens the
  link signed out sees the meetup's name, who's planning it and how Tiny Bee
  works, with a button that opens sign-up.
- **Private check-in:** each member chats with a planner agent (Claude) that
  saves their starting town, longest drive and private needs, like a budget or a
  time they must leave. Other members see their town and longest drive, never
  the chat, notes or needs.
- **Fair areas:** the towns with the shortest longest drive, with a Favor
  choice (Equal drives, Balanced, Least total driving) that blends in the
  group's average drive. They decide where Tiny Bee looks for venues; the
  group never votes on a town.
- **Real driving times:** the finalists are scored on road times from
  Geoapify's route matrix, not straight-line distance. See
  [How drive times work](#how-drive-times-work).
- **Exact address (optional):** a member can pick their street address from a
  search, so their drive times start from home instead of the town's center.
  Only a point rounded to about 100 m is kept, never the address, and nobody
  else sees it. See [Exact addresses](#exact-addresses).
- **Venues:** real restaurants, bars and pubs, cafés and things to do
  (cinemas, bowling, escape rooms, museums and more) in the fairest towns, each
  with every member's drive time, its kind or cuisine, opening hours, website
  and features like vegetarian options, when the map lists them. Members
  shortlist venues, and one vote settles where they meet. Members can also add
  a place they know. See [Venues](#venues).
- **Private venue needs:** each member marks needs like vegetarian options or
  wheelchair access as a must-have or a nice-to-have. Must-haves quietly leave
  out places the map says lack them, nice-to-haves move places up, and nobody
  sees whose need it is.
- **Saved preferences:** a member who always leaves from the same place can save
  their start, longest drive, exact address and venue needs as their usual, and
  every meetup they start or join fills them in. They can still change anything
  for one meetup, and the planner confirms the usual instead of asking again.
  See [Saved preferences](#saved-preferences).
- **Maps:** a Google map on the venues step shows where everyone starts, how
  far each can drive within their limit (shaded areas), the fair towns where
  those areas overlap, and the venues found there, numbered to match the list.
  A tap on a pin jumps to its card. The vote shows the ballot's places on a map,
  and the result shows the winner. See [Maps](#maps).
- **Shortlist:** members add venues, with notes. A few older meetups
  shortlisted towns, and their results still show.
- **Vote:** anonymous ranked-choice (instant-runoff) with an optional deadline.
  Every member ranks the whole shortlist, by dragging or with arrows. Members
  see turnout, not choices, and everyone sees the result when it closes.
- **Calendar invite:** the organizer sets when the group meets. Once the vote
  picks a place, every member is emailed an .ics invite with their own drive
  time and a directions link, and can add it from the meetup page too. See
  [How calendar invites work](#how-calendar-invites-work).
- **Bring your own agent:** an MCP server with OAuth, so a member's own agent
  (Claude, Codex or any MCP client) can join, check in, add to the shortlist and
  vote once the member confirms. See [Connecting your own agent](#connecting-your-own-agent).
- **Live updates:** open meetup pages refresh when anyone makes a change.
- **Readable by agents:** the home page and /agents are served as plain HTML,
  with `robots.txt` and `llms.txt`.
- **A screen for each step:** the meetup page follows the group from the
  private planner, to the venues and shortlist, to the ranked vote and
  the result, with the invite link and members a tap away in the header band.
- **Light and dark themes:** a warm honey look, in light and dark versions. The
  app follows the device's setting until a member picks one with the switch in
  the header, and remembers that choice on the device.

### Planned

From the MVP scope, not built yet:

- **Agent safeguards:** an audit log of tool calls and scripted evals, including
  leak tests, in CI.

Later:

- Transit, then flights, for groups spread far apart.
- Per-person fairness weights and travel cost.
- Picking the date too, and comparing voting methods on the same ballots.
- Reminders and rescheduling, and members' agents negotiating with each other.
- Phone sign-in, push notifications and a mobile app.

Wish list:

- **Location and ETA on the day:** members can choose, per meetup, to share
  their exact location on a map or only their ETA. Sharing is off by default,
  keeps only the latest position and stops on its own after the meetup. ETAs
  come from the same routing service as real driving times, counted to the venue
  (or the town's center for a town), and positions go out over the live
  updates channel.
- **Mobile app for background location:** the web app can share location only
  while it's open on the phone, so sharing in the background needs a native app.
- **Fairness over time:** for groups that meet often, whoever drove farthest last
  time gets a shorter drive next time.
- **Carpools:** pair up members whose routes overlap and suggest a pickup point.
- **Leave-by times:** use traffic at the meetup hour to tell each member when to
  set off.
- **More venue filters:** kid-friendly, quiet or price, which the map data
  doesn't carry yet.
- **Repeat a meetup:** start the next one with the same group and settings in one
  tap.

From the design mockups, not built yet:

- **Notifications:** an in-app list of what changed in your meetups.
- **Meetup details:** a purpose, a date and a countdown to the day.
- **Share shortlist:** send the current shortlist to the group from the venues
  screen.
- **Sort and venue menus:** sort the venues and act on one from its card.
- **Profile menu:** a menu under the profile button in the header.

## How it works

### Connecting your own agent

Add `https://tiny-bee.billfugina.com/api/mcp` as a remote MCP server in your
agent ([step-by-step for Claude, Claude Code and Codex](https://tiny-bee.billfugina.com/agents)). It registers itself, sends you to tiny-bee to sign in, and asks you to
allow it. After that it acts as you, and only you, in meetups you're in: list
and create meetups, join by invite link, set your start and private notes, look
at fair areas and the shortlist, add places, and vote. It casts a ballot only
with `memberConfirmed: true`, which the tool tells it to send only after you've
approved that exact ranking.

Under the hood: Better Auth's MCP plugin is the OAuth 2.1 server (dynamic
client registration, PKCE, tokens bound to `/api/mcp` with the `meetups`
scope), and `/api/mcp` is a stateless Streamable HTTP endpoint built on the
official MCP TypeScript SDK. Discovery lives at
`/.well-known/oauth-protected-resource/api/mcp`. Agents that receive their code
on a local port (`http://localhost:PORT/callback`) are allowed; any other plain
http redirect is refused. Changing `BETTER_AUTH_SECRET` makes the stored token
signing key unreadable, so clear the `jwks` table if you ever rotate it.

The public pages (home and /agents) are also rendered to plain HTML at build
time (`npm run prerender`), so agents and fetchers that don't run JavaScript can
read them. The prerendered home page becomes `dist/index.html`, and the empty app
shell moves to `dist/app.html`, which `vercel.json` serves for every other route.
`public/robots.txt` and `public/llms.txt` point agents at these pages.

### How drive times work

The fairness engine (`domain/fairness/engine.ts`) never asks a maps service to
search everywhere. It takes the midpoint of everyone's start plus the towns
around the group, estimates every trip from straight-line distance to drop the
clear misses, and keeps about 15 finalists. Only then does it ask for real
times: one matrix of members x finalists, through a `TravelTimeProvider`.

In the app that provider is Geoapify's Route Matrix API (`server/routing/`,
plain fetch, no SDK), driving without traffic. Only coordinates go out (towns,
plus any member's optional exact start), never names. Trips already priced are kept in the `travel_time` table for 30
days, keyed by rounded coordinates rather than by member, so page loads and
Favor changes only pay for trips nobody has asked about yet. A typical meetup
costs well under 200 of the free plan's 3,000 daily credits the first time and
nothing after that.

If Geoapify fails or the key is missing, the page falls back to the estimates
and says so under the list (`estimated: true` in the API and the planner's
tool), so a routing outage never takes the page down. The free plan asks for
Geoapify and OpenStreetMap credit, which sits under the list and in the footer.

The estimates still choose the finalists, so a place the estimates rank badly
(say, across water with no bridge) can be dropped before real times are
fetched. The result is the fairest of the places checked.

### Exact addresses

Once a member has a starting town, they can open "Use my exact address for drive
times" under it and pick their address from Geoapify's Address Autocomplete
(`server/places/address.ts`). The lookup runs on the server, so the key stays
out of the browser and Geoapify never sees the member's IP address. Suggestions
are limited to 60 km around their town. The browser waits for three characters
and a short pause before each lookup, and each member is held to 30 lookups a
minute, since every lookup costs 1 of the same 3,000 daily credits.

Apartment, unit and suite numbers ("#109", "Apt 4B") are dropped before the
lookup, since map data doesn't have them and a 100 m point doesn't need them.
When autocomplete finds nothing for what looks like a whole address, the server
tries Geoapify's plain geocoding search with the same 60 km limit, and a lookup
that times out is tried once more, so one lookup can cost a few credits. A saved
address can be changed or removed from the same spot.

Members can also give the planner their address in the check-in chat (or an
agent over MCP): `set_my_exact_address` looks it up the same way, saves the best
match near their town and tells them which address it matched, and
`clear_my_exact_address` removes it. The point is saved the same way, but what
they type in the chat stays in their private check-in history.

Only the picked point is saved, rounded to 3 decimals (about 100 m), in
`meetup_member.exact_lat` and `exact_lng`. The address text is never stored
with it. Other members, the meetup page and the planner see only the town. The exact
point is used only as the member's origin for real drive times: the midpoint and
the towns considered still come from everyone's town, so the midpoint can't be
worked back to anyone's home, and when the page falls back to straight-line
estimates it uses the town too. Removing the address, or picking another town,
clears the point and deletes cached trips from it. Without `GEOAPIFY_API_KEY`
the option doesn't appear.

### Saved preferences

Under their starting point, "Save as my usual" copies a member's start, drive
limit, exact start (if they added one) and venue needs from that meetup into
`member_profile`, one row per person. When they create or join a meetup, those
values are written onto their new `meetup_member` row (`fillFromProfile` in
`server/meetups/profile.ts`); a row they've already filled in is never
overwritten, so joining again changes nothing. Changing anything in a meetup
changes only that meetup, and the planner section shows when it differs from
the usual, with "Use my usual" and "Save these instead". Saving never changes
a meetup either, so meetups they're already in keep what they have.

What's saved is as private as the meetup values it came from: only the member
and their own agents can read it, other members still see only the town, and
the exact point is copied server-side and reported only as saved or not. The
home page shows the saved preferences, with buttons to remove the saved exact
address or forget them all. The planner sees them through `get_meetup` and can
save or apply them with `save_my_preferences` and `use_my_saved_preferences`
(also MCP tools), but only when the member asks or agrees. Free-text notes from
the check-in, like a budget, stay per meetup.

### Venues

On the venues step, Tiny Bee looks for real places with Geoapify's
Places API (`server/places/venues.ts`), using the same `GEOAPIFY_API_KEY` and
daily credits as drive times (1 credit per 20 places). A search looks across
each of the three fairest areas at five spots (the center and 5 km north, east,
south and west, 20 places each, so 5 credits an area) so results cover the
whole town rather than the blocks nearest its center. Calls are paced to 5 a
second for Geoapify's free plan. It keeps places confirmed to suit everyone
first, picks finalists at least 1.5 km apart where the town allows, then scores
them on everyone's drive time the same way as the towns. It shows 10 at a time,
with each area getting an even share; "Show more places" adds 10 more, up to 40,
without reshuffling the ones already shown. Each place is placed in its nearest town, and the winning venue settles the
town. The Favor choice changes which towns are searched, and the page says where
it looked. Each venue shows what the map lists: kind or cuisine, address,
opening hours, website and features.

OpenStreetMap has no ratings or prices, so with `GOOGLE_PLACES_API_KEY` set,
each venue on screen (and each shortlisted venue that came from a search) also
shows Google's short description (when Google has one), stars, review count,
price level and price range, linked to Google Maps (`server/places/googleRatings.ts`). Each venue is looked up by name
with Places API (New) Text Search, biased to its own point, and only a Google
place within 250 m with a matching name counts. Google's terms don't allow
caching any of this, so nothing is stored and the browser holds them only
while they're on screen. Google bills each lookup (the description puts it
in the Text Search Enterprise + Atmosphere tier), so each member gets 60 venue
lookups a minute. The planner chat doesn't use them. Without the key, venues show no ratings.

Each member's venue needs are kept in `member_venue_need` and only ever read for
that member, or combined for the whole group. The search asks the map for the
group's must-haves, drops places whose own details say no, and moves up places
that have a nice-to-have. Map data often leaves these details out, so unknown is
kept as unknown, never as a yes. The page shows only whether a place suits
everyone's needs, and the viewer's own fit, never whose need it misses.

Search results reach the browser as signed tokens (an HMAC keyed from
`BETTER_AUTH_SECRET`, good for a day, tied to the meetup), so a member or an
agent can't add a place with made-up details or coordinates. A place a member
adds by name sits at its town's center with no details. Without
`GEOAPIFY_API_KEY`, search is off and members can still add places by name.

### Maps

With `GOOGLE_MAPS_BROWSER_KEY` set, the meetup pages show Google maps
(`src/components/MeetupMap.tsx`, loaded straight from Google with no SDK). The
venue cards carry Google's stars, prices and descriptions, and Google's terms
allow those only beside a Google map, so the maps are Google's. The browser key
is meant to be in the page: restrict it in Google Cloud to the Maps JavaScript
API and to this app's own addresses. `GOOGLE_MAPS_MAP_ID` is optional and gives
Google's own dark style; without it the dark theme styles the map in code.
Without the browser key there are no maps and every page works as before.

The venues step's map shades each member's drive limit as an area
(`server/maps/reach.ts`), from Google's Isochrones API, which is in preview.
Areas start from each member's town, never an exact address, so the map shows
nothing the group can't already see. Google draws drives of up to an hour, so a
longer limit is shaded at an hour and the legend says so. The server asks with
`GOOGLE_ISOCHRONES_API_KEY`, or with `GOOGLE_PLACES_API_KEY` when that's not
set (allow the Isochrones API on that key). Areas are drawn fresh and the
browser holds them only while they're on screen. If Google ends the preview,
`MAP_REACH_PROVIDER=geoapify` draws them with Geoapify's isolines instead
(its free plan only draws short drives), and `off` hides them.

### How the check-in stays private

Each member's chat and notes are stored under that member and only ever read
for them. The planner's tools act as that one member in that one meetup: no
tool input can name another member or meetup. Other members reach the planner
by name and starting town only (their drive limits and notes never do, though
the meetup page shows every member their town and longest drive), and it
has no ballot tools at all. It adds to the shortlist only when the member asks.
Without an `ANTHROPIC_API_KEY` the chat shows as switched off and the rest of
the app works as before.

### How pages stay current

When a member joins, sets their start, changes the shortlist or votes, from
the app or through their own agent, the server publishes a bare `changed`
message to that meetup's Ably channel (`meetup:<id>`). Each open meetup page
listens with a short-lived token that can only subscribe to that one channel,
which the server hands out to members only, and refetches through tRPC as
usual. No meetup data goes through Ably. Without an `ABLY_API_KEY` pages
refresh only after your own changes, and everything else works as before.

### How email works

Sign-in links and meetup invites go out through Resend's REST API (plain
fetch, no SDK) from `noreply@notify.billfugina.com`, or whatever `EMAIL_FROM`
says. Any member can email the meetup's link to up to 10 addresses at a time
from the meetup page. People already in the meetup are skipped, the same
address isn't emailed about the same meetup twice in 24 hours, and one member
can send at most 20 invites a day, so the form can't be used to send mail in
bulk. A send that hits a rate limit or a server error is retried twice with
the same idempotency key, so a retry never sends a second copy. Without a
`RESEND_API_KEY`, sign-in links are written to the server log instead and the
invite form is hidden.

Under the form, "Email invites" lists each invited address with when it was
last sent and whether someone with that address has joined. The organizer sees
every invite; other members see only the ones they sent, since the addresses
belong to other people.

### How calendar invites work

The organizer sets an optional date, start time and length (two hours unless
they pick another) in "When you meet", in their browser's time zone (a time
already set keeps its own zone when changed). Once the
vote has a winner and a time is set, every member is emailed an invite with a
`meetup.ics` attached: the winning place, its address, the member's own drive
time from where they start, and a directions link that opens from wherever
their phone is. The results page offers the same file to download, and a
Google Calendar link.

Invites go out when the vote closes (the organizer closes it, the last ballot
comes in through the app or an agent, or the first page load after the
deadline), and when the organizer sets the time after the vote. A vote that
closes without a time waits for one. Changing the time sends an update with
the same UID and a higher SEQUENCE; the time can be set 10 times at most.
Calendar apps that match events by UID when the file is opened (Apple
Calendar, Outlook) move the event instead of adding a second. Not every app
does, and an event added with the Google Calendar link has no UID to match, so
the update email says to delete the old event and add the new one if it
doesn't move.

A `calendar_invite` row per member is claimed before each email and settled
after it, so a member gets each version once even with several requests at a
time. A send that hits a rate limit or an outage gives its row back and is
tried on a later page load; a refused address is settled unsent and not
retried until the time changes. If a request dies mid-send, its claim is taken
over after 15 minutes; the retry reuses the idempotency key, so Resend won't
send a second copy if the first did go out. The file is written in UTC, so
every calendar shows it in the reader's own zone. When editing, the form shows
and keeps the meetup's own time zone. Without a `RESEND_API_KEY` no invites
are emailed, but the download still works.

### How the vote stays anonymous

When a member votes, one SQL statement writes two unlinked rows: a receipt
(meetup and member, so turnout and "already voted" work) and a ballot (meetup,
ranking, and a hash of a one-time token). Neither has a timestamp. The token
goes back to the voter's browser and is the only way to see or change that
ballot before voting closes. Turnout is shown during the vote, but no totals.
The honest limit: someone with database access while voting is open could try
to match rows by insert order or timing, so this is privacy from other
members, not from the operator.

## Stack

| Layer    | Choice                                                                         |
| -------- | ------------------------------------------------------------------------------ |
| Web      | Vite + React single-page app, React Router, TanStack Form                      |
| API      | tRPC (fetch adapter) as a Vercel function at `/api/trpc`                       |
| Auth     | Better Auth (email and password, magic link) at `/api/auth`                    |
| MCP      | MCP TypeScript SDK at `/api/mcp`; Better Auth's MCP plugin as its OAuth server |
| Database | Neon Postgres via Drizzle ORM (Neon HTTP driver on Vercel)                     |
| Agent    | Claude via the Anthropic TypeScript SDK, with a small tool loop on the server  |
| Hosting  | Vercel: static SPA on the CDN, API as functions, a preview per branch          |
| CI       | GitHub Actions: lint, format, typecheck, migrations, drift check, tests, build |

Ably (live updates), Resend (email) and Geoapify (drive times) sit behind small
adapters. Later: Inngest (durable workflows) behind one too.

## Layout

```
api/            Vercel functions (thin wrappers around server/handlers.ts)
server/         tRPC routers, Better Auth, Drizzle schema and client, env
server/meetups/ meetup logic the routers call: members, shortlist, vote
server/agent/   the private check-in: planner prompt, tools and turn loop
server/mcp/     the MCP server for members' own agents (wraps the planner tools)
server/email/   the email adapter (Resend or the log) and the email templates
server/calendar/ .ics files and Google Calendar links (pure, no I/O)
server/routing/ drive times: the Geoapify adapter and the travel_time cache
server/maps/    map settings and drive-reach areas (Google Isochrones or Geoapify)
shared/         zod schemas used by both the browser and the server
domain/         pure logic with no I/O: the fairness engine and the instant-runoff count
src/            React app
drizzle/        generated SQL migrations (commit these)
scripts/        dev API server, migration runner and town list builder (TypeScript, run with tsx)
tests/          Vitest, with fast-check property tests for the domain logic
```

## Run it locally

Needs Node 22+ and a Postgres database (a local one, or a Neon branch).

```bash
npm install
cp .env.example .env      # then fill in DATABASE_URL and BETTER_AUTH_SECRET
npm run db:migrate
npm run dev               # web on http://localhost:5173, API on :3001
```

`npm run dev` runs Vite and a small Node server that serves the same handlers
the Vercel functions use, so local behaves like a deploy. Without a
`RESEND_API_KEY` in `.env`, magic links are written to the API's log.

## Changing the database

1. Edit `server/db/schema.ts`.
2. `npm run db:generate` to write a migration into `drizzle/`.
3. `npm run db:migrate` to apply it, and commit both.

CI fails if the schema and the migrations disagree.

## Deploying on Vercel

1. Import this repo as a new Vercel project (framework: Vite; `vercel.json`
   sets the build command and routes). When Vercel's GitHub app asks for repo
   access, choose only this repository.
2. Connect Neon. With an existing Neon account, start from the Neon console
   (Integrations > Vercel) so the database stays in that account, and turn on a
   database branch for each preview deployment. It sets `DATABASE_URL` per
   environment. Moving the app to another Vercel account later only means
   reconnecting this integration; the data stays put.
3. Add `BETTER_AUTH_SECRET` for Production and Preview (generate with the
   command in `.env.example`).
4. Optional: add `ANTHROPIC_API_KEY` for Production and Preview to switch on
   the planner chat. `PLANNER_MODEL` and `PLANNER_EFFORT` override its model
   (default `claude-haiku-5-5`, the cheapest; `claude-sonnet-5-5` or
   `claude-opus-5-5` cost more) and effort (default `low`).
5. Optional: add `ABLY_API_KEY` for Production and Preview so pages refresh
   by themselves. Create the key in Ably with only Publish and Subscribe, and
   limit it to channels matching `meetup:*`.
6. Optional: add `RESEND_API_KEY` for Production and Preview to email sign-in
   links and invites. Verify the sending domain in Resend first and give the
   key sending access only. `EMAIL_FROM` changes the sender (default
   `tiny-bee <noreply@notify.billfugina.com>`).
7. Optional: add `GEOAPIFY_API_KEY` for Production and Preview for real
   driving times, address lookups and venue search. Make a free Geoapify
   account and project, and copy the project's API key. Without it, drive times
   are estimates from distance and venues can only be added by name.
8. Optional: add `GOOGLE_PLACES_API_KEY` for Production and Preview to show
   Google descriptions, stars and prices on venues. In Google Cloud, make a project, turn on
   billing and **Places API (New)**, and create an API key restricted to that
   API. Google bills each lookup after a monthly free allowance, so set a
   daily request cap on the API's Quotas page.
9. Optional: add `GOOGLE_MAPS_BROWSER_KEY` for Production and Preview to show
   maps. In the same Google Cloud project, turn on **Maps JavaScript API** and
   **Isochrones API**, and create an API key restricted to the Maps JavaScript
   API, with website restrictions for the app's production and preview
   addresses. Then allow the Isochrones API on the `GOOGLE_PLACES_API_KEY` key,
   or put a separate key restricted to it in `GOOGLE_ISOCHRONES_API_KEY`.
   `GOOGLE_MAPS_MAP_ID` (a Map ID from Google Cloud's Map Management) is
   optional.
10. Push a branch: Vercel builds a preview, the build migrates that preview's
    Neon branch (`npm run vercel-build`), and the PR gets a link.

## Scripts

| Script                            | What it does                                           |
| --------------------------------- | ------------------------------------------------------ |
| `npm run dev`                     | Vite plus the local API server                         |
| `npm run build`                   | Typecheck and build the SPA                            |
| `npm test`                        | Vitest (database tests run when `DATABASE_URL` is set) |
| `npm run lint` / `npm run format` | ESLint / Prettier                                      |
| `npm run db:generate`             | New migration from the schema                          |
| `npm run db:migrate`              | Apply migrations to `DATABASE_URL`                     |
| `npm run db:studio`               | Drizzle Studio                                         |

## Town data

Members pick their starting town from `server/places/towns.json`, a trimmed
extract of [GeoNames](https://www.geonames.org/) (the `cities1000` set, via the
[`all-the-cities`](https://github.com/zeke/all-the-cities) package). It keeps
every US town the set has, plus places elsewhere with at least 15,000 people.
`npm run towns:build` regenerates it.

GeoNames data is licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), so the app credits
GeoNames in its footer. Keep that credit if you reuse the data.
