import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  bigserial,
  bigint,
  integer,
  text,
  boolean,
  integer as int,
  real,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
  primaryKey,
  date,
} from "drizzle-orm/pg-core";

/** Taste vector shape stored in taste_profiles / session_profiles. */
export type TasteVector = {
  language: Record<string, number>;
  topic: Record<string, number>;
  owner: Record<string, number>;
  category: Record<string, number>;
  negative: { language: Record<string, number>; topic: Record<string, number> };
};

/** One ranked item persisted on a recommendation request. */
export type StoredCandidate = {
  repoId: number;
  score: number;
  source: string;
  reason: string;
  exploration: boolean;
  features: Record<string, number>;
};

const ts = (name: string) => timestamp(name, { withTimezone: true });

// --- identity -----------------------------------------------------------------

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    githubId: bigint("github_id", { mode: "number" }).notNull(),
    login: text("login").notNull(),
    name: text("name"),
    avatar: text("avatar"),
    bio: text("bio"),
    htmlUrl: text("html_url"),
    followers: integer("followers").default(0).notNull(),
    publicRepos: integer("public_repos").default(0).notNull(),
    isAdmin: boolean("is_admin").default(false).notNull(),
    tasteBootstrapped: boolean("taste_bootstrapped").default(false).notNull(),
    createdAt: ts("created_at").defaultNow().notNull(),
    lastActiveAt: ts("last_active_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("users_github_id_uq").on(t.githubId),
    uniqueIndex("users_login_uq").on(t.login),
  ],
);

/** GitHub OAuth credentials. The token is AES-256-GCM encrypted at rest. */
export const accounts = pgTable("accounts", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  accessTokenEnc: text("access_token_enc").notNull(),
  scope: text("scope").default("public_repo").notNull(),
  tokenUpdatedAt: ts("token_updated_at").defaultNow().notNull(),
  createdAt: ts("created_at").defaultNow().notNull(),
});

/** Opaque session ids. The cookie carries only this id. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").defaultNow().notNull(),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").defaultNow().notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

// --- repository corpus ----------------------------------------------------------

export const repos = pgTable(
  "repos",
  {
    id: serial("id").primaryKey(),
    fullName: text("full_name").notNull(),
    ownerLogin: text("owner_login").notNull(),
    ownerAvatar: text("owner_avatar"),
    name: text("name").notNull(),
    description: text("description"),
    language: text("language"),
    topics: text("topics").array().default(sql`'{}'::text[]`).notNull(),
    categories: text("categories").array().default(sql`'{}'::text[]`).notNull(),
    stars: integer("stars").default(0).notNull(),
    forks: integer("forks").default(0).notNull(),
    openIssues: integer("open_issues").default(0).notNull(),
    githubCreatedAt: ts("github_created_at"),
    githubPushedAt: ts("github_pushed_at"),
    htmlUrl: text("html_url").notNull(),
    homepage: text("homepage"),
    license: text("license"),
    isFork: boolean("is_fork").default(false).notNull(),
    archived: boolean("archived").default(false).notNull(),
    defaultBranch: text("default_branch"),
    hasReadme: boolean("has_readme"),
    /** conservative heuristic 0..1 — a gate/supporting signal, never a monopoly */
    qualityScore: real("quality_score").default(0).notNull(),
    /** stars/hour from OUR snapshots — 0 until at least two exist */
    velocity1h: real("velocity_1h").default(0).notNull(),
    velocity24h: real("velocity_24h").default(0).notNull(),
    velocity7d: real("velocity_7d").default(0).notNull(),
    ingestSource: text("ingest_source"),
    seed: boolean("seed").default(false).notNull(),
    ownerUserId: integer("owner_user_id").references(() => users.id),
    lastRefreshedAt: ts("last_refreshed_at"),
    createdAt: ts("created_at").defaultNow().notNull(),
    updatedAt: ts("updated_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("repos_full_name_uq").on(t.fullName),
    index("repos_language_idx").on(t.language),
    index("repos_velocity_idx").on(t.velocity24h.desc()),
    index("repos_created_idx").on(t.githubCreatedAt.desc()),
    index("repos_pushed_idx").on(t.githubPushedAt.desc()),
    index("repos_quality_idx").on(t.qualityScore.desc()),
    index("repos_topics_gin").using("gin", t.topics),
    index("repos_categories_gin").using("gin", t.categories),
  ],
);

/** The only source of velocity claims. Written by refresh jobs. */
export const repoSnapshots = pgTable(
  "repo_snapshots",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    repoId: integer("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    stars: integer("stars").notNull(),
    forks: integer("forks").notNull(),
    openIssues: integer("open_issues").notNull(),
    takenAt: ts("taken_at").defaultNow().notNull(),
  },
  (t) => [index("snapshots_repo_time_idx").on(t.repoId, t.takenAt)],
);

/** The daily push: one owned repo per user per day, globally unique. */
export const repoSubmissions = pgTable(
  "repo_submissions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    repoId: integer("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    day: text("day").notNull(), // UTC YYYY-MM-DD
    note: text("note"),
    createdAt: ts("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("submissions_user_day_uq").on(t.userId, t.day),
    uniqueIndex("submissions_repo_uq").on(t.repoId),
    index("submissions_created_idx").on(t.createdAt.desc()),
  ],
);

