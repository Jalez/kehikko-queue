import { useCallback, useEffect, useState } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import type { SpacesRunsResult } from 'kehikot-module-protocol'
import { useNews } from 'kehikot-module-protocol/client/react'

import { Button } from '@/components/ui/button'
import { countSaid, projectNames, runSaid, SPACE_RUNS_ASKED, spaceRunsCarried, spaceRunsKept, spaceRunsOf, spaceRunsPoint, spaceRunsStamp, unqueueSaid, waitingSaid, type SpaceRunsPoint } from '@/space-runs'
import type { Host } from '@/wire/use-kehikot'

/**
 * Every project's Space runs (protocol 2.168.0, `everywhere`), read from the host: once as the page is hosted, then
 * again only when the host's news on them moves (`useNews`), never on a clock and not while the page is hidden. Null
 * outside a host, or from a host that does not answer (an older one with no project open). A host before 2.168.0
 * answers the open project's, which is drawn as it is.
 */
export function useSpaceRuns(host: Pick<Host, 'where' | 'request' | 'context' | 'visible'>, now: () => number = Date.now): SpaceRunsRead {
  const [runs, setRuns] = useState<SpacesRunsResult | null>(null)
  /* The chart's points: one per read, carried forward at the CPU sampler's tick (`tick`). No clock of its own. */
  const [points, setPoints] = useState<SpaceRunsPoint[]>([])
  const { request, where } = host
  const asks = where === 'hosted'
  const read = useCallback(async () => {
    if (!asks) return setRuns(null)
    try {
      const got = spaceRunsOf(await request('spaces.runs', { ...SPACE_RUNS_ASKED }))
      setRuns(got)
      if (got) setPoints((was) => spaceRunsKept(was, spaceRunsPoint(got, now())))
    } catch {
      setRuns(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, asks])
  /* The first read. Every project's, so opening another project changes nothing here. */
  useEffect(() => {
    void read()
  }, [read])
  /* No safety clock (protocol 2.179.0's `safetyMs` default): this page reads on news only, as the tests pin. */
  useNews(spaceRunsStamp(host.context), host.visible ?? true, () => void read(), { safetyMs: 0 })
  const tick = useCallback((at: number) => setPoints((was) => spaceRunsCarried(was, at)), [])
  return { runs, points, tick }
}

/** What `useSpaceRuns` holds: the last read, the chart's points, and `tick`, the CPU sampler's look carrying the last point forward. */
export interface SpaceRunsRead {
  runs: SpacesRunsResult | null
  points: SpaceRunsPoint[]
  tick: (at: number) => void
}

/** The person's cancel of one waiting start: sent on their press, and only then. Answers what to say, or null. */
export async function unqueue(request: Host['request'], id: string): Promise<string | null> {
  try {
    return unqueueSaid(await request('spaces.unqueue', { id }))
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * The section: every project's runs at work (project, space, title, conversation, since) and the starts waiting (place, title, why, since)
 * with Cancel on each. Their chart over time is the third tile of the glance row (`Glance`), not here. Nothing at
 * all when nothing runs, waits or did in the chart's window. Text only: a title or a name is never a link.
 */
export function SpaceRuns({ runs, points = [], compact, onCancel }: { runs: SpacesRunsResult | null; points?: readonly SpaceRunsPoint[]; compact: boolean; onCancel: (id: string) => void }) {
  const names = runs ? projectNames(runs) : new Map<string, string>()
  const lately = points.some((one) => one.atWork > 0 || one.waiting > 0)
  if (!runs || (!runs.runs.length && !runs.waiting.length && !lately)) return null
  return (
    <section aria-label="Space runs" className={`flex flex-col ${compact ? 'gap-0.5' : 'gap-1'}`} data-testid="space-runs">
      <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">Space runs{runs.runs.length || runs.waiting.length ? ` (${countSaid(runs)})` : ' (none now)'}</h2>
      <ul className={`flex flex-col ${compact ? 'gap-0' : 'gap-1'}`}>
        {runs.runs.map((run) => {
          const said = runSaid(run, names)
          return (
            <li key={run.id} className={compact ? 'flex min-w-0 flex-col px-1 text-xs' : 'rounded-md border px-2 py-1.5'} data-space-run={run.id}>
              <div className="flex min-w-0 items-center gap-2">
                <LoaderCircle className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                <span className="text-muted-foreground shrink-0 text-xs">At work</span>
                <span className="min-w-0 flex-1 truncate font-medium" title={said.title}>
                  {said.title}
                </span>
              </div>
              <p className="text-muted-foreground mt-0.5 text-xs break-words">{said.detail}</p>
            </li>
          )
        })}
        {runs.waiting.map((one) => {
          const said = waitingSaid(one, names)
          return (
            <li key={one.id} className={compact ? 'flex min-w-0 flex-col px-1 text-xs' : 'rounded-md border px-2 py-1.5'} data-space-waiting={one.id}>
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{said.place}</span>
                <span className="text-muted-foreground shrink-0 text-xs">Waiting</span>
                <span className="min-w-0 flex-1 truncate font-medium" title={said.title}>
                  {said.title}
                </span>
                <Button variant="ghost" size="sm" className="size-6 shrink-0 p-0" aria-label={`Cancel the waiting start “${said.title}”`} onClick={() => onCancel(one.id)}>
                  <X className="size-3" />
                </Button>
              </div>
              <p className="mt-0.5 text-xs break-words" data-testid="space-waits">
                {said.why}
              </p>
              <p className="text-muted-foreground text-xs break-words">{said.detail}</p>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
