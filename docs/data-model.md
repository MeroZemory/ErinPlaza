# 데이터 모델 상세

> **Last updated**: 2026-04-30
> **Owner**: MeroZemory
> **Status**: Draft v1
> **Parent docs**: [PRD.md](PRD.md) §5, [ai-pipeline.md](ai-pipeline.md) §13
> **Implementation**: Drizzle ORM + PostgreSQL 17 + pgvector

---

## 0. 요약 (TL;DR)

PRD §3의 3-Pillar(팩트체크/패치제안/로드맵)을 **단일 `posts` 테이블 + type discriminator**로 통합. AI 파이프라인은 별도 테이블 (`claims`, `fact_checks`, `rag_chunks`, `ai_call_logs`). Auth.js v5 Drizzle adapter 4테이블 + 우리 `users` extension. 모든 timestamp `TIMESTAMPTZ` UTC. RLS 활성화 — JWT → 세션 변수 전달.

**확정 결정**:
- DB: PostgreSQL 17 + `pgvector` + `pg_trgm`
- ORM: Drizzle
- 인증: Auth.js v5 (NextAuth) Drizzle adapter
- 벡터 차원: **1024** (voyage-4 series shared embedding space)
- 한국어 FTS: app-side mecab-ko 토큰화 → `text[]` GIN 인덱스 (또는 pg_trgm) — §14 참조
- 시간대: UTC 저장, KST(+09:00) 표시

---

## 1. 설계 원칙

| 원칙 | 의미 |
|---|---|
| **단일 콘텐츠 모델** | `posts` 하나에 fact_check / proposal / roadmap_item 통합. 댓글·투표·태그·검색 공유 |
| **불변 이력** | verdict 확정·로드맵 lifecycle 변경 등 중요 상태는 `*_history` append-only |
| **JSON sparse columns** | type별 추가 필드는 JSONB. 검색 필요한 것만 별도 컬럼으로 인덱싱 |
| **Soft delete** | `deleted_at TIMESTAMPTZ`. 모더레이션 후 복구 가능 |
| **Audit trail** | 중요 변경에 `created_by`, `updated_by`, `created_at`, `updated_at` |
| **시간대** | `TIMESTAMPTZ` 기본 (UTC), 클라이언트가 KST 표시 |
| **벡터 인덱스** | `vector(1024)` HNSW (m=16, ef_construction=64) |
| **외래키 ON DELETE** | 사용자 삭제 → 콘텐츠 유지(soft delete), `author_id`만 NULL |
| **RLS** | 모든 테이블에 활성화. JWT의 `sub`(user_id)·`role` 클레임 기반 |

---

## 2. 전체 ERD

```
┌─────────────────┐      ┌──────────────┐      ┌────────────────┐
│ Auth.js (4 tbl) │      │   users      │      │ verifications  │
│ auth_user       │─1:1─►│  (extends)   │─1:N─►│ (character)    │
│ auth_account    │      │              │      └────────────────┘
│ auth_session    │      └──────┬───────┘
│ auth_verif_tok  │             │
└─────────────────┘             │
                                ▼
        ┌───────────────────────┴───────────────────────┐
        │                                               │
        ▼                                               ▼
┌───────────────┐                              ┌───────────────┐
│   posts       │                              │   votes       │
│ ── unified ── │◄──────────── post_id ────────┤  (weighted)   │
│ id            │                              └───────────────┘
│ type          │
│ author_id     │                              ┌───────────────┐
│ status        │◄──────────── post_id ────────┤  comments     │
│ category      │                              └───────────────┘
│ tags[]        │
│ body          │                              ┌───────────────┐
│ extra(jsonb)  │◄──────────── post_id ────────┤   evidence    │
│ search_terms  │                              └───────────────┘
└──────┬────────┘
       │
       │ type = fact_check
       ▼
┌───────────────┐    ┌──────────────────┐    ┌──────────────────┐
│   claims      │    │  fact_checks     │    │  rag_sources     │
│ (input queue) │───►│ (verdict 1:1)    │    │  (URL whitelist) │
└───────────────┘    └──────────┬───────┘    └─────────┬────────┘
                                │                      │
                                ▼                      ▼
                     ┌──────────────────┐   ┌──────────────────┐
                     │ fact_check_      │   │   rag_chunks     │
                     │ revisions        │   │  vec(1024) HNSW  │
                     └──────────────────┘   └──────────────────┘

       │ type = roadmap_item
       ▼
┌──────────────────┐    ┌──────────────────────────┐    ┌─────────────────────┐
│ roadmap_items    │───►│ roadmap_lifecycle_       │    │ roadmap_evaluations │
│ (extends posts)  │    │ history (append-only)    │    │ (community rate)    │
└──────────────────┘    └──────────────────────────┘    └─────────────────────┘

┌─────────────────┐  ┌──────────────────┐  ┌────────────────┐  ┌──────────────┐
│ ai_call_logs    │  │ monthly_reports  │  │ abuse_reports  │  │ cost_ledger  │
└─────────────────┘  └──────────────────┘  └────────────────┘  └──────────────┘

┌─────────────────┐
│ audit_logs      │  (cross-cutting; references via target_type+target_id)
└─────────────────┘
```

