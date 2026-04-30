# TODO — MVP 런칭까지 우선순위 작업 목록

> Last updated: 2026-04-29
> Scope: 2026-06-15 베타 런칭까지의 **필수** 작업만. nice-to-have는 §B로 분리.

## A. Critical Path (런칭 차단 작업)

### 1. PRD v2 업데이트 (P0, 즉시)
- [ ] Supabase → VPS-hosted Postgres 반영 (§7)
- [ ] Auth.js / Drizzle ORM / Cloudflare R2 또는 로컬디스크 / pg_dump 백업 추가
- [ ] §15 "다음 단계" 갱신 (인프라 가이드 추가)
- [ ] §10 "개인정보 저장 위치" 자체 호스팅 책임 명시

### 2. AI 팩트체크 파이프라인 설계서 (P0, 다음 작업)
- [ ] `docs/ai-pipeline.md` 작성
- 핵심 차별점 + 법적 리스크 최대 영역 → 다른 문서의 anchor
- 포함: 시스템 프롬프트(3개), RAG 구조, 비용 통제, 환각 방지, 어뷰징 탐지, 판정 evaluator

### 3. 데이터 모델 상세 (P0)
- [ ] `docs/data-model.md` 작성
- 전체 ERD, 컬럼 타입, 인덱스, FK, 마이그레이션 순서, RLS 정책, JWT 클레임 매핑
- AI 파이프라인 설계 후 작성 (벡터 테이블 구조가 §2에 의존)

### 4. 인프라 & 배포 가이드 (P0)
- [ ] `docs/infrastructure.md` 작성
- VPS 선정 기준, Ubuntu LTS 셋업, Postgres 17 + pgvector, Nginx 리버스 프록시
- pg_dump 일일 백업 → Backblaze B2, fail2ban, ufw, monit/uptime-kuma
- 배포: Next.js standalone build + systemd 서비스, GitHub Actions → VPS rsync

### 5. 프로젝트 부트스트랩 (P0)
- [ ] Next.js 16 (App Router) 초기화
- [ ] Drizzle ORM + `pg` 연결 + 첫 마이그레이션
- [ ] Auth.js (NextAuth v5) 카카오 + Google OAuth
- [ ] 기본 레이아웃, 다크모드, ESLint + Prettier
- [ ] VPS 첫 배포 검증

### 6. 핵심 화면 구현 — Sprint 1 산출물
- [ ] 랜딩 페이지 + 로그인 흐름
- [ ] 로드맵 페이지 (readonly, 시드 데이터로)
- [ ] 분기별 이행률 대시보드 첫 버전
- [ ] 운영자 시드 입력 도구 (CMS 자작 또는 직접 SQL)

### 7. AI 팩트체크 구현 — Sprint 2
- [ ] 패치노트 RAG 인덱싱 (수동 시드)
- [ ] 클레임 제출 폼 + 처리 큐
- [ ] Claude API 호출 + 결과 저장
- [ ] 결과 페이지 + 출처 표시
- [ ] 이의제기/투표

### 8. 패치 제안 + 커뮤니티 — Sprint 3
- [ ] 제안 CRUD + 가중 투표
- [ ] 댓글 (단일 레벨)
- [ ] 캐릭터 검증 (넥슨 오픈API + 메모 코드 매칭)
- [ ] 검색 (Postgres FTS + mecab-ko)
- [ ] Discord 웹훅

### 9. 법무 컴플라이언스 (P0, 런칭 1~2주 전)
- [ ] `docs/legal-checklist.md` — 변호사 1회 자문 전 정리
- [ ] 이용약관 작성
- [ ] 개인정보처리방침 작성
- [ ] 커뮤니티 가이드라인
- [ ] 디스클레이머(비공식 팬사이트 명시) 푸터·중요 페이지 노출
- [ ] 14세 미만 가입 차단 로직

### 10. 베타 런칭 체크리스트 (P0)
- [ ] `docs/launch-checklist.md`
- 모니터링 대시보드 동작 확인 (uptime, 에러율, AI 호출 비용)
- 백업 복구 리허설 1회
- 50~100명 초대 명단 + 초대 코드 발급
- 첫 주 운영자 응답 SLA 설정 (어뷰징·법적 신고 24h)

---

## B. Nice-to-have (런칭 후 1~3개월)

- [ ] 월간 보고서 PDF 자동 생성 (Typst, 한국어)
- [ ] 다국어 UI i18n (P3, 외국인 유저 확장용 — 영문 요약 PDF 아님)
- [ ] Discord 봇 (단순 웹훅 → 양방향)
- [ ] 알림 시스템 (이메일 + 인앱)
- [ ] PWA 설정
- [ ] API 공개 (READ 한정)
- [ ] 프리미엄 티어 결제 (사업자등록 후)

---

## C. Out of Scope (의도적 제외, PRD §1.3 재확인)

- 게임 내 거래/마켓플레이스
- 실시간 채팅
- 모바일 네이티브 앱
- 공략/팁 wiki
- 패치노트 미러
- 길드 관리

---

## 우선순위 체계

| 라벨 | 의미 |
|---|---|
| **P0** | 런칭 차단 — 빠지면 베타 못 엶 |
| **P1** | 런칭 직후 필수 — 첫 1개월 내 처리 |
| **P2** | 3개월 내 |
| **P3** | 추후 |

현재 모든 A섹션이 P0. B섹션은 P1~P2 혼재.
