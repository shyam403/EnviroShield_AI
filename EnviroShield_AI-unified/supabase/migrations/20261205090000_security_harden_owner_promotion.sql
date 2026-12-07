-- EnviroShield AI - security hardening for account-role promotion
--
-- Found during Phase 2 hosted verification: Supabase's default privileges grant
-- EXECUTE on new public functions to anon and authenticated, so the original
-- `REVOKE ALL ON FUNCTION public.promote_owner(text) FROM PUBLIC` was not
-- enough. Any signed-in viewer could call
--   POST /rest/v1/rpc/promote_owner {"p_email":"<their own email>"}
-- and become an owner, which then unlocks every is_owner()-gated write
-- (sensor_devices, owner_set_telemetry, hazard tables). Confirmed live:
-- the call returned 200 "1 profile(s) promoted to owner" for a viewer account.
--
-- Additive and idempotent. No table, policy, grant used by the app is removed.


-- ---------------------------------------------------------------------------
-- 1. Role promotion is an administrative action, not a client action.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.promote_owner(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_owner(text) TO service_role;

COMMENT ON FUNCTION public.promote_owner(text) IS
  'Administrative only: service_role. Deliberately not executable by anon or authenticated, because it sets profiles.role and therefore unlocks every is_owner() policy.';


-- ---------------------------------------------------------------------------
-- 2. Trigger functions are never legitimate direct RPC endpoints.
--    auth.users INSERT still fires the trigger as the table owner, so sign-up
--    and profile creation keep working; only client EXECUTE is removed.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;


-- ---------------------------------------------------------------------------
-- 3. Incident repair: the demo account was promoted by the callable function.
--    Narrow and idempotent: only this known id, only if it is currently owner.
--    Real owner accounts are untouched.
-- ---------------------------------------------------------------------------
UPDATE public.profiles
   SET role = 'viewer'
 WHERE id = 'fb152f46-08ad-46fe-be82-b706a9d63077'
   AND email = 'demo@enviroshield.ai'
   AND role <> 'viewer';