---

## 3. Auth & 사용자

### 3.1 Auth.js Drizzle adapter (표준 4 테이블)

직접 작성하지 말고 `@auth/drizzle-adapter` 패키지의 schema 그대로 사용. 테이블명은 `auth_*` prefix로 우리 `users`와 구분:

```sql
CREATE TABLE auth_user (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  email TEXT UNIQUE,
  email_verified TIMESTAMPTZ,
  image TEXT
);

CREATE TABLE auth_account (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  type TEXT NOT NULL,                    -- 'oauth'
  provider TEXT NOT NULL,                -- 'kakao' | 'google' | 'discord'
  provider_account_id TEXT NOT NULL,
  refresh_token TEXT, access_token TEXT, expires_at INTEGER,
  token_type TEXT, scope TEXT, id_token TEXT, session_state TEXT,
  UNIQUE (provider, provider_account_id)
);

CREATE TABLE auth_session (
  session_token TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  expires TIMESTAMPTZ NOT NULL
);

CREATE TABLE auth_verification_token (
  identifier TEXT NOT NULL,
  token TEXT NOT NULL,
  expires TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (identifier, token)
);
```

### 3.2 users (auth_user 1:1 extension)

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY REFERENCES auth_user(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  bio TEXT,                              -- 자기소개 ≤ 280자

  -- 가중치 산출
  account_age_days INTEGER NOT NULL DEFAULT 0,
  contribution_score INTEGER NOT NULL DEFAULT 0,
  vote_weight NUMERIC(4, 2) NOT NULL DEFAULT 1.00,  -- 캐시된 가중치

  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'mod', 'admin')),

  -- 모더레이션
  is_shadow_banned BOOLEAN NOT NULL DEFAULT FALSE,
  banned_until TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_users_role ON users(role) WHERE role <> 'user';
CREATE INDEX idx_users_active ON users(id)
  WHERE deleted_at IS NULL AND NOT is_shadow_banned;
```

### 3.3 verifications (캐릭터 인증)

```sql
CREATE TABLE verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  character_name TEXT NOT NULL,
  server TEXT NOT NULL CHECK (server IN ('루에리', '데이안', '단', '하프', '마리', '아크')),
  character_class TEXT,

  verification_method TEXT NOT NULL CHECK (
    verification_method IN ('memo_code', 'manual_admin', 'guild_proof')
  ),
  verification_code_hash TEXT,           -- 6자리 코드의 SHA-256, 인증 후 NULL
  verified_at TIMESTAMPTZ,               -- NULL = 진행 중

  -- 어뷰징 방어
  ip_at_verification TEXT,               -- 90일 후 NULL
  attempts INTEGER NOT NULL DEFAULT 0,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (character_name, server)        -- 한 캐릭은 1계정만 검증
);

CREATE INDEX idx_verifications_user ON verifications(user_id) WHERE verified_at IS NOT NULL;
CREATE INDEX idx_verifications_pending ON verifications(verified_at, created_at)
  WHERE verified_at IS NULL;
```

---

## 4. 콘텐츠 통합 모델

### 4.1 posts (단일 콘텐츠 테이블)

```sql
CREATE TYPE post_type AS ENUM ('fact_check', 'proposal', 'roadmap_item');
CREATE TYPE post_status AS ENUM ('draft', 'published', 'archived', 'hidden');
CREATE TYPE post_category AS ENUM (
  'content', 'system', 'operation', 'economy', 'graphics_ux', 'newbie', 'other'
);

