// Vitest runs outside the React Server Components bundler, where `import "server-only"`
// would throw. Tests exercise server modules directly, so the guard is a no-op here.
export {};
