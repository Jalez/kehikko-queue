import { beeSteps } from './steps-bee.ts'
import { limits } from './steps-limits.ts'
import { afterAll, describe, test } from 'bun:test'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { runFeatures } from 'kehikot-module-protocol/testing/gherkin'

import { MACHINE } from './machine.ts'
import { kehikotSteps } from './steps-kehikot.ts'
import { knownUseCases, steps } from './steps.ts'
import { QueueWorld, stopServing } from './world.ts'

/**
 * The hand-written features in this folder, run end to end against the real module (`world.ts`): every scenario names
 * the use cases of `docs/use-cases.md` it covers, and a use case with no scenario is on `uncovered.json`, which only
 * shrinks. Fails on a sentence with no definition or more than one, and on a definition no feature uses.
 */
const features = readdirSync(import.meta.dir)
  .filter((name) => name.endsWith('.feature'))
  .sort()
  .map((name) => ({ file: `behaviour/${name}`, text: readFileSync(join(import.meta.dir, name), 'utf8') }))

runFeatures({
  features,
  steps: [...beeSteps, ...steps, ...kehikotSteps, ...limits],
  world: async () => new QueueWorld(),
  runner: { describe, test },
  timeout: 90_000,
  useCases: {
    known: knownUseCases(join(import.meta.dir, '..', 'docs', 'use-cases.md')),
    uncovered: JSON.parse(readFileSync(join(import.meta.dir, 'uncovered.json'), 'utf8')) as string[],
  },
  main: process.env.GITHUB_REF_NAME === 'main',
})

afterAll(async () => {
  await stopServing()
  rmSync(MACHINE, { recursive: true, force: true })
})
