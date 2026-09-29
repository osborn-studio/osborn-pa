-- PA configurable LLM layer, phase 1 (design docs/superpowers/specs/2026-09-29-pa-llm-config-design.md).
-- Service-only schema: append-only configuration versions, per-attempt usage and test-call
-- reservations. All access through SECURITY DEFINER RPCs granted to service_role only.
BEGIN;
DO $$ BEGIN IF to_regclass('public.audit_log') IS NULL THEN RAISE EXCEPTION 'LLM_CONFIG_AUDIT_LOG_REQUIRED'; END IF; END $$;
CREATE SCHEMA llm_private;
REVOKE ALL ON SCHEMA llm_private FROM PUBLIC;

CREATE TABLE llm_private.config_version(
  id bigserial PRIMARY KEY,
  config jsonb NOT NULL CHECK (jsonb_typeof(config)='object' AND config->>'schema'='pa-llm-config-v1' AND octet_length(config::text)<=262144),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  note text CHECK (note IS NULL OR char_length(note)<=500));
CREATE FUNCTION llm_private.reject_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'LLM_CONFIG_APPEND_ONLY' USING errcode='42501'; END $$;
CREATE TRIGGER config_version_append_only BEFORE UPDATE OR DELETE ON llm_private.config_version FOR EACH ROW EXECUTE FUNCTION llm_private.reject_change();
CREATE TRIGGER config_version_no_truncate BEFORE TRUNCATE ON llm_private.config_version FOR EACH STATEMENT EXECUTE FUNCTION llm_private.reject_change();

CREATE TABLE llm_private.usage(
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  call_id uuid NOT NULL,
  attempt smallint NOT NULL CHECK (attempt BETWEEN 0 AND 2),
  task text NOT NULL CHECK (task ~ '^[a-z_]{2,32}$'),
  config_version bigint NOT NULL CHECK (config_version>=0),
  provider_id text NOT NULL CHECK (provider_id ~ '^[a-z_]{2,32}$'),
  model text NOT NULL CHECK (model ~ '^[A-Za-z0-9._:/-]{1,100}$'),
  response_model text CHECK (response_model IS NULL OR char_length(response_model) BETWEEN 1 AND 100),
  ok boolean NOT NULL,
  error_class text CHECK (error_class IN ('aborted','rate_limited','server_error','timeout','network','invalid_output','truncated','refused','auth','bad_request','config')),
  input_tokens integer CHECK (input_tokens>=0),
  output_tokens integer CHECK (output_tokens>=0),
  unit_price_input bigint CHECK (unit_price_input>=0),
  unit_price_output bigint CHECK (unit_price_output>=0),
  price_version integer NOT NULL CHECK (price_version>=1),
  cost_micro_cny bigint CHECK (cost_micro_cny>=0),
  latency_ms integer NOT NULL CHECK (latency_ms>=0),
  CHECK (ok = (error_class IS NULL)));
CREATE INDEX usage_at ON llm_private.usage(at DESC);
CREATE INDEX usage_task_at ON llm_private.usage(task, at DESC);

CREATE TABLE llm_private.test_reservation(id bigserial PRIMARY KEY, actor uuid NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX test_reservation_at ON llm_private.test_reservation(at DESC);

REVOKE ALL ON ALL TABLES IN SCHEMA llm_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA llm_private FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.llm_config_current() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('version', id, 'config', config) FROM llm_private.config_version ORDER BY id DESC LIMIT 1 $$;

CREATE FUNCTION public.llm_config_save(p_actor uuid, p_expected bigint, p_config jsonb, p_note text, p_summary jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE cur bigint; new_id bigint;
BEGIN
  IF p_actor IS NULL OR p_expected IS NULL OR p_config IS NULL OR p_summary IS NULL OR octet_length(p_summary::text)>16384 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('llm_private.config_version'));
  SELECT max(id) INTO cur FROM llm_private.config_version;
  IF cur IS DISTINCT FROM p_expected THEN RETURN jsonb_build_object('ok', false, 'code', 'LLM_CONFIG_CONFLICT', 'version', cur); END IF;
  INSERT INTO llm_private.config_version(config, created_by, note) VALUES (p_config, p_actor, p_note) RETURNING id INTO new_id;
  INSERT INTO public.audit_log(user_id, event, payload)
    VALUES (p_actor, 'llm_config.saved', jsonb_build_object('from', cur, 'to', new_id, 'note', p_note, 'summary', p_summary));
  RETURN jsonb_build_object('ok', true, 'version', new_id);
END $$;

CREATE FUNCTION public.llm_config_history(p_limit integer) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('version', id, 'created_by', created_by, 'created_at', created_at, 'note', note, 'config', config) ORDER BY id DESC), '[]'::jsonb)
    FROM (SELECT * FROM llm_private.config_version ORDER BY id DESC LIMIT p_limit) v);
