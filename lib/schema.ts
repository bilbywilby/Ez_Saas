//SCAFFOLD lib/schema.ts
// Minimal table exports so '@/lib/schema' resolves at build/test time.
// The resilience test suite replaces this module via vi.mock('@/lib/schema').
// TODO: replace with real Drizzle pgTable definitions when the DB layer lands.
export const workflows = {} as never;
export const nodes = {} as never;
export const workflowSecrets = {} as never;
