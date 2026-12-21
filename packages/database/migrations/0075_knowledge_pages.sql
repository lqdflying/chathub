CREATE TABLE IF NOT EXISTS knowledge_pages (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id text REFERENCES agents(id) ON DELETE SET NULL,
  parent_id text REFERENCES knowledge_pages(id) ON DELETE SET NULL,
  title text NOT NULL,
  markdown text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 1,
  deleted boolean NOT NULL DEFAULT false,
  index_status text NOT NULL DEFAULT 'pending',
  fingerprint text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS knowledge_pages_owner ON knowledge_pages(user_id, agent_id, deleted);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS knowledge_revisions (
  page_id text NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  title text NOT NULL,
  markdown text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(page_id, revision)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS knowledge_page_files (
  page_id text NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
  file_id text NOT NULL REFERENCES files(id) ON DELETE RESTRICT,
  PRIMARY KEY(page_id, file_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS knowledge_page_file_id ON knowledge_page_files(file_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS knowledge_page_links (
  page_id text NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
  target_id text NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
  PRIMARY KEY(page_id, target_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS knowledge_page_chunks (
  page_id text NOT NULL REFERENCES knowledge_pages(id) ON DELETE CASCADE,
  chunk_id uuid PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  revision integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS knowledge_page_chunks_page ON knowledge_page_chunks(page_id);
