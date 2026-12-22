import { supabaseConfig } from "../server/supabase-config.js";

// Fail a misconfigured deployment before it can send sign-ins to another
// project. Static builds remain possible during a database outage.
supabaseConfig();
if (process.env.VERCEL_ENV === "production") {
  if (process.env.SITE_URL !== "https://www.realworldneeds.org")
    throw new Error("Production SITE_URL must use the canonical www origin.");
}
console.log("RWN project configuration checked.");
