import { expect, test } from 'bun:test'
import { Glob } from 'bun'
import { join } from 'node:path'

import { onUnsaved } from '../src/unsaved.ts'

/** Every file of the page with a field in it, the bare component aside. */
async function withFields(): Promise<string[]> {
  const root = join(import.meta.dir, '..', 'src')
  const found: string[] = []
  for await (const file of new Glob('**/*.tsx').scan(root)) {
    if (file.startsWith('components/ui/')) continue
    if (/<(Input|Textarea|input|textarea|select)\b|contentEditable/.test(await Bun.file(join(root, file)).text())) found.push(file)
  }
  return found.sort()
}

test('the page says nothing is unsaved, which holds while it has no field to type in', async () => {
  expect(onUnsaved()).toBe(false)
  expect(await withFields()).toEqual([])
})
