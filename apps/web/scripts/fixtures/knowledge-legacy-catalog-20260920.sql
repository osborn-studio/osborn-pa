-- Read-only production pg_catalog snapshot, 2026-09-20. No row data.
-- One legacy owner UUID default anonymized; all tests supply explicit owners.
CREATE TABLE public.saved_urls ("id" uuid DEFAULT gen_random_uuid() NOT NULL,
"url" text NOT NULL,
"created_at" timestamp with time zone DEFAULT now(),
"obsidian_path" text,
"title" text,
"tags" text[],
"read_at" timestamp with time zone,
"summary" text,
"channel" text,
"content" text,
"source_type" text,
"archived_at" timestamp with time zone,
"starred_at" timestamp with time zone,
"author" text,
"source_name" text,
"digest" jsonb,
"user_id" uuid DEFAULT '00000000-0000-4000-8000-000000000001'::uuid NOT NULL,
"external_id" text,
"source_path" text,
"imported_at" timestamp with time zone,
"corpus_state" text DEFAULT 'pending'::text NOT NULL,
"action_state" text DEFAULT 'pending'::text NOT NULL,
"review_after" timestamp with time zone,
"review_priority" integer DEFAULT 50 NOT NULL,
"actionized_at" timestamp with time zone);
CREATE TABLE public.articles_queue ("id" uuid DEFAULT gen_random_uuid() NOT NULL,
"created_at" timestamp with time zone DEFAULT now(),
"status" text DEFAULT 'pending'::text,
"synced_at" timestamp with time zone,
"source_url" text,
"title" text NOT NULL,
"summary" text,
"content" text NOT NULL,
"folder" text NOT NULL,
"filename" text NOT NULL,
"tags" text[],
"input_type" text,
"channel" text,
"retry_count" integer DEFAULT 0,
"user_id" uuid NOT NULL);
CREATE TABLE public.content_item ("id" uuid DEFAULT gen_random_uuid() NOT NULL,
"canonical_id" uuid NOT NULL,
"user_id" uuid NOT NULL,
"title_norm" text DEFAULT ''::text NOT NULL,
"url_norm" text,
"content_hash" text,
"channel" text,
"identity_signal" text,
"saved_url_id" uuid,
"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
"workspace_id" uuid);
CREATE TABLE public.source_asset ("id" uuid DEFAULT gen_random_uuid() NOT NULL,
"content_item_id" uuid NOT NULL,
"user_id" uuid NOT NULL,
"kind" text NOT NULL,
"uri" text,
"byte_hash" text,
"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
"created_at" timestamp with time zone DEFAULT now() NOT NULL);
ALTER TABLE public.articles_queue ADD CONSTRAINT "articles_queue_pkey" PRIMARY KEY (id);
ALTER TABLE public.saved_urls ADD CONSTRAINT "saved_urls_pkey" PRIMARY KEY (id);
ALTER TABLE public.content_item ADD CONSTRAINT "content_item_pkey" PRIMARY KEY (id);
ALTER TABLE public.source_asset ADD CONSTRAINT "source_asset_pkey" PRIMARY KEY (id);
ALTER TABLE public.articles_queue ADD CONSTRAINT "articles_queue_input_type_check" CHECK ((input_type = ANY (ARRAY['article'::text, 'note_clip'::text])));
ALTER TABLE public.articles_queue ADD CONSTRAINT "articles_queue_status_check" CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'synced'::text, 'failed'::text])));
ALTER TABLE public.saved_urls ADD CONSTRAINT "saved_urls_action_state_check" CHECK ((action_state = ANY (ARRAY['pending'::text, 'converted'::text, 'dismissed'::text])));
ALTER TABLE public.saved_urls ADD CONSTRAINT "saved_urls_corpus_state_check" CHECK ((corpus_state = ANY (ARRAY['pending'::text, 'ready'::text, 'skipped'::text])));
ALTER TABLE public.saved_urls ADD CONSTRAINT "saved_urls_review_priority_check" CHECK (((review_priority >= 0) AND (review_priority <= 100)));
ALTER TABLE public.articles_queue ADD CONSTRAINT "articles_queue_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.saved_urls ADD CONSTRAINT "saved_urls_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id);
ALTER TABLE public.content_item ADD CONSTRAINT "content_item_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.content_item ADD CONSTRAINT "content_item_workspace_id_fkey" FOREIGN KEY (workspace_id) REFERENCES workspace(id) ON DELETE SET NULL;
ALTER TABLE public.source_asset ADD CONSTRAINT "source_asset_content_item_id_fkey" FOREIGN KEY (content_item_id) REFERENCES content_item(id) ON DELETE CASCADE;
ALTER TABLE public.source_asset ADD CONSTRAINT "source_asset_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE INDEX idx_queue_status ON public.articles_queue USING btree (status);
CREATE INDEX idx_articles_queue_user_id ON public.articles_queue USING btree (user_id);
CREATE INDEX idx_saved_urls_created ON public.saved_urls USING btree (created_at);
CREATE INDEX idx_saved_urls_read_at ON public.saved_urls USING btree (read_at);
CREATE INDEX idx_saved_urls_archived_at ON public.saved_urls USING btree (archived_at);
CREATE INDEX idx_saved_urls_user_id ON public.saved_urls USING btree (user_id);
CREATE UNIQUE INDEX idx_saved_urls_external_identity ON public.saved_urls USING btree (user_id, channel, external_id) WHERE (external_id IS NOT NULL);
CREATE INDEX idx_saved_urls_review_due ON public.saved_urls USING btree (user_id, action_state, review_after, review_priority DESC);
CREATE UNIQUE INDEX uq_saved_urls_user_url ON public.saved_urls USING btree (user_id, url);
CREATE UNIQUE INDEX uq_content_item_user_canonical ON public.content_item USING btree (user_id, canonical_id);
CREATE INDEX idx_content_item_user ON public.content_item USING btree (user_id);
CREATE INDEX idx_content_item_url_norm ON public.content_item USING btree (url_norm);
CREATE INDEX idx_content_item_workspace ON public.content_item USING btree (workspace_id);
CREATE UNIQUE INDEX uq_source_asset_item_uri ON public.source_asset USING btree (content_item_id, COALESCE(uri, ''::text), COALESCE(byte_hash, ''::text));
CREATE INDEX idx_source_asset_item ON public.source_asset USING btree (content_item_id);
CREATE INDEX idx_source_asset_user ON public.source_asset USING btree (user_id);
ALTER TABLE public.saved_urls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.articles_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.source_asset ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own articles_queue" ON public.articles_queue AS PERMISSIVE FOR ALL TO public USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "own content_item" ON public.content_item AS PERMISSIVE FOR ALL TO public USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "workspace read content_item" ON public.content_item AS PERMISSIVE FOR SELECT TO public USING (((workspace_id IS NOT NULL) AND (workspace_id IN ( SELECT my_workspace_ids() AS my_workspace_ids))));
CREATE POLICY "workspace write content_item" ON public.content_item AS PERMISSIVE FOR UPDATE TO public USING (((workspace_id IS NOT NULL) AND (workspace_id IN ( SELECT my_writable_workspace_ids() AS my_writable_workspace_ids))));
CREATE POLICY "own knowledge" ON public.saved_urls AS PERMISSIVE FOR ALL TO public USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "own source_asset" ON public.source_asset AS PERMISSIVE FOR ALL TO public USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));