CREATE TABLE posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type post_type NOT NULL,
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,

  title TEXT NOT NULL,
  body TEXT NOT NULL,                    -- markdown
  category post_category NOT NULL DEFAULT 'other',
  tags TEXT[] NOT NULL DEFAULT '{}',
  status post_status NOT NULL DEFAULT 'draft',

  -- type별 추가 필드 (sparse columns; 검색 필요 시만 별도 컬럼)
  extra JSONB NOT NULL DEFAULT '{}'::jsonb,

  -- 통계 (캐시, 트리거로 갱신)
  vote_count_for INTEGER NOT NULL DEFAULT 0,
  vote_count_against INTEGER NOT NULL DEFAULT 0,
  vote_count_neutral INTEGER NOT NULL DEFAULT 0,
  weighted_score NUMERIC(8, 2) NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,

  -- 검색 (한국어 FTS — §14 참조; app-side mecab-ko 토큰)
  search_terms TEXT[] NOT NULL DEFAULT '{}',

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_posts_type_status ON posts(type, status, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_posts_category ON posts(category, type, created_at DESC)
  WHERE status = 'published' AND deleted_at IS NULL;
CREATE INDEX idx_posts_author ON posts(author_id, created_at DESC);
CREATE INDEX idx_posts_search ON posts USING GIN(search_terms);
CREATE INDEX idx_posts_tags ON posts USING GIN(tags);
CREATE INDEX idx_posts_extra ON posts USING GIN(extra);
CREATE INDEX idx_posts_score ON posts(type, weighted_score DESC)
  WHERE type = 'proposal' AND status = 'published';
```

`extra` JSONB 스키마 (type별):
- `fact_check`: 비움. 상세는 `fact_checks` 테이블 (1:1)
- `proposal`: `{ "impact_estimate": "low|medium|high", "subsystem": "..." }`
- `roadmap_item`: 비움. 상세는 `roadmap_items` 테이블 (1:1)

### 4.2 votes

```sql
CREATE TABLE votes (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  value SMALLINT NOT NULL CHECK (value IN (-1, 0, 1)),
  weight NUMERIC(4, 2) NOT NULL DEFAULT 1.00,  -- snapshot at vote time

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX idx_votes_post ON votes(post_id, value);
```

투표 후 `posts.vote_count_*` + `weighted_score`를 트리거 또는 app-layer로 갱신.

### 4.3 comments

```sql
CREATE TABLE comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES comments(id) ON DELETE CASCADE,  -- MVP: 단일 레벨 (app-side enforce)
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,

  -- 인용
  quote_comment_id UUID REFERENCES comments(id) ON DELETE SET NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_comments_post ON comments(post_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_comments_author ON comments(author_id, created_at DESC);
```

### 4.4 evidence (출처)

```sql
CREATE TABLE evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,

  url TEXT NOT NULL,
  title TEXT,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('patch_note', 'notice', 'livestream', 'gm_statement', 'community', 'other')
  ),
  cached_quote TEXT,                     -- 100자 이내 (저작권 회피)
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_primary_source BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX idx_evidence_post ON evidence(post_id);
CREATE INDEX idx_evidence_url ON evidence(md5(url));
```

---

## 5. 팩트체크

### 5.1 claims (입력 큐)

```sql
CREATE TYPE claim_status AS ENUM (
  'pending',         -- Stage 1 대기
  'classifying',     -- Stage 1 진행 중
  'rejected',        -- Stage 1 거부
  'flagged',         -- 운영자 검토 필요
  'retrieving',      -- Stage 2 RAG 검색 중
  'analyzing',       -- Stage 3 본 분석 중
  'completed',       -- fact_check 생성됨
  'error'
);

CREATE TABLE claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  raw_text TEXT NOT NULL,                -- max 500자 (app validation)
  status claim_status NOT NULL DEFAULT 'pending',

  -- Stage 1 결과
  classified_category post_category,
  classified_keywords TEXT[],
  reject_reason TEXT,                    -- 'PROFANITY', 'OFF_TOPIC', 'PROMPT_INJECTION', ...

  -- 메타
  user_ip_hash TEXT,                     -- 90일 후 NULL
  rate_limit_bucket TEXT,

  fact_check_id UUID REFERENCES posts(id) ON DELETE SET NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,

  -- 24h dedup
  text_hash TEXT GENERATED ALWAYS AS (md5(raw_text)) STORED
);

CREATE INDEX idx_claims_status ON claims(status, created_at)
  WHERE status IN ('pending', 'classifying', 'retrieving', 'analyzing');
CREATE INDEX idx_claims_user ON claims(user_id, created_at DESC);
CREATE INDEX idx_claims_dedup ON claims(text_hash, created_at DESC);
CREATE INDEX idx_claims_flagged ON claims(status, created_at) WHERE status = 'flagged';
```

### 5.2 fact_checks (verdict 상세)

```sql
CREATE TYPE verdict_type AS ENUM ('참', '거짓', '부분참', '판단불가');

CREATE TABLE fact_checks (
  -- posts 1:1 (post.type = 'fact_check')
  post_id UUID PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  claim_id UUID REFERENCES claims(id) ON DELETE SET NULL,

  -- AI 1차
  ai_verdict verdict_type NOT NULL,
  ai_confidence NUMERIC(4, 3) NOT NULL CHECK (ai_confidence BETWEEN 0 AND 1),
  ai_reasoning TEXT NOT NULL,
  ai_caveats TEXT[],
  ai_verdict_breakdown JSONB,            -- {true_aspects, false_aspects, unverifiable_aspects}

  -- 운영자 최종
  final_verdict verdict_type,
  final_confidence NUMERIC(4, 3),
  final_reasoning TEXT,
  finalized_by UUID REFERENCES users(id),
  finalized_at TIMESTAMPTZ,

  -- 가드 트리거
  needs_human_review BOOLEAN NOT NULL DEFAULT FALSE,
  guard_flags TEXT[] DEFAULT '{}',       -- ['quote_mismatch', 'low_confidence', 'personal_attack']

  -- 검토 큐
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved', 'corrected', 'rejected')),
  review_assigned_to UUID REFERENCES users(id)
);

CREATE INDEX idx_fact_checks_review ON fact_checks(review_status, needs_human_review)
  WHERE review_status = 'pending';
CREATE INDEX idx_fact_checks_verdict ON fact_checks(coalesce(final_verdict, ai_verdict));
```

### 5.3 fact_check_revisions

```sql
CREATE TABLE fact_check_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fact_check_id UUID NOT NULL REFERENCES fact_checks(post_id) ON DELETE CASCADE,
  revision_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by UUID REFERENCES users(id),
  before_state JSONB NOT NULL,
  after_state JSONB NOT NULL,
  reason TEXT
);

