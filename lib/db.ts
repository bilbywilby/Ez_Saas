//SCAFFOLD lib/db.ts
// Minimal db export so '@/lib/db' resolves at build/test time.
// The resilience test suite replaces this module via vi.mock('@/lib/db').
// TODO: replace with real Drizzle client wiring (pool, schema) when the DB layer lands.
export const db = {} as never;
