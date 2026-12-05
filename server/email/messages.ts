import { escapeHtml, type Email } from './email.js'

/** Names and titles are typed by members; keep them short in a subject line. */
function clip(value: string, max: number): string {
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function layout(paragraphs: string[], button: { label: string; url: string }, footer: string): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px">${p}</p>`).join('')
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#fffbea;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1f2933;line-height:1.5">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px">
<p style="margin:0 0 16px;font-weight:600">Tiny Bee</p>
${body}
<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="background:#f5b301;color:#1f2933;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block">${escapeHtml(button.label)}</a></p>
<p style="margin:0;font-size:13px;color:#52606d">${footer}</p>
</div></body></html>`
}

export function signInEmail(to: string, url: string, minutes: number): Email {
  return {
    to,
    subject: 'Your Tiny Bee sign-in link',
    text: [
      'Use this link to sign in to Tiny Bee:',
      url,
      '',
      `It works once, for the next ${minutes} minutes.`,
      "If you didn't ask for it, you can ignore this email.",
    ].join('\n'),
    html: layout(
      ['Tap the button to sign in to Tiny Bee.'],
      { label: 'Sign in', url },
      `It works once, for the next ${minutes} minutes. If you didn't ask for it, you can ignore this email.`,
    ),
  }
}

export function inviteEmail(options: {
  to: string
  inviter: string
  title: string
  url: string
  idempotencyKey: string
}): Email {
  const inviter = clip(options.inviter, 60)
  const title = clip(options.title, 80)
  return {
    to: options.to,
    subject: `${inviter} invited you to "${title}" on Tiny Bee`,
    text: [
      `${inviter} invited you to help pick a place for "${title}".`,
      "Tiny Bee finds somewhere that's a fair drive for everyone. Open the meetup to join:",
      options.url,
      '',
      `You got this because ${inviter} entered your email address on Tiny Bee. If you don't know them, you can ignore it.`,
    ].join('\n'),
    html: layout(
      [
        `${escapeHtml(inviter)} invited you to help pick a place for <strong>${escapeHtml(title)}</strong>.`,
        "Tiny Bee finds somewhere that's a fair drive for everyone.",
      ],
      { label: 'Open the meetup', url: options.url },
      `You got this because ${escapeHtml(inviter)} entered your email address on Tiny Bee. If you don't know them, you can ignore it.`,
    ),
    idempotencyKey: options.idempotencyKey,
  }
}

export function calendarInviteEmail(options: {
  to: string
  title: string
  place: string
  /** The meetup's time, already written out in its own time zone. */
  when: string
  /** A line about this member's own drive, or null when they have no start. */
  drive: string | null
  directionsUrl: string
  url: string
  ics: string
  /** True when this replaces an invite sent for an earlier time. */
  update: boolean
  idempotencyKey: string
}): Email {
  const title = clip(options.title, 80)
  const place = clip(options.place, 80)
  const lead = options.update
    ? `The time for "${title}" changed. It's now ${options.when}, at ${place}.`
    : `The group picked ${place} for "${title}". It's ${options.when}.`
  const attached = options.update
    ? 'The updated calendar invite is attached. Open it to update the event in your calendar. If you added the meetup with the Google Calendar link, delete that event and add this one instead.'
    : 'The calendar invite is attached. Open it to add the meetup to your calendar.'
  return {
    to: options.to,
    subject: `${options.update ? 'Updated: ' : ''}"${title}" at ${place}, ${options.when}`,
    text: [
      lead,
      attached,
      ...(options.drive ? ['', options.drive] : []),
      `Directions: ${options.directionsUrl}`,
      '',
      `The meetup: ${options.url}`,
      '',
      "You got this because you're a member of this meetup on Tiny Bee.",
    ].join('\n'),
    html: layout(
      [
        options.update
          ? `The time for <strong>${escapeHtml(title)}</strong> changed. It's now ${escapeHtml(options.when)}, at ${escapeHtml(place)}.`
          : `The group picked <strong>${escapeHtml(place)}</strong> for ${escapeHtml(title)}. It's ${escapeHtml(options.when)}.`,
        escapeHtml(attached),
        ...(options.drive ? [escapeHtml(options.drive)] : []),
        `<a href="${escapeHtml(options.directionsUrl)}">Get directions</a>`,
      ],
      { label: 'Open the meetup', url: options.url },
      "You got this because you're a member of this meetup on Tiny Bee.",
    ),
    attachments: [{ filename: 'meetup.ics', content: options.ics }],
    idempotencyKey: options.idempotencyKey,
  }
}