CREATE INDEX idx_fc_revisions ON fact_check_revisions(fact_check_id, revision_at DESC);
```

### 5.4 RAG 인덱스 (rag_sources + rag_chunks)

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE rag_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  url TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('patch_note', 'notice', 'livestream', 'gm_statement', 'community')
  ),
  published_at TIMESTAMPTZ,

  raw_body TEXT,                         -- 원문 (저작권: 짧은 인용만 유저에 노출)
  is_active BOOLEAN NOT NULL DEFAULT TRUE,

  ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ingested_by UUID REFERENCES users(id)
);

CREATE TABLE rag_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id UUID NOT NULL REFERENCES rag_sources(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  text TEXT NOT NULL,

  -- voyage-4 series shared embedding space (1024 dim)
  embedding vector(1024) NOT NULL,
  embedding_model TEXT NOT NULL DEFAULT 'voyage-4-large',

  -- 한국어 검색 보조 (mecab-ko 토큰 또는 trigram)
  search_terms TEXT[] NOT NULL DEFAULT '{}',

  metadata JSONB NOT NULL DEFAULT '{}',  -- {patch_version, speaker, ...}

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (source_id, chunk_index)
);

CREATE INDEX idx_rag_chunks_embedding ON rag_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
CREATE INDEX idx_rag_chunks_search ON rag_chunks USING GIN(search_terms);
CREATE INDEX idx_rag_chunks_source ON rag_chunks(source_id, chunk_index);
```

### 5.5 ai_call_logs

```sql
CREATE TABLE ai_call_logs (
  id BIGSERIAL PRIMARY KEY,
  call_id UUID NOT NULL DEFAULT gen_random_uuid(),
  claim_id UUID REFERENCES claims(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,

  stage SMALLINT NOT NULL,               -- 1=classify, 2=embed/retrieve, 3=fact-check, 4=guard, 5=persist
  model TEXT NOT NULL,                   -- 'claude-sonnet-4-6', 'voyage-4-large', ...

  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(10, 6) NOT NULL,
  latency_ms INTEGER NOT NULL,

  flagged_reason TEXT,
  error_code TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_ai_logs_claim ON ai_call_logs(claim_id, stage, created_at);
CREATE INDEX idx_ai_logs_cost ON ai_call_logs(created_at, cost_usd);
CREATE INDEX idx_ai_logs_user ON ai_call_logs(user_id, created_at DESC);
```

---

## 6. 패치 제안

`posts.type='proposal'`로 통합. 추가 메타는 `posts.extra` JSONB에 저장 — 별도 테이블 불필요. 가중 투표는 `votes.weight`(스냅샷) 사용.

### 6.1 vote_weight 산출 함수

```sql
CREATE OR REPLACE FUNCTION compute_vote_weight(uid UUID) RETURNS NUMERIC AS $$
DECLARE
  base NUMERIC := 1.0;
  verified_bonus NUMERIC;
  age_factor NUMERIC;
  contrib_factor NUMERIC;
BEGIN
  SELECT
    CASE WHEN EXISTS (
      SELECT 1 FROM verifications WHERE user_id = uid AND verified_at IS NOT NULL
    ) THEN 0.5 ELSE 0 END,
    LEAST(account_age_days::NUMERIC / 1825, 1.0),  -- 5년 max
    LEAST(contribution_score::NUMERIC / 100, 1.0)
  INTO verified_bonus, age_factor, contrib_factor
  FROM users WHERE id = uid;

  RETURN base + COALESCE(verified_bonus, 0) + COALESCE(age_factor, 0) + COALESCE(contrib_factor, 0);
END;
$$ LANGUAGE plpgsql STABLE;
```