END $$;

CREATE FUNCTION public.llm_usage_record(p_rows jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  INSERT INTO llm_private.usage(call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms)
  SELECT call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms
  FROM jsonb_to_recordset(p_rows) AS r(call_id uuid, attempt smallint, task text, config_version bigint, provider_id text, model text,
    response_model text, ok boolean, error_class text, input_tokens integer, output_tokens integer, unit_price_input bigint,
    unit_price_output bigint, price_version integer, cost_micro_cny bigint, latency_ms integer);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'inserted', n);
END $$;

CREATE FUNCTION public.llm_usage_summary(p_days integer) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_days IS NULL OR p_days < 1 OR p_days > 31 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  RETURN jsonb_build_object('days', p_days, 'rows', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.task, s.provider_id, s.model), '[]'::jsonb) FROM (
    SELECT task, provider_id, model, count(DISTINCT call_id) AS calls, count(*) AS attempts,
      count(*) FILTER (WHERE NOT ok) AS failures, count(*) FILTER (WHERE attempt>0) AS fallbacks,
      coalesce(sum(cost_micro_cny), 0) AS cost_micro_cny, count(*) FILTER (WHERE cost_micro_cny IS NULL) AS unknown_cost,
      (SELECT coalesce(jsonb_object_agg(e.error_class, e.n), '{}'::jsonb) FROM (SELECT u2.error_class, count(*) n FROM llm_private.usage u2
        WHERE u2.task=u.task AND u2.provider_id=u.provider_id AND u2.model=u.model AND NOT u2.ok AND u2.at > clock_timestamp() - make_interval(days => p_days)
        GROUP BY u2.error_class) e) AS errors
    FROM llm_private.usage u WHERE at > clock_timestamp() - make_interval(days => p_days)
    GROUP BY task, provider_id, model) s));
END $$;

CREATE FUNCTION public.llm_test_reserve(p_actor uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE used integer;
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('llm_private.test_reservation'));
  SELECT count(*) INTO used FROM llm_private.test_reservation WHERE at > clock_timestamp() - interval '1 hour';
  IF used >= 20 THEN RETURN jsonb_build_object('ok', false, 'code', 'LLM_TEST_RATE_LIMITED'); END IF;
  INSERT INTO llm_private.test_reservation(actor) VALUES (p_actor);
  RETURN jsonb_build_object('ok', true, 'remaining', 19 - used);
END $$;

CREATE FUNCTION public.llm_usage_retention() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE u integer; r integer;
BEGIN
  DELETE FROM llm_private.usage WHERE at < clock_timestamp() - interval '180 days'; GET DIAGNOSTICS u = ROW_COUNT;
  DELETE FROM llm_private.test_reservation WHERE at < clock_timestamp() - interval '2 days'; GET DIAGNOSTICS r = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'usage_deleted', u, 'reservations_deleted', r);
