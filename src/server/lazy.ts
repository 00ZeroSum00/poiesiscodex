/**
 * Returns a stand-in that creates the real object on first property access. Used for
 * process-wide singletons (database client, auth) that need runtime configuration.
 */
export function lazy<T extends object>(create: () => T): T {
  let instance: T | undefined;
  const get = (): T => (instance ??= create());
  return new Proxy({} as T, {
    get(_target, property) {
      const target = get();
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
    has(_target, property) {
      return Reflect.has(get(), property);
    },
  });
}