일일 cron(`pg_cron` 또는 app worker)으로 `users.vote_weight` 캐시 갱신.

---

## 7. 로드맵

### 7.1 roadmap_items (posts.type='roadmap_item' 1:1)

```sql
CREATE TYPE roadmap_lifecycle AS ENUM (
  'promised', 'in_progress', 'fulfilled', 'delayed', 'cancelled', 'reduced'
);

CREATE TABLE roadmap_items (
  post_id UUID PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,

  lifecycle roadmap_lifecycle NOT NULL DEFAULT 'promised',

  promised_at TIMESTAMPTZ,                 -- 발표 시점
  original_target_date DATE,               -- "2026 Q3" 같은 약속 → 분기 첫날로 정규화

  fulfilled_at TIMESTAMPTZ,
  fulfilled_patch_url TEXT,

  official_source_url TEXT NOT NULL,       -- 공식 발표 URL (의무)

  CONSTRAINT chk_lifecycle CHECK (
    (lifecycle = 'fulfilled' AND fulfilled_at IS NOT NULL)
    OR (lifecycle <> 'fulfilled')
  )
);

CREATE INDEX idx_roadmap_lifecycle ON roadmap_items(lifecycle, original_target_date);
```

### 7.2 roadmap_lifecycle_history

```sql
CREATE TABLE roadmap_lifecycle_history (
  id BIGSERIAL PRIMARY KEY,
  roadmap_item_id UUID NOT NULL REFERENCES roadmap_items(post_id) ON DELETE CASCADE,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by UUID REFERENCES users(id),

  before_lifecycle roadmap_lifecycle,
  after_lifecycle roadmap_lifecycle NOT NULL,
  reason TEXT,
  source_url TEXT
);

CREATE INDEX idx_roadmap_history ON roadmap_lifecycle_history(roadmap_item_id, changed_at DESC);
```

### 7.3 roadmap_evaluations

```sql
CREATE TABLE roadmap_evaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  roadmap_item_id UUID NOT NULL REFERENCES roadmap_items(post_id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (roadmap_item_id, user_id)
);

CREATE INDEX idx_roadmap_eval_item ON roadmap_evaluations(roadmap_item_id);
```

---

## 8. 보고서

```sql
CREATE TABLE monthly_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  year_month CHAR(7) UNIQUE NOT NULL,    -- '2026-04'

  top_proposal_ids UUID[] NOT NULL,
  summary_md TEXT NOT NULL,              -- 한국어 본문 (운영진 가독성 — 영문 요약 불필요)

  pdf_url TEXT,                          -- R2 또는 로컬 디스크 URL
  metrics JSONB NOT NULL DEFAULT '{}',   -- {totalProposals, fulfillmentRate, ...}

  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  generated_by UUID REFERENCES users(id),
  published_at TIMESTAMPTZ
);

CREATE INDEX idx_reports_year_month ON monthly_reports(year_month DESC);
```

---

## 9. 운영 테이블

### 9.1 audit_logs

```sql
CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT,

  action TEXT NOT NULL,                  -- 'fact_check.finalize', 'roadmap.lifecycle_change'
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,

  before_state JSONB,
  after_state JSONB,

  ip_hash TEXT,
  user_agent TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_target ON audit_logs(target_type, target_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_logs(actor_id, created_at DESC);
CREATE INDEX idx_audit_action ON audit_logs(action, created_at DESC);
```

### 9.2 abuse_reports

```sql
CREATE TYPE abuse_status AS ENUM ('open', 'reviewed', 'actioned', 'dismissed');

CREATE TABLE abuse_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID REFERENCES users(id) ON DELETE SET NULL,

  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment', 'user')),
  target_id TEXT NOT NULL,

  reason TEXT NOT NULL,
  details TEXT,

  status abuse_status NOT NULL DEFAULT 'open',
  resolved_by UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  resolution_note TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_abuse_open ON abuse_reports(status, created_at) WHERE status = 'open';
```

### 9.3 cost_ledger

```sql
CREATE TABLE cost_ledger (
  day DATE NOT NULL,
  service TEXT NOT NULL CHECK (service IN ('anthropic', 'voyage', 'cloudflare_r2', 'b2', 'misc')),
  usd_amount NUMERIC(10, 4) NOT NULL DEFAULT 0,
  call_count INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (day, service)
);
```

---

## 9.4 커뮤니티 집계 테이블 (PRD §3.4–§3.7)

### 9.4.1 patch_releases (패치 목록)

운영자가 등록하는 패치 출시 항목. 평가의 대상.

