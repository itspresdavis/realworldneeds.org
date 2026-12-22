// Emit a read-only comparison for the RWN SQL editor. Never retrieve or print
// SQL from the host. The existing RWN migrations store one script per version.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";

const directory = new URL("../supabase/migrations/", import.meta.url);
const versions = new Set();
const rows = [];
for (const file of (await readdir(directory)).filter(name => name.endsWith(".sql")).sort()) {
  const match = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(file);
  if (!match || versions.has(match[1])) throw new Error("Invalid or duplicate migration version");
  const [, version, name] = match;
  versions.add(version);
  const sql = await readFile(new URL(file, directory), "utf8");
  if (name === "external_history") {
    if (sql.replace(/--[^\n]*/g, "").trim()) throw new Error("External history must be comment-only");
    rows.push(`('${version}', null, null)`);
  } else {
    const digest = createHash("sha256").update(sql).digest("hex");
    rows.push(`('${version}', '${name}', '${digest}')`);
  }
}
console.log(`with tracked(version, name, digest) as (
  values ${rows.join(",\n         ")}
), comparison as (
  select version, case
    when t.version is null then 'hosted_only'
    when h.version is null then 'local_only'
    when t.name is null then 'external_version'
    when t.name is distinct from h.name then 'check_name'
    when cardinality(h.statements) is distinct from 1 then 'review_statement_boundaries'
    when t.digest is distinct from encode(sha256(convert_to(h.statements[1], 'UTF8')), 'hex') then 'check_sql'
    else 'matched_rwn_sql' end as result
  from tracked t full join supabase_migrations.schema_migrations h using (version)
)
select result, count(*) as versions from comparison group by result order by result;`);
