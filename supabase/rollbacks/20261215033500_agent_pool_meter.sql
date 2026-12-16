-- Disable the pool transport, drain its connections and revoke the login first.
DROP FUNCTION IF EXISTS agent_gateway_private.pool_meter(uuid,uuid,text,jsonb,timestamptz,integer,integer);