```sql
CREATE TYPE patch_kind AS ENUM ('live', 'test_server');

CREATE TABLE patch_releases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  patch_date DATE NOT NULL,
  kind patch_kind NOT NULL DEFAULT 'live',
  official_url TEXT,

  rating_open_until TIMESTAMPTZ,        -- 평가 창 종료 시각 (NULL = 마감)
  avg_rating NUMERIC(3, 2),             -- 캐시 (트리거 갱신)
  rating_count INTEGER NOT NULL DEFAULT 0,

  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_patch_releases_date ON patch_releases(patch_date DESC);
```

### 9.4.2 patch_ratings (패치 평가 — PRD §3.4)

```sql
CREATE TYPE patch_expectation AS ENUM ('below', 'met', 'above');

CREATE TABLE patch_ratings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patch_id UUID NOT NULL REFERENCES patch_releases(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  expectation patch_expectation NOT NULL,

  voter_weight NUMERIC(4, 2) NOT NULL DEFAULT 1.00,
  voter_is_verified BOOLEAN NOT NULL DEFAULT FALSE,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (patch_id, user_id)
);

CREATE INDEX idx_patch_ratings_patch ON patch_ratings(patch_id);
```

### 9.4.3 issues (공감 이슈 보드 — PRD §3.5)

```sql
CREATE TABLE issues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,

  text TEXT NOT NULL CHECK (char_length(text) <= 100),
  category post_category NOT NULL DEFAULT 'other',  -- 팩트체크 카테고리 재사용

  -- 병합
  merged_into UUID REFERENCES issues(id),

  upvote_count INTEGER NOT NULL DEFAULT 0,          -- 캐시 (트리거 갱신)

  -- 운영 신뢰도 응대 추적
  operator_response_url TEXT,                       -- 운영진 공식 답변 링크
  responded_at TIMESTAMPTZ,

  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'merged', 'responded', 'closed')),

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_issues_upvotes ON issues(upvote_count DESC)
  WHERE status = 'open' AND deleted_at IS NULL;

CREATE TABLE issue_upvotes (
  issue_id UUID NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (issue_id, user_id)
);
```

### 9.4.4 class_balance_responses (직업 밸런스 인식 — PRD §3.6)

```sql
CREATE TYPE balance_opinion AS ENUM ('weak', 'ok', 'strong');

CREATE TABLE class_balance_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  character_class TEXT NOT NULL,         -- 예: '세이크리드 가드', '퓨리 파이터'
  opinion balance_opinion NOT NULL,
  year_month CHAR(7) NOT NULL,           -- '2026-04'

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (user_id, character_class, year_month)
);

CREATE INDEX idx_balance_class_month ON class_balance_responses(character_class, year_month);

-- 월별 집계 스냅샷 (조회 최적화)
CREATE TABLE class_balance_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  year_month CHAR(7) NOT NULL,
  character_class TEXT NOT NULL,

  weak_count INTEGER NOT NULL DEFAULT 0,
  ok_count INTEGER NOT NULL DEFAULT 0,
  strong_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,

  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (year_month, character_class)
);
```

### 9.4.5 trust_index_snapshots (운영 신뢰도 지수 — PRD §3.7)

```sql
CREATE TABLE trust_index_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  year_month CHAR(7) NOT NULL,

  -- 5개 기준 점수 (0–10)
  roadmap_score NUMERIC(4, 2) NOT NULL,    -- 로드맵 이행률 (30%)
  patch_score NUMERIC(4, 2) NOT NULL,      -- 패치 평가 평균 (25%)
  issue_response_score NUMERIC(4, 2) NOT NULL, -- 공감 이슈 응대율 (20%)
  tone_score NUMERIC(4, 2) NOT NULL,       -- 응대 품질/톤 LLM (15%)
  governance_score NUMERIC(4, 2) NOT NULL, -- 거버넌스 일관성 LLM (10%)

  -- 가중 합계
  composite_score NUMERIC(4, 2) NOT NULL,  -- 0–10
  composite_verified_score NUMERIC(4, 2),  -- 검증 유저 관점
  composite_unverified_score NUMERIC(4, 2), -- 미검증 관점

  -- LLM 평가 메타
  llm_model TEXT NOT NULL DEFAULT 'claude-sonnet-4-6',
  measurement_runs SMALLINT NOT NULL DEFAULT 5, -- 독립 측정 횟수
  raw_scores JSONB NOT NULL DEFAULT '[]',   -- 5회 측정값 배열

  -- 근거 참조
  roadmap_snapshot JSONB,                  -- {total, fulfilled, ...}
  issue_snapshot JSONB,                    -- {top_n, responded, ...}
  tone_sources TEXT[],                     -- LLM 평가에 사용된 출처 URL
  governance_sources TEXT[],

  -- 가중치 (버전별 변경 추적)
  weights JSONB NOT NULL DEFAULT '{"roadmap":0.30,"patch":0.25,"issue":0.20,"tone":0.15,"governance":0.10}',

  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  generated_by UUID REFERENCES users(id),

  UNIQUE (year_month)
);

CREATE INDEX idx_trust_month ON trust_index_snapshots(year_month DESC);
```

