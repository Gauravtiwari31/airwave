/** Minimal in-memory KVNamespace for tests. Counts writes so we can check the free-tier budget. */
export function memoryKV() {
  const store = new Map<string, string>();
  let writes = 0;
  const kv = {
    async get(key: string, type?: string) {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string) {
      writes++;
      store.set(key, value);
    },
    async delete(key: string) {
      writes++;
      store.delete(key);
    },
  };
  return { kv: kv as unknown as KVNamespace, store, writes: () => writes };
}
