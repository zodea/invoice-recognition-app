import { installAppStorage } from '../src/lib/app-storage.ts'

const values = new Map()
installAppStorage({
  getItem: key => values.get(key) ?? null,
  setItem: (key,value) => values.set(key,String(value)),
  removeItem: key => values.delete(key),
})
