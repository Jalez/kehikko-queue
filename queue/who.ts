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

/** Who asked, whole, for a run's details: the agent and its session first when known, then where from. */
export function askedSaid(asker: Asker): string {
  return asker.agent || asker.session ? `${whoAsked(asker)}, ${asker.said}` : asker.said
}
