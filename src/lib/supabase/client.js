import { createBrowserClient } from "@supabase/ssr";

let client = null;

function createUnavailableClient() {
  const err = { message: "Authentication service is not configured in this environment. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY." };
  return {
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      signInWithPassword: async () => ({ data: { user: null, session: null }, error: err }),
      signUp: async () => ({ data: { user: null, session: null }, error: err }),
      signInWithOAuth: async () => ({ data: null, error: err }),
      verifyOtp: async () => ({ data: { user: null, session: null }, error: err }),
      resend: async () => ({ data: null, error: err }),
      signOut: async () => ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: null, error: err }), maybeSingle: async () => ({ data: null, error: err }) }) }),
      upsert: async () => ({ data: null, error: err }),
    }),
  };
}

export function createClient() {
  if (client) return client;

  if (typeof window === "undefined") {
    return null;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    return createUnavailableClient();
  }

  client = createBrowserClient(url, anonKey);

  return client;
}
