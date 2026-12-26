// Short memory for things asked again for every sentence of a call (who is calling, which lead).
// A database trip takes about a quarter of a second, and one after another they add up.
const g = globalThis as typeof globalThis & { __copilotMemory?: Map<string, { at: number; value: Promise<unknown> }> }
const memory = (g.__copilotMemory ??= new Map())

/** `ms` 0 = never remembered. A "no", an empty answer or an error is never remembered either. */
export function remember<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
  if (ms <= 0) return load()
  const old = memory.get(key)
  if (old && Date.now() - old.at < ms) return old.value as Promise<T>
  if (memory.size > 200) memory.clear()
  const value = load()
  const entry = { at: Date.now(), value }
  memory.set(key, entry)
  const drop = () => {
    if (memory.get(key) === entry) memory.delete(key)
  }
  value.then((v) => v || drop(), drop)
  return value
}

export const forget = (key: string) => memory.delete(key)
