//SCAFFOLD lib/auth.ts
// Minimal session accessor so '@/lib/auth' resolves at build/test time.
// Returns no session by default; route handlers must treat that as 401.
// The resilience test suite replaces this module via vi.mock('@/lib/auth').
// TODO: replace with real NextAuth session wiring.
export const auth = async (): Promise<null> => null;
