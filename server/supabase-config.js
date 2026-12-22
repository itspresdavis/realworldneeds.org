// Public identifiers only. Keep the editor, Auth and the catalog tools together
// even if another Vercel integration injects generic SUPABASE_* variables.
export const rwnProjectRef = "cytfrxldixdapjaxcqzf";
const url = `https://${rwnProjectRef}.supabase.co`;
const key = "sb_publishable_QcjZr9DWdhMW42P8HK33mQ_cvu1S0ut";

export function supabaseConfig(env = process.env) {
  const hosted = env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview";
  const scoped = env.RWN_SUPABASE_URL !== undefined ||
    env.RWN_SUPABASE_PUBLISHABLE_KEY !== undefined;
  if (hosted || scoped) {
    if (env.RWN_SUPABASE_URL !== url || env.RWN_SUPABASE_PUBLISHABLE_KEY !== key)
      throw new Error("Configure the matching RWN Supabase URL and publishable key.");
    return { projectUrl: url, publishableKey: key };
  }

  // Support local Supabase and test fixtures. Never combine one project's URL
  // with a credential from another project.
  const { SUPABASE_URL: projectUrl, SUPABASE_PUBLISHABLE_KEY: publishableKey } = env;
  if (projectUrl === undefined && publishableKey === undefined)
    return { projectUrl: url, publishableKey: key };
  if (!projectUrl || !publishableKey || publishableKey.startsWith("sb_secret_"))
    throw new Error("Local Supabase overrides require a URL and publishable key together.");
  return { projectUrl, publishableKey };
}
