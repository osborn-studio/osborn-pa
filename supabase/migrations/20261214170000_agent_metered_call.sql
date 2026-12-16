-- One PostgREST request for a validated MCP operation and its existing per-user quota(s).
-- SECURITY INVOKER grants no new table rights. The existing search_grains function uses
-- unqualified public relations, hence the explicit search path with pg_temp last.
-- Keep the deletion fences on the outer operation, the debit and all canonical writes.
DO $install$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer)') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM account_erase_private.wrapped w
      WHERE w.public_fn = to_regprocedure('public.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer)')
        AND account_erase_private.wrapped_pair_ok(w.public_fn)) THEN
      RAISE EXCEPTION 'AGENT_GATEWAY_INVALID_METERED_WRAPPER';
    END IF;
    RETURN;
  END IF;
  EXECUTE $ddl$
    CREATE FUNCTION public.agent_metered_call(
      p_user uuid, p_token uuid, p_op text, p_args jsonb, p_at timestamptz, p_limit integer, p_search_limit integer
    ) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC' AS $$
    DECLARE
      v_class text;
      v_quota jsonb;
      v_result jsonb;
    BEGIN
      IF p_op IN ('goals', 'schedule', 'search') THEN
        v_class := 'read';
      ELSIF p_op IN ('agent_goal_create', 'agent_goal_update', 'agent_goal_complete', 'agent_goal_place', 'agent_event_move', 'capture_epoch') THEN
        v_class := 'write';
      ELSE
        RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
      END IF;

      -- Charge in the same order as the standalone calls, including refused attempts.
      v_quota := public.agent_rate_take(p_user, p_token, v_class, date_trunc('minute', p_at), p_limit);
      IF (v_quota->'ok') IS DISTINCT FROM 'true'::jsonb THEN RETURN v_quota; END IF;
      IF p_op = 'search' THEN
        v_quota := public.agent_rate_take(p_user, p_token, 'search_day', date_trunc('day', p_at), p_search_limit);
        IF (v_quota->'ok') IS DISTINCT FROM 'true'::jsonb THEN RETURN v_quota; END IF;
      END IF;

      -- The inner block rolls back failed business work, preserving the quota debit. Never include
      -- arbitrary database messages, hints or row contents in the error envelope.
      BEGIN
        CASE p_op
          WHEN 'goals' THEN
            SELECT coalesce(json_agg(g), '[]') INTO v_result FROM (
              SELECT * FROM public.goals WHERE user_id = p_user
              ORDER BY updated_at DESC, id ASC LIMIT least(2001, (p_args->>'limit')::int)
            ) g;
          WHEN 'schedule' THEN
            SELECT coalesce(json_agg(e), '[]') INTO v_result FROM (
              SELECT c.*, (SELECT l.goal_id FROM public.goal_event_links l
                WHERE l.user_id = p_user AND l.event_id = c.id AND l.link_type = 'scheduled_for' LIMIT 1) AS scheduled_goal_id
              FROM public.calendar_events c WHERE c.user_id = p_user
                AND c.date BETWEEN (p_args->>'from')::date AND (p_args->>'to')::date
              ORDER BY c.date, c.start_at LIMIT least(501, (p_args->>'limit')::int)
            ) e;
          WHEN 'search' THEN
            SELECT coalesce(json_agg(h), '[]') INTO v_result
              FROM public.search_grains(p_user, p_args->>'query', (p_args->>'limit')::int) h;
          WHEN 'capture_epoch' THEN
            -- Preserve the adapter's optimistic epoch check. The separate agent_capture RPC verifies it.
            SELECT coalesce((SELECT capture_epoch FROM public.knowledge_capture_account WHERE user_id = p_user), 1) INTO v_result;
          WHEN 'agent_goal_create' THEN
            v_result := public.agent_goal_create(p_user, p_token, p_args->>'p_key', p_args->>'p_hash',
              p_args->>'p_text', p_args->>'p_horizon', p_args->>'p_target_date', (p_args->>'p_due_at')::timestamptz,
              p_args->>'p_note', (p_args->>'p_parent_goal_id')::uuid, (p_args->>'p_priority_score')::numeric, p_args->>'p_timezone');
          WHEN 'agent_goal_update' THEN
            v_result := public.agent_goal_update(p_user, p_token, p_args->>'p_key', p_args->>'p_hash',
              (p_args->>'p_goal_id')::uuid, (p_args->>'p_if_unmodified_since')::timestamptz, p_args->'p_patch');
          WHEN 'agent_goal_complete' THEN
            v_result := public.agent_goal_complete(p_user, p_token, p_args->>'p_key', p_args->>'p_hash',
              (p_args->>'p_goal_id')::uuid, (p_args->>'p_done')::boolean, (p_args->>'p_if_unmodified_since')::timestamptz);
          WHEN 'agent_goal_place' THEN
            v_result := public.agent_goal_place(p_user, p_token, p_args->>'p_key', p_args->>'p_hash',
              (p_args->>'p_goal_id')::uuid, p_args->>'p_date', p_args->>'p_time_start', p_args->>'p_time_end',
              p_args->>'p_timezone', (p_args->>'p_sync_completion')::boolean);
          WHEN 'agent_event_move' THEN
            v_result := public.agent_event_move(p_user, p_token, p_args->>'p_key', p_args->>'p_hash',
              (p_args->>'p_event_id')::uuid, (p_args->>'p_if_unmodified_since')::timestamptz, p_args->'p_patch');
        END CASE;
      EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object('ok', false, 'sqlstate', SQLSTATE,
          'reason', CASE WHEN SQLERRM IN ('ACCOUNT_DELETION_PENDING','TOKEN_OWNER_MISMATCH','IDEMPOTENCY_RETRY') THEN SQLERRM END);
      END;
      RETURN jsonb_build_object('ok', true, 'result', v_result);
    END $$;
  $ddl$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer)'::regprocedure, 'user', NULL);
END $install$;