// --- events (the learning signal) ------------------------------------------------

export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    clientId: text("client_id"),
    sessionId: text("session_id"),
    repoId: integer("repo_id").references(() => repos.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    feedType: text("feed_type"),
    position: integer("position"),
    requestId: text("request_id"),
    candidateSource: text("candidate_source"),
    experiment: text("experiment"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: ts("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("events_user_time_idx").on(t.userId, t.createdAt),
    index("events_client_time_idx").on(t.clientId, t.createdAt),
    index("events_session_time_idx").on(t.sessionId, t.createdAt),
    index("events_repo_type_idx").on(t.repoId, t.type, t.createdAt),
    index("events_type_time_idx").on(t.type, t.createdAt),
    index("events_request_idx").on(t.requestId),
  ],
);

/** Per user×repo state (saves, dislikes, counters). Logged-out state stays client-side. */
export const userRepoState = pgTable(
  "user_repo_state",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    repoId: integer("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    saved: boolean("saved").default(false).notNull(),
    savedAt: ts("saved_at"),
    notInterested: boolean("not_interested").default(false).notNull(),
    starredVia: boolean("starred_via").default(false).notNull(),
    impressionCount: integer("impression_count").default(0).notNull(),
    skipCount: integer("skip_count").default(0).notNull(),
    lastSeenAt: ts("last_seen_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.repoId] })],
);

// --- social ----------------------------------------------------------------------

export const follows = pgTable(
  "follows",
  {
    followerId: integer("follower_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    followeeId: integer("followee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.followerId, t.followeeId] }),
    index("follows_followee_idx").on(t.followeeId),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: serial("id").primaryKey(),
    repoId: integer("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    parentId: integer("parent_id"),
    body: text("body").notNull(),
    editedAt: ts("edited_at"),
    deletedAt: ts("deleted_at"),
    createdAt: ts("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("comments_repo_time_idx").on(t.repoId, t.createdAt),
    index("comments_user_time_idx").on(t.userId, t.createdAt),
    index("comments_parent_idx").on(t.parentId),
  ],
);

export const commentVotes = pgTable(
  "comment_votes",
  {
    commentId: integer("comment_id")
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId] })],
);

/** Collapse-on-repeat like the legacy app: re-vote re-surfaces one row as unread. */
export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // follow | push_upvote | comment_reply | comment_upvote | mention
    actorId: integer("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityType: text("entity_type").default("").notNull(),
    entityId: integer("entity_id").default(0).notNull(),
    createdAt: ts("created_at").defaultNow().notNull(),
    readAt: ts("read_at"),
  },
  (t) => [
    uniqueIndex("notifications_collapse_uq").on(
      t.userId,
      t.type,
      t.actorId,
      t.entityType,
      t.entityId,
    ),
    index("notifications_user_read_idx").on(t.userId, t.readAt),
  ],
);

// --- personalization ----------------------------------------------------------------

/** Long-term taste, keyed by subject: `u:<userId>` or `c:<clientId>`. */
export const tasteProfiles = pgTable("taste_profiles", {
  subject: text("subject").primaryKey(),
  vector: jsonb("vector").$type<TasteVector>().notNull(),
  updatedAt: ts("updated_at").defaultNow().notNull(),
});

/** Short-lived session taste — enables same-session adaptation. */
export const sessionProfiles = pgTable("session_profiles", {
  sessionId: text("session_id").primaryKey(),
  vector: jsonb("vector").$type<TasteVector>().notNull(),
  updatedAt: ts("updated_at").defaultNow().notNull(),
});

// --- recommendation pipeline -----------------------------------------------------------

export const recommendationRequests = pgTable(
  "recommendation_requests",
  {
    id: text("id").primaryKey(),
    subject: text("subject").notNull(),
    feedType: text("feed_type").notNull(),
    modelVersion: text("model_version").notNull(),
    experiment: text("experiment"),
    candidates: jsonb("candidates").$type<StoredCandidate[]>().notNull(),
    returnedCount: integer("returned_count").default(0).notNull(),
    createdAt: ts("created_at").defaultNow().notNull(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("reco_requests_subject_idx").on(t.subject, t.createdAt)],
);

export const experimentAssignments = pgTable(
  "experiment_assignments",
  {
    subject: text("subject").notNull(),
    experiment: text("experiment").notNull(),
    variant: text("variant").notNull(),
    assignedAt: ts("assigned_at").defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.subject, t.experiment] })],
);

// --- moderation ---------------------------------------------------------------------------

export const reports = pgTable(
  "reports",
  {
    id: serial("id").primaryKey(),
    reporterId: integer("reporter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    targetType: text("target_type").notNull(), // comment | user | submission
    targetId: integer("target_id").notNull(),
    reason: text("reason"),
    createdAt: ts("created_at").defaultNow().notNull(),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [index("reports_open_idx").on(t.resolvedAt, t.createdAt)],
);
