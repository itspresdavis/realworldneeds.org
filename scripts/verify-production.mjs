// Read only. Run after publication from a clean checkout with Vercel CLI access.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resources } from "../src/data/resources.js";
import { supabaseConfig } from "../server/supabase-config.js";
import { fetchPublishedCatalog, fingerprint } from "./catalog-sync-core.mjs";

const repository = "itspresdavis/realworldneeds.org";
const project = "prj_504G7M2lhnU5NlmfSAEyY4UdA4DX";
const domains = ["www.realworldneeds.org", "realworldneeds.org"];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
function vercel(path) {
  // Do not log API responses or environment variables.
  const raw = execFileSync("vercel", ["api", path, "--scope", "anlos", "--non-interactive"], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(raw);
}

function checkSource() {
  const sha = git("rev-parse", "HEAD");
  assert.equal(git("status", "--porcelain"), "", "Use a clean checkout.");
  const [main] = git("ls-remote", "--exit-code", "https://github.com/" + repository + ".git", "refs/heads/main").split(/\s/);
  assert.equal(sha, main, "The checkout differs from GitHub main.");
  const info = vercel("/v9/projects/" + project);
  assert.ok(info.id === project && info.name === "rwn-web");
  assert.equal(info.link.type, "github");
  assert.equal(info.link.org + "/" + info.link.repo, repository);
  assert.equal(info.link.productionBranch, "main");
  const production = info.targets.production;
  assert.equal(production.readyState, "READY");
  assert.equal(production.target, "production");
  const { githubCommitSha, gitCommitSha, rwnTestedSha } = production.meta;
  assert.equal(githubCommitSha || gitCommitSha || rwnTestedSha, sha, "Production differs from GitHub main.");
  for (const host of domains) {
    const alias = vercel("/v4/aliases/" + host);
    assert.equal(alias.projectId, project);
    assert.equal(alias.deploymentId, production.id, host + " points to a different release.");
  }
  return { sha, id: production.id };
}

async function get(host, path) {
  const response = await fetch("https://" + host + path, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 200, host + path);
  return response;
}

const before = checkSource();
const expected = fingerprint(resources);
const { projectUrl, publishableKey } = supabaseConfig({});
const catalog = await fetchPublishedCatalog({ url: projectUrl, key: publishableKey });
assert.equal(fingerprint(catalog), expected, "The Supabase catalog differs from GitHub.");
const impact = JSON.parse(await readFile("public/impact-summary.json", "utf8"));
for (const host of domains) {
  const manifest = await (await get(host, "/data/release.json")).json();
  assert.equal(manifest.resourceCount, resources.length);
  const liveImpact = await (await get(host, "/impact-summary.json")).json();
  assert.deepEqual(liveImpact, impact, host + " has different impact totals.");
  const bytes = Buffer.from(await (await get(host, "/data/resources.json")).arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.catalogSha256);
  assert.equal(fingerprint(JSON.parse(bytes).resources), expected, host + " has different listings.");
}
assert.deepEqual(checkSource(), before, "The release changed during the check. Run again.");
console.log(`Verified GitHub main ${before.sha}, Vercel ${before.id}, both domains and ${resources.length} published Supabase records.`);
