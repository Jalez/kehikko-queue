import { useId, type ReactNode } from 'react'
import { OctagonAlert, TriangleAlert } from 'lucide-react'

import { fromKeyboard, hideTip, showTip, useTip } from '@/lib/one-tip'
import type { Notice } from '@/glance'

/** The icon's box, in px: the slot a tile with notices keeps on its title row, notice or not. */
export const NOTICE_SIZE = 14

const LOOK = {
  warn: { Icon: TriangleAlert, tone: 'text-amber-600 dark:text-amber-400', word: 'Warning' },
  critical: { Icon: OctagonAlert, tone: 'text-destructive', word: 'Critical' },
} as const

/**
 * A notice on a chart's title row, at the end of the title: a "!" icon whose shape and colour say how grave it is
 * (a triangle for a warning, an octagon for critical), with the whole sentence as its name and its tooltip. It never
 * moves anything: the slot is `NOTICE_SIZE` square and kept whether a notice shows or not, and the tooltip lies over
 * what is under it (absolutely placed), so no line of the tile shifts when a notice comes or goes.
 *
 * A button, so the keyboard reaches it and a finger can press it: pointing at it, focusing it from the keyboard or
 * pressing it shows the sentence; Escape, leaving and blurring hide it. One tooltip on the page at a time (`useTip`).
 */
export function NoticeMark({ notice, testId }: { notice: Notice | null; testId: string }) {
  const id = useId()
  const { key, mine } = useTip()
  const slot = { width: NOTICE_SIZE, height: NOTICE_SIZE }
  if (!notice) return <span aria-hidden="true" className="inline-block shrink-0" style={slot} data-testid={`${testId}-notice`} />
  const { Icon, tone, word } = LOOK[notice.level]
  const shown = mine
  let tip: ReactNode = null
  if (shown)
    tip = (
      <span
        id={`${id}-tip`}
        role="tooltip"
        data-testid={`${testId}-notice-tip`}
        className="bg-popover text-popover-foreground border-foreground/25 pointer-events-none absolute top-[calc(100%+4px)] left-0 z-30 w-max max-w-[min(15rem,calc(100vw-16px))] rounded-md border px-2 py-1.5 text-xs leading-snug font-normal tracking-normal break-words whitespace-normal normal-case shadow-lg"
      >
        {notice.text}
      </span>
    )
  return (
    <span className="relative inline-flex shrink-0 self-center" style={slot} data-testid={`${testId}-notice`} data-level={notice.level}>
      <button
        type="button"
        aria-label={`${word}: ${notice.text}`}
        aria-describedby={shown ? `${id}-tip` : undefined}
        className={`focus-visible:ring-ring inline-flex size-full cursor-help items-center justify-center rounded-sm outline-none focus-visible:ring-2 ${tone}`}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') showTip(key, event.currentTarget)
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') hideTip(key)
        }}
        onClick={(event) => (shown ? hideTip(key) : showTip(key, event.currentTarget, { touch: true }))}
        onFocus={(event) => {
          if (fromKeyboard()) showTip(key, event.currentTarget, { keyboard: true })
        }}
        onBlur={() => hideTip(key)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') hideTip(key)
        }}
      >
        <Icon aria-hidden="true" size={NOTICE_SIZE} strokeWidth={2.25} />
      </button>
      {tip}
    </span>
  )
}