END $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['public.llm_config_current()', 'public.llm_config_save(uuid,bigint,jsonb,text,jsonb)', 'public.llm_config_history(integer)',
    'public.llm_usage_record(jsonb)', 'public.llm_usage_summary(integer)', 'public.llm_test_reserve(uuid)', 'public.llm_usage_retention()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- First version: must equal apps/web/app/api/lib/llm/seed.js (asserted by scripts/test-llm-config-db.mjs).
INSERT INTO llm_private.config_version(config, created_by, note) VALUES ($seed$
{
  "schema": "pa-llm-config-v1",
  "models": {
    "openai:gpt-4o-mini": {
      "provider": "openai",
      "name": "gpt-4o-mini",
      "enabled": true,
      "context_tokens": 128000,
      "max_output_tokens": 16384,
      "json_mode": true,
      "json_needs_keyword": false,
      "stream": true,
      "expect_response_model": null,
      "price": {
        "version": 1,
        "input": null,
        "output": null
      }
    },
    "openai:gpt-4o-mini-2024-07-18": {
      "provider": "openai",
      "name": "gpt-4o-mini-2024-07-18",
      "enabled": true,
      "context_tokens": 128000,
      "max_output_tokens": 16384,
      "json_mode": true,
      "json_needs_keyword": false,
      "stream": false,
      "expect_response_model": "gpt-4o-mini-2024-07-18",
      "price": {
        "version": 1,
        "input": null,
        "output": null
      }
    },
    "dashscope_cn:qwen-turbo": {
      "provider": "dashscope_cn",
      "name": "qwen-turbo",
      "enabled": true,
      "context_tokens": 128000,
      "max_output_tokens": 16384,
      "json_mode": false,
      "json_needs_keyword": false,
      "stream": false,
      "expect_response_model": null,
      "price": {
        "version": 1,
        "input": null,
        "output": null
      }
    },
    "dashscope_cn:qwen-flash": {
      "provider": "dashscope_cn",
      "name": "qwen-flash",
      "enabled": true,
      "context_tokens": 128000,
      "max_output_tokens": 16384,
      "json_mode": false,
      "json_needs_keyword": false,
      "stream": false,
      "expect_response_model": null,
      "price": {
        "version": 1,
        "input": null,
        "output": null
      }
    },
    "dashscope_us:qwen-turbo": {
      "provider": "dashscope_us",
      "name": "qwen-turbo",
      "enabled": true,
      "context_tokens": 128000,
      "max_output_tokens": 16384,
      "json_mode": false,
      "json_needs_keyword": false,
      "stream": false,
      "expect_response_model": null,
      "price": {
        "version": 1,
        "input": null,
        "output": null
      }
    },
    "gemini:gemini-2.0-flash": {
      "provider": "gemini",
      "name": "gemini-2.0-flash",
      "enabled": true,
      "context_tokens": 1000000,
      "max_output_tokens": 8192,
      "json_mode": false,
      "json_needs_keyword": false,
      "stream": false,
      "expect_response_model": null,
      "price": {
        "version": 1,
        "input": null,
        "output": null
      }
    }
  },
  "tasks": {
    "polish": {
      "models": [
        "dashscope_cn:qwen-flash",
        "openai:gpt-4o-mini"
      ],
      "temperature": 0.2,
      "max_tokens": 500,
      "attempt_timeout_ms": 30000,
      "deadline_ms": 60000
    },
    "classify": {
      "models": [
        "openai:gpt-4o-mini",
        "dashscope_cn:qwen-turbo",
        "gemini:gemini-2.0-flash"
      ],
      "temperature": 0,
      "max_tokens": 300,
      "attempt_timeout_ms": 15000,
      "deadline_ms": 45000
    },
    "title": {
      "models": [
        "openai:gpt-4o-mini",
        "dashscope_cn:qwen-turbo",
        "gemini:gemini-2.0-flash"
      ],
      "temperature": 0,
      "max_tokens": 50,
      "attempt_timeout_ms": 15000,
      "deadline_ms": 45000
    },
    "understand": {
      "models": [
        "openai:gpt-4o-mini",
        "dashscope_cn:qwen-turbo",
        "gemini:gemini-2.0-flash"
      ],
      "temperature": 0,
      "max_tokens": 800,
      "attempt_timeout_ms": 15000,
      "deadline_ms": 45000
    },
    "understand_match": {
      "models": [
        "openai:gpt-4o-mini",
        "dashscope_cn:qwen-turbo",
        "gemini:gemini-2.0-flash"
      ],
      "temperature": 0,
      "max_tokens": 10,
      "attempt_timeout_ms": 15000,
      "deadline_ms": 45000
    },
    "briefing": {
      "models": [
        "openai:gpt-4o-mini",
        "dashscope_us:qwen-turbo"
      ],
      "temperature": 0.5,
      "max_tokens": 4096,
      "attempt_timeout_ms": 30000,
      "deadline_ms": 60000
    },
    "grain": {
      "models": [
        "openai:gpt-4o-mini",
        "dashscope_us:qwen-turbo"
      ],
      "temperature": 0.2,
      "max_tokens": 1500,
      "attempt_timeout_ms": 30000,
      "deadline_ms": 60000
    },
    "portal_translate": {
      "models": [
        "openai:gpt-4o-mini"
      ],
      "temperature": null,
      "max_tokens": 4096,
      "attempt_timeout_ms": 60000,
      "deadline_ms": 60000
    },
    "reschedule": {
      "models": [
        "openai:gpt-4o-mini"
      ],
      "temperature": 0,
      "max_tokens": 120,
      "attempt_timeout_ms": 30000,
      "deadline_ms": 30000
    },
    "voice_command": {
      "models": [
        "openai:gpt-4o-mini"
      ],
      "temperature": null,
      "max_tokens": 500,
      "attempt_timeout_ms": 30000,
      "deadline_ms": 30000
    },
    "translate": {
      "models": [
        "openai:gpt-4o-mini"
      ],
      "temperature": 0.3,
      "max_tokens": 16384,
      "attempt_timeout_ms": 60000,
      "deadline_ms": 60000
    },
    "digest": {
      "models": [
        "openai:gpt-4o-mini-2024-07-18"
      ],
      "temperature": 0.3,
      "max_tokens": 6000,
      "attempt_timeout_ms": 45000,
      "deadline_ms": 50000
    }
  }
}
$seed$::jsonb, NULL, 'initial: reproduces current routing; polish -> qwen-flash');
COMMIT;
