/**
 * Static i18n audit.
 *
 * Finds translation keys passed to next-intl translators, resolves the
 * namespace of each `useTranslations` / `getTranslations` call, and reports:
 *   - keys used in code but missing from messages/en.json
 *   - keys present in en.json but missing from he/es
 *   - error codes returned by actions/domain code without an errors.* string
 *   - keys in en.json that nothing references (pass --strict to fail on these)
 *
 * Dynamic key construction (`t('errors.' + code)`, `t(`phase.${phase}`)`) is
 * reported as a prefix and treated as a wildcard rather than a hard reference.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const LOCALES = ['en', 'he', 'es'] as const
const STRICT = process.argv.includes('--strict')

type Locale = (typeof LOCALES)[number]
type Messages = Record<string, unknown>
type Key = string

function flatten(node: unknown, prefix = '', out = new Map<Key, string>()): Map<Key, string> {
  if (node === null || typeof node !== 'object') return out
  for (const [name, value] of Object.entries(node as Messages)) {
    const key = prefix ? `${prefix}.${name}` : name
    if (value !== null && typeof value === 'object') flatten(value, key, out)
    else out.set(key, String(value))
  }
  return out
}

function sourceFiles(dir = join(ROOT, 'src'), out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(path, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) out.push(path)
  }
  return out
}

function skipString(source: string, start: number): number {
  const quote = source[start]
  let i = start + 1
  while (i < source.length) {
    if (source[i] === '\\') { i += 2; continue }
    if (source[i] === quote) return i
    i++
  }
  return source.length - 1
}

function matchingBracket(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const char = source[i]
    if (char === "'" || char === '"' || char === '`') { i = skipString(source, i); continue }
    if (char === '/' && source[i + 1] === '/') { i = source.indexOf('\n', i); if (i === -1) return source.length; continue }
    if (char === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i + 2); if (i === -1) return source.length; i++; continue }
    if (char === '[') depth++
    else if (char === ']' && --depth === 0) return i
  }
  return -1
}

function splitTopLevel(source: string): string[] {
  const parts: string[] = []
  const stack: string[] = []
  let start = 0
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (char === "'" || char === '"' || char === '`') { i = skipString(source, i); continue }
    if (char === '(' || char === '[' || char === '{') stack.push(char)
    else if (char === ')' || char === ']' || char === '}') stack.pop()
    else if (char === ',' && stack.length === 0) { parts.push(source.slice(start, i)); start = i + 1 }
  }
  parts.push(source.slice(start))
  return parts
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length
}

const CALL = /(?:useTranslations|getTranslations)\s*\(\s*(?:(["'`])(.*?)\1)?\s*\)/

/** Map translator variable -> namespace, for direct and Promise.all declarations. */
function translatorVars(source: string): Map<string, string> {
  const vars = new Map<string, string>()
  const add = (rawBinding: string, namespace: string) => {
    const name = rawBinding.trim().replace(/[:=].*$/, '').trim()
    if (/^[A-Za-z_$][\w$]*$/.test(name)) vars.set(name, namespace)
  }

  for (const match of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:await\s+)?(?:useTranslations|getTranslations)\s*\(\s*(?:(["'`])(.*?)\2)?\s*\)/g)) {
    add(match[1], match[3] ?? '')
  }

  for (const match of source.matchAll(/Promise\.all\s*\(\s*\[/g)) {
    const open = match.index! + match[0].length - 1
    const close = matchingBracket(source, open)
    if (close === -1) continue
    const binding = /\[\s*([^\]]*?)\s*\]\s*=\s*(?:await\s+)?\s*$/.exec(source.slice(0, match.index))
    if (!binding) continue
    const names = splitTopLevel(binding[1])
    splitTopLevel(source.slice(open + 1, close)).forEach((element, index) => {
      const call = CALL.exec(element.trim())
      if (call) add(names[index] ?? '', call[2] ?? '')
    })
  }

  return vars
}

function translatorCalls(source: string, name: string) {
  const escaped = name.replace(/\$/g, '\\$')
  const call = new RegExp(
    String.raw`\b${escaped}\s*(?:\.(rich|markup|raw|has))?\s*\(\s*(?:` +
      String.raw`'([^']*)'(?!\s*\+)|"([^"]*)"(?!\s*\+)|` + '`([^`$]*)`' +
      String.raw`|([\s\S]))`,
    'g'
  )
  return Array.from(source.matchAll(call), (match) => ({
    index: match.index!,
    literal: match[2] ?? match[3] ?? match[4],
  }))
}

function callExpression(source: string, index: number): string {
  let depth = 0
  let end = index
  for (let i = source.indexOf('(', index); i < source.length && i < index + 300; i++) {
    if (source[i] === '(') depth++
    else if (source[i] === ')' && --depth === 0) { end = i + 1; break }
  }
  return source.slice(index, end).replace(/\s+/g, ' ').trim()
}

const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    flatten(JSON.parse(readFileSync(join(ROOT, 'messages', `${locale}.json`), 'utf8'))),
  ])
) as Record<Locale, Map<Key, string>>

const files = sourceFiles()
const en = messages.en
const used: { key: Key; where: string }[] = []
const dynamic: { expr: string; where: string; namespace: string }[] = []
const literalKeys = new Set<Key>()
const namespaceLiterals = new Set<Key>()

for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const where = relative(ROOT, file)
  for (const match of source.matchAll(/['"`]([A-Za-z][\w]*(?:\.[\w-]+)+)['"`]/g)) literalKeys.add(match[1])

  const vars = translatorVars(source)
  for (const namespace of new Set(vars.values())) {
    if (!namespace) continue
    for (const match of source.matchAll(/['"`]([A-Za-z][\w]*)['"`]/g)) namespaceLiterals.add(`${namespace}.${match[1]}`)
  }

  for (const [name, namespace] of vars) {
    for (const call of translatorCalls(source, name)) {
      const location = `${where}:${lineOf(source, call.index)}`
      if (call.literal !== undefined && !call.literal.includes('${')) {
        used.push({ key: namespace ? `${namespace}.${call.literal}` : call.literal, where: location })
      } else {
        dynamic.push({ expr: callExpression(source, call.index), where: location, namespace })
      }
    }
  }

  // Translators can also arrive as props (`function Nav({ t }: { t: (key: string) => string })`).
  if (!vars.has('t')) {
    for (const match of source.matchAll(/\bt\s*\(\s*['"`]([A-Za-z][\w]*(?:\.[\w-]+)+)['"`]/g)) {
      used.push({ key: match[1], where: `${where}:${lineOf(source, match.index!)}` })
    }
  }
}

const usedKeys = new Set(used.map((entry) => entry.key))
const dynamicPrefixes = [
  ...new Set(
    dynamic.flatMap(({ expr, namespace }) => {
      const concatenation = /^[\w$]+\(\s*['"`]([^'"`]+)['"`]\s*\+/.exec(expr)
      const template = /^[\w$]+\(\s*`([^`$]*)\$\{/.exec(expr)
      const prefix = concatenation?.[1] ?? template?.[1]
      return prefix ? [namespace ? `${namespace}.${prefix}` : prefix] : []
    })
  ),
]

const missing = new Map<Key, string[]>()
for (const entry of used) {
  if (en.has(entry.key)) continue
  const list = missing.get(entry.key) ?? []
  list.push(entry.where)
  missing.set(entry.key, list)
}

const localeGaps: Record<Exclude<Locale, 'en'>, Key[]> = { he: [], es: [] }
for (const locale of ['he', 'es'] as const) {
  localeGaps[locale] = [...en.keys()].filter((key) => !messages[locale].has(key)).sort()
}

const errorCodes = new Set<string>()
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  for (const match of source.matchAll(/\berr\(\s*'([A-Z][A-Z0-9_]+)'/g)) errorCodes.add(match[1])
  for (const match of source.matchAll(/\bcode:\s*'([A-Z][A-Z0-9_]+)'/g)) errorCodes.add(match[1])
}
const missingErrorCopy = [...errorCodes].filter((code) => !en.has(`errors.${code}`)).sort()

const unused = [...en.keys()]
  .filter((key) => !usedKeys.has(key))
  .filter((key) => !literalKeys.has(key))
  .filter((key) => !namespaceLiterals.has(key))
  .filter((key) => !dynamicPrefixes.some((prefix) => key.startsWith(prefix)))
  .sort()

function report(title: string, entries: string[]) {
  console.log(`\n${title} (${entries.length})`)
  for (const entry of entries) console.log(`  ${entry}`)
}

console.log(`i18n check: ${files.length} source files, ${usedKeys.size} literal keys, ${dynamic.length} dynamic calls`)
report('Missing keys', [...missing].flatMap(([key, locations]) => [key, ...locations.map((location) => `  ${location}`)]))
report('Locale gaps', [...localeGaps.he.map((key) => `he: ${key}`), ...localeGaps.es.map((key) => `es: ${key}`)])
report('Error codes without copy', missingErrorCopy.map((code) => `errors.${code}`))
report('Unused keys', unused)

const failed = missing.size > 0 || localeGaps.he.length > 0 || localeGaps.es.length > 0 || missingErrorCopy.length > 0 || (STRICT && unused.length > 0)
if (failed) {
  console.log(`\ni18n check failed${STRICT ? ' (strict)' : ''}.`)
  process.exitCode = 1
} else {
  console.log(`\ni18n check passed${unused.length > 0 ? ` (${unused.length} unused; rerun with --strict to fail)` : ''}.`)
}
