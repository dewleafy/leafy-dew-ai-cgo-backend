import { createClient } from "@supabase/supabase-js";
import { env } from "../config/env";
import { createCachedFetch } from "./read-cache";

export const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: {
    autoRefreshToken: false,
    persistSession: false
  },
  global: {
    fetch: createCachedFetch((input, init) => fetch(input, init))
  }
});
