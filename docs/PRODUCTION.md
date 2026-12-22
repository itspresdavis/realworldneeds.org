# RWN production checklist

| Component | Responsibility |
| --- | --- |
| [itspresdavis/realworldneeds.org](https://github.com/itspresdavis/realworldneeds.org) | The release source is `main`. Track source, migrations, public data and the impact summary. Keep generated output, installed packages and local credentials outside Git. |
| [anlos/rwn-web](https://vercel.com/anlos/rwn-web) | Git builds use Node 24, `npm ci`, the build command in `vercel.json`, static output in `dist` and functions in `pdx1`. Both domains serve the same approved deployment. |
| [RWN WEBSITE](https://supabase.com/dashboard/project/cytfrxldixdapjaxcqzf) | The Oregon project supplies Auth, the editorial catalog, review notes and history. Public search runs against a reviewed static snapshot. |

## Configuration

Set `RWN_SUPABASE_URL` and `RWN_SUPABASE_PUBLISHABLE_KEY` together for production and preview using the public pair in `.env.example`. Set production `SITE_URL` to `https://www.realworldneeds.org`. The build checks these settings without loading database rows. The same configuration module serves the Vercel functions and catalog tools. A key rotation requires updating the public pair in `server/supabase-config.js`, the example and Vercel together. No database password, admin key or service role is needed by the website.

Unprefixed Supabase variables are only for paired local overrides. The deployed application ignores generic and storage integration credentials. Personal accounts and correction intake stay closed until the separate acceptance steps in [Personal accounts](PERSONAL_ACCOUNTS.md) and [Correction handoff](CORRECTION_CHANNEL_HANDOFF.md) are complete.

## Release and recovery

1. Work from current `main`. Review source and data changes on a branch. Use `npm ci`, `npm run check` and `npm run catalog:verify`. The last command is read-only. Reconcile discrepancies against review history before publication. Keep impact counts in `public/impact-summary.json` independent of directory entries.
2. After merging, verify the exact GitHub [Quality run](https://github.com/itspresdavis/realworldneeds.org/actions/workflows/quality.yml) and the production build from that same commit. Vercel builds pushes automatically. Domain promotion is a separate step. Select the production deployment for the reviewed SHA, inspect the staged output, then promote that deployment. Check both domains. Avoid deploying a working directory with uncommitted changes.
3. Run `npm run verify:production` in a clean checkout of that commit with Node 24, Git and an authenticated Vercel CLI on PATH. It checks the GitHub branch, Vercel project, live aliases, published Supabase rows, served catalog hashes and impact JSON. It never updates a database or publishes a deployment.
4. For recovery, promote the previous known-good production deployment, then reconcile `main` with a reviewed revert. Run the same checks. Rolling back the website does not roll back database data.

## Database maintenance

Use the existing row policies and the publishable client. Static builds require no database connection. Retain withheld listings and immutable history. Apply only reviewed RWN changes to the active project. Its database also contains unrelated objects and earlier migration timestamps differ from the local files. Compare names, SQL and deployed definitions before applying changes. Never replay the entire migration directory against this hosted instance. The preferences migration belongs to the optional accounts rollout.

Run the [isolated PostgreSQL tests](AUTH_AND_CATALOG.md#reproducible-database-operations) for policy and schema changes. The [editor guide](EDITOR_GUIDE.md) covers publishing catalog edits.
