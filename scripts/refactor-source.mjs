import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
async function list(dir) {
  const items = await readdir(dir, { withFileTypes: true })
  const parts = await Promise.all(items.map(it => {
    const file = path.join(dir, it.name)
    return it.isDirectory() ? list(file) : it.isFile() ? [file] : []
  }))
  return parts.flat()
}
const src = await list(path.join(root, 'src'))
const old = new Set(src.filter(file => file.endsWith('.js')))
const already = new Set(src.filter(file => file.endsWith('.ts')).map(file => file.slice(0, -3)+'.js'))
const known = new Set([...old, ...already])
const candidates = [...src, ...await list(path.join(root, 'scripts')), ...await list(path.join(root, 'tests')), path.join(root, 'index.html')]
for (const file of candidates) {
  if (!/\.(?:vue|js|mjs|ts|html)$/.test(file) || file === fileURLToPath(import.meta.url)) continue
  const input = await readFile(file, 'utf8')
  const content = input.replace(/(["'\x60])((?:\.{1,2}\/|\/?src\/)[^"'\x60\s]+?)\.js\1/g, (match, quote, spec) => {
    const target = /^(?:\/)?src\//.test(spec)
      ? path.resolve(root, spec.replace(/^\//, '')+'.js')
      : path.resolve(path.dirname(file), spec+'.js')
    return known.has(target) ? quote+spec+'.ts'+quote : match
  }).replace(/<script\s+setup(?=[\s>])(?![^>]*\blang=)/g, '<script setup lang="ts"')
  if (content !== input) await writeFile(file, content)
}
for (const file of old) {
  if (already.has(file)) throw Error('同名 TS 目标已存在 '+file)
  await rename(file, file.slice(0, -3)+'.ts')
}
console.log('已迁移 JS 模块', old.size)
