-- Which API key (by its environment variable name, never the value) made each call, so limits and
-- the usage tracker count per key. Empty for the local model and Relay.
ALTER TABLE provider_calls ADD COLUMN key_env TEXT NOT NULL DEFAULT '';
CREATE INDEX provider_calls_key ON provider_calls (provider, model, key_env, at);
