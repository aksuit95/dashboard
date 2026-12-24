// Only for immutable files packaged in a deployment. Share concurrent reads, but
// never pin a missing or invalid publication. Local collectors replace files in place.
export function deploymentReader<T>(read: () => Promise<T | null>) {
  let pending: Promise<T | null> | undefined;
  return () => {
    if (process.env.VERCEL !== "1") return read();
    return pending ??= read().then(value => {
      if (value === null) pending = undefined;
      return value;
    }, error => {
      pending = undefined;
      throw error;
    });
  };
}