---

## 10. 인덱스 전략 요약

| 목적 | 인덱스 |
|---|---|
| 콘텐츠 목록 (type별 최신) | `posts(type, status, created_at DESC) WHERE deleted_at IS NULL` |
| 카테고리 필터 | `posts(category, type, created_at DESC) WHERE status='published'` |
| 태그 검색 | `posts USING GIN(tags)` |
| 한국어 검색 | `posts USING GIN(search_terms)` (app-side mecab-ko 토큰) |
| 벡터 유사도 | `rag_chunks USING hnsw (embedding vector_cosine_ops)` |
| 큐 (claims) | `claims(status, created_at) WHERE status IN ('pending'…)` |
| 인기 (proposals) | `posts(type, weighted_score DESC) WHERE type='proposal'` |
| 비용 모니터링 | `ai_call_logs(created_at, cost_usd)` |
| 운영자 검토 | `fact_checks(review_status, needs_human_review) WHERE review_status='pending'` |

---

## 11. RLS 정책

기본: Auth.js JWT의 `sub`(user_id)와 `role`을 PostgreSQL 세션 변수로 전달.

```sql
CREATE OR REPLACE FUNCTION current_app_user_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID
$$ LANGUAGE SQL STABLE;

CREATE OR REPLACE FUNCTION current_app_user_role() RETURNS TEXT AS $$
  SELECT COALESCE(current_setting('app.current_user_role', true), 'anon')
$$ LANGUAGE SQL STABLE;
```

Drizzle 트랜잭션 시작 시:
```ts
await db.execute(sql`SET LOCAL app.current_user_id = ${session.userId}`);
await db.execute(sql`SET LOCAL app.current_user_role = ${session.role}`);
```

테이블별 정책 (예시):

```sql
-- posts: 누구나 published 읽기, 작성자/모더레이터만 편집
ALTER TABLE posts ENABLE ROW LEVEL SECURITY;

CREATE POLICY posts_read ON posts FOR SELECT USING (
  (status = 'published' AND deleted_at IS NULL)
  OR author_id = current_app_user_id()
  OR current_app_user_role() IN ('mod', 'admin')
);

CREATE POLICY posts_insert ON posts FOR INSERT WITH CHECK (
  author_id = current_app_user_id()
);

CREATE POLICY posts_update ON posts FOR UPDATE USING (
  author_id = current_app_user_id()
  OR current_app_user_role() IN ('mod', 'admin')
);

-- claims: 본인 것만, mod는 모두
ALTER TABLE claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY claims_read ON claims FOR SELECT USING (
  user_id = current_app_user_id()
  OR current_app_user_role() IN ('mod', 'admin')
);

-- ai_call_logs: mod/admin만
ALTER TABLE ai_call_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_logs_read ON ai_call_logs FOR SELECT USING (
  current_app_user_role() IN ('mod', 'admin')
);

-- votes: 누구나 자기 투표 read/write, 다른 사람 투표는 read only (집계 노출은 posts.vote_count_*)
ALTER TABLE votes ENABLE ROW LEVEL SECURITY;

CREATE POLICY votes_read ON votes FOR SELECT USING (
  user_id = current_app_user_id() OR current_app_user_role() IN ('mod', 'admin')
);

CREATE POLICY votes_write ON votes FOR ALL USING (
  user_id = current_app_user_id()
);
```

---

## 12. 마이그레이션 순서

```
0001_extensions.sql       → CREATE EXTENSION pgcrypto, vector, pg_trgm
0002_auth_tables.sql      → @auth/drizzle-adapter 표준 4테이블
0003_users.sql            → users + verifications
0004_korean_search.sql    → search_terms array convention 결정 (§14)
0005_posts.sql            → posts + post_type/status/category enums
0006_votes_comments.sql   → votes, comments
0007_evidence.sql         → evidence
0008_claims.sql           → claims + claim_status
0009_fact_checks.sql      → fact_checks + verdict_type + revisions
0010_rag.sql              → rag_sources + rag_chunks + HNSW
0011_ai_logs.sql          → ai_call_logs
0012_roadmap.sql          → roadmap_items + lifecycle_history + evaluations
0013_reports.sql          → monthly_reports
0014_audit_abuse.sql      → audit_logs + abuse_reports
0015_cost_ledger.sql      → cost_ledger
0016_patch_ratings.sql    → patch_releases + patch_ratings + patch_expectation enum
0017_issues.sql           → issues + issue_upvotes
0018_balance.sql          → class_balance_responses + class_balance_snapshots + balance_opinion enum
0019_trust_index.sql      → trust_index_snapshots
0020_vote_weight_fn.sql   → compute_vote_weight() 함수
0021_rls.sql              → RLS 정책 활성화
0022_seeds.sql            → 첫 운영자 user (시드)
```

