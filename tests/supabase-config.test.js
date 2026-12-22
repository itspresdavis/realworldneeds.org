import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { rwnProjectRef, supabaseConfig } from "../server/supabase-config.js";

const example = parseEnv(readFileSync(".env.example", "utf8"));
const unrelated = {
  SUPABASE_URL: "https://unrelated.example",
  SUPABASE_PUBLISHABLE_KEY: "unrelated",
};

test("published RWN config overrides generic Vercel integration variables", () => {
  const expected = supabaseConfig({});
  assert.equal(expected.projectUrl, `https://${rwnProjectRef}.supabase.co`);
  assert.match(expected.publishableKey, /^sb_publishable_/);
  for (const VERCEL_ENV of ["preview", "production"]) {
    const env = { ...example, ...unrelated, VERCEL_ENV };
    assert.deepEqual(supabaseConfig(env), expected);
    for (const bad of [
      { VERCEL_ENV, ...unrelated },
      { ...env, RWN_SUPABASE_URL: unrelated.SUPABASE_URL },
      { ...env, RWN_SUPABASE_PUBLISHABLE_KEY: "sb_secret_invalid" },
      { ...env, RWN_SUPABASE_PUBLISHABLE_KEY: undefined },
    ]) assert.throws(() => supabaseConfig(bad), /matching RWN/);
  }
});

test("isolated local catalog tools require paired overrides", () => {
  assert.deepEqual(supabaseConfig(unrelated), {
    projectUrl: unrelated.SUPABASE_URL, publishableKey: unrelated.SUPABASE_PUBLISHABLE_KEY,
  });
  assert.throws(() => supabaseConfig({ SUPABASE_URL: unrelated.SUPABASE_URL }), /together/);
  assert.throws(() => supabaseConfig({ ...unrelated, SUPABASE_PUBLISHABLE_KEY: "sb_secret_invalid" }), /together/);
});
