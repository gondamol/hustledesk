-- P0 security lockdown (forward migration for existing databases).
-- Safe to run more than once.
--
-- 1. subscriptions: clients could insert/update their own row and set
--    plan = 'pro' directly with the anon key + their JWT. Only the service
--    role (Vercel API / M-Pesa callback) and the signup trigger
--    (security definer) may write. Users keep read access to their own row.
-- 2. shares: "Anyone can read shares" (using true) let anyone with the anon
--    key list every share. Public reads go through the service-role API
--    GET /api/shares/:id, so no client SELECT policy is needed.

begin;

drop policy if exists "Users upsert own subscription" on public.subscriptions;
drop policy if exists "Users update own subscription" on public.subscriptions;
drop policy if exists "Users insert own subscription" on public.subscriptions;
drop policy if exists "Users delete own subscription" on public.subscriptions;

drop policy if exists "Anyone can read shares" on public.shares;
-- Shares are created only through POST /api/shares/create (service role, verified
-- user, 200 KB cap), so direct client inserts are not needed and would bypass the cap.
drop policy if exists "Authenticated users create shares" on public.shares;

-- Defence in depth: remove direct client write privileges on subscriptions
-- (RLS already blocks them once the policies above are gone).
revoke insert, update, delete on table public.subscriptions from anon, authenticated;

-- Supports the per-user email rate limit in /api/email/send.
create index if not exists email_log_user_created_idx
  on public.email_log (user_id, created_at desc);

commit;

-- Optional follow-up (review first): Pro rows activated before this fix may
-- have been self-granted. Inspect with e.g.
--   select user_id, plan, status, mpesa_receipt, amount, updated_at
--   from public.subscriptions where plan = 'pro'
--   order by updated_at desc;
-- and cross-check mpesa_receipt values against the M-Pesa statement.
