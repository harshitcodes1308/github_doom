/**
 * Migrations as ordered statement arrays. Applied one statement at a time so
 * the same runner works on node-postgres, neon-http, and PGlite (none of which
 * agree on multi-statement strings). Recorded in `_migrations` (id = key).
 * Hand-written instead of drizzle-kit so the local PGlite path needs no extra
 * tooling; schema.ts must stay in sync with these files.
 */
export type Migration = { key: string; statements: string[] };

export const migrations: Migration[] = [
  {
    key: "0001_init",
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id serial PRIMARY KEY,
        github_id bigint NOT NULL,
        login text NOT NULL,
        name text,
        avatar text,
        bio text,
        html_url text,
        followers integer NOT NULL DEFAULT 0,
        public_repos integer NOT NULL DEFAULT 0,
        is_admin boolean NOT NULL DEFAULT false,
        taste_bootstrapped boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_active_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS users_github_id_uq ON users (github_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS users_login_uq ON users (login)`,
      `CREATE TABLE IF NOT EXISTS accounts (
        user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        access_token_enc text NOT NULL,
        scope text NOT NULL DEFAULT 'public_repo',
        token_updated_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        id text PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        last_seen_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id)`,
      `CREATE TABLE IF NOT EXISTS repos (
        id serial PRIMARY KEY,
        full_name text NOT NULL,
        owner_login text NOT NULL,
        owner_avatar text,
        name text NOT NULL,
        description text,
        language text,
        topics text[] NOT NULL DEFAULT '{}'::text[],
        categories text[] NOT NULL DEFAULT '{}'::text[],
        stars integer NOT NULL DEFAULT 0,
        forks integer NOT NULL DEFAULT 0,
        open_issues integer NOT NULL DEFAULT 0,
        github_created_at timestamptz,
        github_pushed_at timestamptz,
        html_url text NOT NULL,
        homepage text,
        license text,
        is_fork boolean NOT NULL DEFAULT false,
        archived boolean NOT NULL DEFAULT false,
        default_branch text,
        has_readme boolean,
        quality_score real NOT NULL DEFAULT 0,
        velocity_1h real NOT NULL DEFAULT 0,
        velocity_24h real NOT NULL DEFAULT 0,
        velocity_7d real NOT NULL DEFAULT 0,
        ingest_source text,
        seed boolean NOT NULL DEFAULT false,
        owner_user_id integer REFERENCES users(id),
        last_refreshed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS repos_full_name_uq ON repos (full_name)`,
      `CREATE INDEX IF NOT EXISTS repos_language_idx ON repos (language)`,
      `CREATE INDEX IF NOT EXISTS repos_velocity_idx ON repos (velocity_24h DESC)`,
      `CREATE INDEX IF NOT EXISTS repos_created_idx ON repos (github_created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS repos_pushed_idx ON repos (github_pushed_at DESC)`,
      `CREATE INDEX IF NOT EXISTS repos_quality_idx ON repos (quality_score DESC)`,
      `CREATE INDEX IF NOT EXISTS repos_topics_gin ON repos USING gin (topics)`,
      `CREATE INDEX IF NOT EXISTS repos_categories_gin ON repos USING gin (categories)`,
      `CREATE TABLE IF NOT EXISTS repo_snapshots (
        id bigserial PRIMARY KEY,
        repo_id integer NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        stars integer NOT NULL,
        forks integer NOT NULL,
        open_issues integer NOT NULL,
        taken_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS snapshots_repo_time_idx ON repo_snapshots (repo_id, taken_at)`,
      `CREATE TABLE IF NOT EXISTS repo_submissions (
        id serial PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        repo_id integer NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        day text NOT NULL,
        note text,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS submissions_user_day_uq ON repo_submissions (user_id, day)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS submissions_repo_uq ON repo_submissions (repo_id)`,
      `CREATE INDEX IF NOT EXISTS submissions_created_idx ON repo_submissions (created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS events (
        id bigserial PRIMARY KEY,
        user_id integer REFERENCES users(id) ON DELETE SET NULL,
        client_id text,
        session_id text,
        repo_id integer REFERENCES repos(id) ON DELETE SET NULL,
        type text NOT NULL,
        feed_type text,
        position integer,
        request_id text,
        candidate_source text,
        experiment text,
        metadata jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS events_user_time_idx ON events (user_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS events_client_time_idx ON events (client_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS events_session_time_idx ON events (session_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS events_repo_type_idx ON events (repo_id, type, created_at)`,
      `CREATE INDEX IF NOT EXISTS events_type_time_idx ON events (type, created_at)`,
      `CREATE INDEX IF NOT EXISTS events_request_idx ON events (request_id)`,
      `CREATE TABLE IF NOT EXISTS user_repo_state (
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        repo_id integer NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        saved boolean NOT NULL DEFAULT false,
        saved_at timestamptz,
        not_interested boolean NOT NULL DEFAULT false,
        starred_via boolean NOT NULL DEFAULT false,
        impression_count integer NOT NULL DEFAULT 0,
        skip_count integer NOT NULL DEFAULT 0,
        last_seen_at timestamptz,
        PRIMARY KEY (user_id, repo_id)
      )`,
      `CREATE TABLE IF NOT EXISTS follows (
        follower_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        followee_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (follower_id, followee_id)
      )`,
      `CREATE INDEX IF NOT EXISTS follows_followee_idx ON follows (followee_id)`,
      `CREATE TABLE IF NOT EXISTS comments (
        id serial PRIMARY KEY,
        repo_id integer NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        parent_id integer REFERENCES comments(id),
        body text NOT NULL,
        edited_at timestamptz,
        deleted_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS comments_repo_time_idx ON comments (repo_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS comments_user_time_idx ON comments (user_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS comments_parent_idx ON comments (parent_id)`,
      `CREATE TABLE IF NOT EXISTS comment_votes (
        comment_id integer NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (comment_id, user_id)
      )`,
      `CREATE TABLE IF NOT EXISTS notifications (
        id serial PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type text NOT NULL,
        actor_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        entity_type text NOT NULL DEFAULT '',
        entity_id integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        read_at timestamptz
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS notifications_collapse_uq ON notifications (user_id, type, actor_id, entity_type, entity_id)`,
      `CREATE INDEX IF NOT EXISTS notifications_user_read_idx ON notifications (user_id, read_at)`,
      `CREATE TABLE IF NOT EXISTS taste_profiles (
        subject text PRIMARY KEY,
        vector jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS session_profiles (
        session_id text PRIMARY KEY,
        vector jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS recommendation_requests (
        id text PRIMARY KEY,
        subject text NOT NULL,
        feed_type text NOT NULL,
        model_version text NOT NULL,
        experiment text,
        candidates jsonb NOT NULL,
        returned_count integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS reco_requests_subject_idx ON recommendation_requests (subject, created_at)`,
      `CREATE TABLE IF NOT EXISTS experiment_assignments (
        subject text NOT NULL,
        experiment text NOT NULL,
        variant text NOT NULL,
        assigned_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (subject, experiment)
      )`,
      `CREATE TABLE IF NOT EXISTS reports (
        id serial PRIMARY KEY,
        reporter_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        target_type text NOT NULL,
        target_id integer NOT NULL,
        reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        resolved_at timestamptz
      )`,
      `CREATE INDEX IF NOT EXISTS reports_open_idx ON reports (resolved_at, created_at)`,
      `CREATE TABLE IF NOT EXISTS _migrations (
        key text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`,
    ],
  },
];
