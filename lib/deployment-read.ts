// Vercel bundles these files with the deployment. Use only with a fixed set of
// internal keys (e.g. two universes), never arbitrary user input or mutable DB data.
export function deploymentRead<Args extends unknown[], T>(read: (...args: Args) => Promise<T>) {
  const entries = new Map<string, Promise<T>>();
  return (...args: Args): Promise<T> => {
    if (process.env.VERCEL !== "1") return read(...args);
    const key = JSON.stringify(args);
    const existing = entries.get(key);
    if (existing) return existing;
    const pending = read(...args);
    entries.set(key, pending);
    pending.then(value => {
      if (value == null) entries.delete(key);
    }, () => entries.delete(key));
    return pending;
  };
}
