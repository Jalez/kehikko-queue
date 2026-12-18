import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The computer of one behaviour run: a temporary machine folder for the queue, the module registry and Kehikot's
 * launch secrets, so the module the scenarios serve never reads or writes the person's. Imported before the module
 * is, since the module reads where its queue lives once (`DIR` in `doors.ts`).
 */
export const MACHINE = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-queue-behaviour-')))

export const MACHINE_ENV = {
  KEHIKOT_QUEUE_DIR: join(MACHINE, 'queue'),
  KEHIKOT_MODULES_DIR: join(MACHINE, 'modules'),
  KEHIKOT_LAUNCH_DIR: join(MACHINE, 'launch'),
  /* A run gets this process's environment, not the login shell's: the scenarios say what is in it. */
  KEHIKOT_QUEUE_LOGIN_ENV: 'off',
  /* A result waits a second to be read before its session is told (`READ_WINDOW_MS` is a minute). */
  KEHIKOT_QUEUE_READ_WINDOW_MS: '1000',
}

for (const [name, value] of Object.entries(MACHINE_ENV)) process.env[name] = value
for (const dir of [MACHINE_ENV.KEHIKOT_MODULES_DIR, MACHINE_ENV.KEHIKOT_LAUNCH_DIR]) mkdirSync(dir, { recursive: true })
/* Any free port: never the person's running Queue's. */
process.env.PORT = '0'
