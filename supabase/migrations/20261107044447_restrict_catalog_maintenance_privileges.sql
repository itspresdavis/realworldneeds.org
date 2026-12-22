-- Remove table-maintenance privileges inherited from historical default grants.
-- Catalog row operations continue to use their existing grants and RLS policies.
revoke truncate, references, trigger, maintain
on table public.rwn_locations from anon, authenticated;