---

## 13. Drizzle 스키마 시안

```ts
// db/schema/posts.ts
import { pgTable, pgEnum, uuid, text, timestamp, jsonb, integer, numeric, boolean } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const postType = pgEnum('post_type', ['fact_check', 'proposal', 'roadmap_item']);
export const postStatus = pgEnum('post_status', ['draft', 'published', 'archived', 'hidden']);
export const postCategory = pgEnum('post_category', [
  'content', 'system', 'operation', 'economy', 'graphics_ux', 'newbie', 'other'
]);

export const posts = pgTable('posts', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: postType('type').notNull(),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  body: text('body').notNull(),
  category: postCategory('category').notNull().default('other'),
  tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
  status: postStatus('status').notNull().default('draft'),
  extra: jsonb('extra').notNull().default(sql`'{}'::jsonb`),
  searchTerms: text('search_terms').array().notNull().default(sql`'{}'::text[]`),
  voteCountFor: integer('vote_count_for').notNull().default(0),
  voteCountAgainst: integer('vote_count_against').notNull().default(0),
  voteCountNeutral: integer('vote_count_neutral').notNull().default(0),
  weightedScore: numeric('weighted_score', { precision: 8, scale: 2 }).notNull().default('0'),
  commentCount: integer('comment_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});
```

```ts
// db/schema/rag.ts
import { pgTable, uuid, text, integer, jsonb, timestamp, customType } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const vector1024 = customType<{ data: number[]; driverData: string }>({
  dataType() { return 'vector(1024)'; },
  toDriver(v) { return `[${v.join(',')}]`; },
  fromDriver(v) { return JSON.parse(v); },
});

export const ragChunks = pgTable('rag_chunks', {
  id: uuid('id').primaryKey().defaultRandom(),
  sourceId: uuid('source_id').notNull().references(() => ragSources.id, { onDelete: 'cascade' }),
  chunkIndex: integer('chunk_index').notNull(),
  text: text('text').notNull(),
  embedding: vector1024('embedding').notNull(),
  embeddingModel: text('embedding_model').notNull().default('voyage-4-large'),
  searchTerms: text('search_terms').array().notNull().default(sql`'{}'::text[]`),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
```

> HNSW 인덱스 등 일부 생성문은 raw SQL 마이그레이션으로 직접 작성 (Drizzle Kit이 모든 pgvector 옵션을 지원하지 않음).

---

## 14. 한국어 검색 — 결정 보류

PostgreSQL 표준 `tsvector` + `to_tsvector('korean', …)`는 Korean configuration이 기본 제공되지 않음. 옵션:

| 방법 | 장점 | 단점 |
|---|---|---|
| **app-side mecab-ko 토큰화 → `text[]` GIN** (권장) | 가벼움, 익스텐션 불필요. Node에서 `mecab-ko` 또는 자체 wrapper 사용 | 토큰화 결과가 본문과 분리 컬럼 |
| pg_trgm 트라이그램 | 익스텐션 한 줄 설치, 언어 무관 | 한국어 형태소 분석 미흡, recall 낮음 |
| pgroonga | 한국어 풍부 지원 | 설치·운영 복잡, 운영 부담 큼 |
| `pg_textsearch_mecab` 등 커뮤니티 익스텐션 | 네이티브 통합 | 빌드·유지보수 부담, 최신 PG 호환성 불확실 |

**현재 결정**: **app-side mecab-ko 토큰화** → `posts.search_terms` / `rag_chunks.search_terms` 컬럼에 토큰 배열 저장 → `GIN` 인덱스. PRD §7.4 결정 보류 중. Phase 3(부트스트랩) 시 라이브러리 선정.

---

## 15. 다음 단계 (이 문서 작성 후)

1. `docs/infrastructure.md` (Phase 2) — VPS 셋업, PostgreSQL 17 + pgvector + pg_trgm 설치
2. 마이그레이션 파일 0001~0018 작성 (`db/migrations/`)
3. Drizzle adapter 설정 확정 (Auth.js v5 wiring)
4. RLS 통합 테스트 — Auth.js JWT → DB 세션 변수 전달 검증
5. ai-pipeline.md §13 코드 모듈 ↔ 본 데이터 모델 wiring 명세

---

## 부록 A: 변경 이력

| 날짜 | 버전 | 변경 |
|---|---|---|
| 2026-04-30 | v1 | 초안 — PRD §5 + ai-pipeline.md §13 통합. 단일 posts 모델, RLS 정책, vector(1024), Auth.js extension. |
