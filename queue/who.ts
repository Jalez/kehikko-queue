import { sessionAddressText } from 'kehikot-module-protocol'

import type { Asker } from './queue.ts'

/* Pure: the page, the footer and the doors read it. */

/**
 * The agent session an asker belongs to, as `status` and the lists name it: the session it said
 * (`--session`, the agent's environment), else the conversation of its place. Null: no session
 * (a hook, a person's own terminal).
 */
export function sessionIdOf(asker: Asker): string | null {
  return asker.session || asker.conversation || null
}

/** Who asked, in a few words a person reads in a list: the agent and its session, or what the asker said. */
export function whoAsked(asker: Asker): string {
  const id = sessionIdOf(asker)
  const session = id ? `session ${id.slice(0, 8)}` : null
  if (asker.agent && session) return `${asker.agent} (${session})`
  if (asker.agent) return asker.agent
  if (session) return session
  return asker.said.replace(/, in \/.*$/, '')
}

/**
 * The asking session's address as `send_message` takes it (issue #59), written as the JSON an agent passes
 * back, or null when the host named none. The short id a list shows is for people, never an address.
 */
export function addressSaid(asker: Asker): string | null {
  const address = asker.address
  return address && typeof address.module === 'string' && typeof address.session === 'string' ? sessionAddressText(address) : null
}

/** Who asked, whole, for a run's details: the agent and its session first when known, then where from, then its address. */
export function askedSaid(asker: Asker): string {
  const who = asker.agent || asker.session ? `${whoAsked(asker)}, ${asker.said}` : asker.said
  const address = addressSaid(asker)
  return address ? `${who}; send_message address ${address}` : who
}

/** A place, as a person reads it: "Kehikko › queue on "Wide"". Pure: the doors pass the host's place. */
export function placeSaid(place: { project: string; projectName?: string | null; epic?: string | null; kehikko?: { name?: string | null } | null }): string {
  return `${place.projectName ?? place.project}${place.epic ? ` › ${place.epic}` : ''}${place.kehikko?.name ? ` on "${place.kehikko.name}"` : ''}`
}

/**
 * Who cancelled a run that was not theirs (issue #60), kept on the run: the session and place the
 * HOST named for the caller (or the session a shell named for itself), and the reason it gave.
 */
export interface Canceller {
  /** The agent session, or null when the caller named none. */
  session: string | null
  /** Where it was, in words (`placeSaid`), or null when it had no place. */
  place: string | null
  /** Why, in the canceller's own words: text, never markup. */
  reason: string
}

/** "session 1a2b3c4d in Kehikko › queue", "a shell", "an agent session with no place". */
export function cancellerSaid(by: Pick<Canceller, 'session' | 'place'>): string {
  const who = by.session ? `session ${by.session.slice(0, 8)}` : by.place ? 'an agent session' : 'a caller that named no session'
  return `${who}${by.place ? ` in ${by.place}` : ''}`
}

/** The most of a reason kept, in characters. */
export const REASON_MOST = 300

/** A reason as given, made one line and bounded; null when there is none worth the name. */
export function reasonOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const one = value.replace(/\s+/g, ' ').trim()
  return one ? one.slice(0, REASON_MOST) : null
}
