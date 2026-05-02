"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { completeProfile, signInWithGoogle, signOutUser } from "./actions";
import type { PublicProfile } from "../lib/auth-store";
import type { CommunityData, CommunityRow } from "../lib/community-data";

type IssueType = "answer" | "proposal" | "claim" | "promise";
type DetailTab = "source" | "answer" | "evidence" | "result";

type Issue = {
  key: string;
  type: IssueType;
  category: string;
  question: string;
  answerLabel: string;
  labels: string[];
  titleFull: string;
  answerFull: string;
  source: string;
  row?: CommunityRow;
};

type PendingVote = {
  key: string;
  choice: string;
  title: string;
};

type ResultBar = {
  label: string;
  value: number;
};

type LastVoteResult = {
  issue: Issue;
  choice: string;
  bars: ResultBar[];
};

type LocalProposal = {
  id: string;
  title: string;
  category: string;
  body: string;
  createdAt: string;
};

type ArchiveRecord = {
  grade: string;
  verdict: string;
  tone: "true" | "partial" | "wait";
  title: string;
  record: string;
  evidence: string;
  source: string;
  row?: CommunityRow;
};

const requestTabs = ["2025년 밀레시안 개선 희망안", "간담회 현장 요청 리스트", "추가 건의&문의 답변"];
const issueFilters: Array<[IssueType | "all", string]> = [
  ["all", "전체"],
  ["answer", "운영 답변"],
  ["proposal", "패치 제안"],
  ["claim", "미확인 주장"],
  ["promise", "운영 약속"],
];
const satisfactionLabels = ["만족", "보통", "불만족"];
const proposalLabels = ["올리기", "다듬기", "낮은 관심"];
const claimLabels = ["검증 요청", "근거 있음", "관심 낮음"];
const trackingLabels = ["우선 확인", "나중에 보기", "낮은 우선"];
const fmt = new Intl.NumberFormat("ko-KR");
const PENDING_VOTE_KEY = "erinplaza.pendingVote";
const LOCAL_PROPOSALS_KEY = "erinplaza.localProposals";

const statusDefs = {
  dated: { label: "일정 확정", color: "green" },
  planned: { label: "진행/예정", color: "blue" },
  open: { label: "일정 미정", color: "amber" },
  held: { label: "보류", color: "red" },
  other: { label: "기타", color: "violet" },
} as const;

const factClaims = [
  {
    claim: "브리 레흐 시간 제한 삭제 보류는 완료 처리로 닫을 수 없다",
    term: "브리 레흐 시간 제한 삭제",
    origin: "익명 유저 주장",
    angle: "보류 상태를 완료로 해석할 수 있는지가 쟁점입니다.",
  },
  {
    claim: "서버 통합 매칭은 취소가 아니라 다시 일정이 잡힌 진행 항목이다",
    term: "서버 통합 매칭",
    origin: "운영진 입장 요약",
    angle: "지연과 취소를 구분해야 하는 주장입니다.",
  },
  {
    claim: "전투 분석기는 파티 공개 딜미터기가 아니라 개인 확인 도구에 가깝다",
    term: "전투 분석기",
    origin: "익명 유저 주장",
    angle: "공개 범위와 파티 노출 여부가 논쟁입니다.",
  },
  {
    claim: "수리비 개선은 던전 보상 조정만으로 끝난 사안이 아니다",
    term: "수리비",
    origin: "익명 유저 주장",
    angle: "보상 강화와 수리비 구조 개선을 같은 완료로 볼 수 있는지가 핵심입니다.",
  },
  {
    claim: "세공 개편은 확정 로드맵보다 검토 단계에 가깝다",
    term: "세공 개편",
    origin: "커뮤니티 주장",
    angle: "공식 문장이 일정 확정인지, 방향 안내인지 확인해야 합니다.",
  },
];

const archiveSeeds = [
  {
    term: "라이트닝 로드",
    grade: "1급 사실",
    verdict: "공식 답변 확인",
    tone: "true" as const,
    title: "라이트닝 로드 벽 판정 오류는 공식 답변에서 수정 반영으로 기록됐다",
    record: "공식 답변은 벽과 겹칠 때 범위 판정 오류가 있었고 8월 12일 변경점으로 수정 반영했다고 남아 있습니다.",
  },
  {
    term: "정령이 깃든 캠프파이어",
    grade: "1급 사실",
    verdict: "공식 답변 확인",
    tone: "true" as const,
    title: "모닥불 정령 독점과 획득 상태 문제는 공식 답변에서 개선 적용으로 기록됐다",
    record: "공식 답변은 독점 구조와 획득 가능 상태를 알 수 없던 문제를 인식했고 8월 5일 변경점으로 개선을 적용했다고 남아 있습니다.",
  },
  {
    term: "에르그 부여/이전",
    grade: "2급 사실",
    verdict: "수정 약속 확인",
    tone: "partial" as const,
    title: "에르그 부여/이전 시 전용화 일시 해제 유지 수정은 공식 답변에 남아 있다",
    record: "공식 답변은 전용화 일시 해제 상태가 유지되도록 수정하겠다고 답변했습니다. 실제 적용 여부는 후속 패치 근거가 더 필요합니다.",
  },
];

function normalize(value: unknown) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function truncate(value: unknown, length = 120) {
  const text = normalize(value);
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

function rowsFor(data: CommunityData, tab: string) {
  return data.tabs[tab] ?? [];
}

function numberedRows(data: CommunityData, tab: string) {
  return rowsFor(data, tab).filter((row) => normalize(row.no));
}

function connectRows(data: CommunityData) {
  return numberedRows(data, "마비노기 커넥트 약속 이행 현황");
}

function requestRows(data: CommunityData) {
  return requestTabs.flatMap((tab) => numberedRows(data, tab).map((row) => ({ ...row, sourceTab: tab })));
}

function rowSource(row: CommunityRow) {
  return normalize(row.sourceTab || row._tab || "마비노기 커넥트 약속 이행 현황");
}

function classifyStatus(row?: CommunityRow) {
  if (!row) return "open" as keyof typeof statusDefs;
  const status = normalize(row.status);
  const content = normalize(row.content);
  if (/보류|유지 결정|진행하지 않기로 결정/.test(status) || /보류/.test(content)) return "held";
  if (!status || status === "-" || status === "미정") return "open";
  if (/\d{1,2}월\s*\d{1,2}일/.test(status)) return "dated";
  if (/상시|검토|논의|진행|예정|준비|상반기|하반기|겨울|내년|월 중|방송|설문|테스트 서버|정식 서버/.test(status)) return "planned";
  return "other";
}

function statusCounts(rows: CommunityRow[]) {
  return rows.reduce(
    (acc, row) => {
      acc[classifyStatus(row)] += 1;
      return acc;
    },
    { dated: 0, planned: 0, open: 0, held: 0, other: 0 },
  );
}

function splitOfficialAnswer(row: CommunityRow) {
  const raw = String(row.content ?? "");
  const parts = raw.split(/\n?답변\s*[:\t]?\s*/);
  return {
    question: normalize(row.schedule || parts[0] || row.content),
    answer: normalize(parts.length > 1 ? parts.slice(1).join(" ") : row.status || row.content),
  };
}

function isRequest(row: CommunityRow) {
  return requestTabs.includes(rowSource(row));
}

function hasOfficialAnswer(row: CommunityRow) {
  return normalize(row.status) === "답변" || /\n?답변\s*[:\t]?\s*/.test(String(row.content ?? ""));
}

function issueTypeForRow(row: CommunityRow): IssueType {
  if (isRequest(row)) return hasOfficialAnswer(row) ? "answer" : "proposal";
  return "promise";
}

function pollMode(row: CommunityRow) {
  const type = issueTypeForRow(row);
  const status = normalize(row.status);
  if (type === "answer") {
    return { category: "답변 만족도", question: "이 답변이 만족스럽나요?", answerLabel: "운영진 답변", labels: satisfactionLabels };
  }
  if (type === "proposal") {
    return { category: "패치 제안", question: "이 제안을 보고서 후보로 올릴까요?", answerLabel: "제안 내용", labels: proposalLabels };
  }
  if (!status || status === "-" || status === "미정") {
    return { category: "확인 우선순위", question: "이 약속을 우선 확인 대상으로 둘까요?", answerLabel: "공식 기록", labels: trackingLabels };
  }
  return { category: "진행 만족도", question: "이 일정과 진행상태가 만족스럽나요?", answerLabel: "로드맵 상태", labels: satisfactionLabels };
}

function voteKeyForRow(row: CommunityRow) {
  return `vote-${rowSource(row)}-${normalize(row.no) || normalize(row.content).slice(0, 24)}`;
}

function buildIssues(data: CommunityData): Issue[] {
  const rows = [...connectRows(data), ...requestRows(data)].filter((row) => normalize(row.no) && normalize(row.content || row.schedule));
  const seen = new Set<string>();
  const issues = rows.map((row) => {
    const qa = splitOfficialAnswer(row);
    const mode = pollMode(row);
    return {
      key: voteKeyForRow(row),
      row,
      type: issueTypeForRow(row),
      source: rowSource(row),
      titleFull: qa.question,
      answerFull: qa.answer,
      ...mode,
    };
  });

  const officialRows = [...connectRows(data), ...requestRows(data)];
  const claims: Issue[] = factClaims.map((claim) => {
    const row = officialRows.find((item) => normalize(item.content).includes(claim.term) || normalize(item.schedule).includes(claim.term));
    return {
      key: `claim-${claim.claim.toLowerCase()}`,
      type: "claim",
      category: "미확인 주장",
      question: "검증이 필요한 주장인가요?",
      answerLabel: "근거 후보",
      labels: claimLabels,
      titleFull: claim.claim,
      answerFull: row ? normalize(row.content) : claim.angle,
      source: claim.origin,
      row,
    };
  });

  return [...issues, ...claims].filter((issue) => {
    if (seen.has(issue.key)) return false;
    seen.add(issue.key);
    return true;
  });
}

function buildArchiveRecords(data: CommunityData): ArchiveRecord[] {
  const rows = Object.values(data.tabs).flat();
  return archiveSeeds.map((seed) => {
    const row = rows.find((item) => normalize(item.content).includes(seed.term) || normalize(item.schedule).includes(seed.term));
    return {
      ...seed,
      row,
      evidence: row ? normalize(row.content) : "현재 수집 데이터에서 대응 행을 찾지 못했습니다.",
      source: row ? `${rowSource(row)}${normalize(row.no) ? ` #${row.no}` : ""}` : "수집 대기",
    };
  });
}

function statusPercent(value: number, total: number) {
  if (!total) return 0;
  return Math.round((value / total) * 100);
}

function hashText(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function resultBars(issue: Issue, choice: string): ResultBar[] {
  const weights = issue.labels.map((label, index) => {
    const seed = hashText(`${issue.key}:${label}:${index}`);
    return 16 + (seed % 22) + (label === choice ? 34 : 0);
  });
  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  return issue.labels.map((label, index) => ({
    label,
    value: Math.max(7, Math.round((weights[index] / total) * 100)),
  }));
}

function nextIssue(items: Issue[], currentKey: string | null) {
  const pool = items.filter((item) => item.key !== currentKey);
  const source = pool.length ? pool : items;
  return source[Math.floor(Math.random() * source.length)]?.key ?? null;
}

function useStoredVotes() {
  const [votes, setVotes] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      setVotes(JSON.parse(localStorage.getItem("erinplaza.votes") || "{}") as Record<string, string>);
    } catch {
      setVotes({});
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    localStorage.setItem("erinplaza.votes", JSON.stringify(votes));
  }, [ready, votes]);

  return [votes, setVotes] as const;
}

export default function ErinPlazaClient({
  data,
  initialProfile,
  needsProfile,
  accountLabel,
}: {
  data: CommunityData;
  initialProfile: PublicProfile | null;
  needsProfile: boolean;
  accountLabel: string | null;
}) {
  const router = useRouter();
  const collectedIssues = useMemo(() => buildIssues(data), [data]);
  const [profile, setProfile] = useState(initialProfile);
  const [filter, setFilter] = useState<IssueType | "all">("all");
  const [exploreFilter, setExploreFilter] = useState<IssueType | "all">("all");
  const [query, setQuery] = useState("");
  const [exploreKey, setExploreKey] = useState<string | null>(null);
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [selectedIssueKey, setSelectedIssueKey] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("source");
  const [authStep, setAuthStep] = useState<"closed" | "start" | "profile">("closed");
  const [pendingVote, setPendingVote] = useState<PendingVote | null>(null);
  const [nickname, setNickname] = useState("밀레시안_토론자");
  const [world, setWorld] = useState("류트");
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const [proposalOpen, setProposalOpen] = useState(false);
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalCategory, setProposalCategory] = useState("시스템");
  const [proposalBody, setProposalBody] = useState("");
  const [proposalMessage, setProposalMessage] = useState("");
  const [localProposals, setLocalProposals] = useState<LocalProposal[]>([]);
  const [proposalsReady, setProposalsReady] = useState(false);
  const [votes, setVotes] = useStoredVotes();
  const [lastVote, setLastVote] = useState<LastVoteResult | null>(null);
  const [isPending, startTransition] = useTransition();

  const localProposalIssues = useMemo<Issue[]>(
    () =>
      localProposals.map((proposal) => ({
        key: proposal.id,
        type: "proposal",
        category: "패치 제안",
        question: "이 제안을 보고서 후보로 올릴까요?",
        answerLabel: "제안 내용",
        labels: proposalLabels,
        titleFull: proposal.title,
        answerFull: proposal.body,
        source: `내 제안 · ${proposal.category}`,
      })),
    [localProposals],
  );
  const issues = useMemo(() => [...localProposalIssues, ...collectedIssues], [collectedIssues, localProposalIssues]);

  const visibleIssues = useMemo(() => {
    const base = filter === "all" ? issues : issues.filter((issue) => issue.type === filter);
    return profile ? base.filter((issue) => !votes[issue.key]) : base;
  }, [filter, issues, profile, votes]);

  const currentIssue = visibleIssues.find((issue) => issue.key === currentKey) ?? visibleIssues[0] ?? null;
  const selectedIssue = issues.find((issue) => issue.key === selectedIssueKey) ?? null;
  const connect = useMemo(() => connectRows(data), [data]);
  const counts = useMemo(() => statusCounts(connect), [connect]);
  const archiveRecords = useMemo(() => buildArchiveRecords(data), [data]);
  const completionRate = statusPercent(counts.dated, connect.length);
  const claimIssues = useMemo(() => issues.filter((issue) => issue.type === "claim").slice(0, 4), [issues]);
  const openRoadmap = useMemo(() => connect.filter((row) => classifyStatus(row) === "open").slice(0, 5), [connect]);
  const exploreIssues = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return issues.filter((issue) => {
      if (exploreFilter !== "all" && issue.type !== exploreFilter) return false;
      if (!needle) return true;
      return `${issue.titleFull} ${issue.answerFull} ${issue.source}`.toLowerCase().includes(needle);
    });
  }, [exploreFilter, issues, query]);
  const exploreIssue = exploreIssues.find((issue) => issue.key === exploreKey) ?? exploreIssues[0] ?? null;

  useEffect(() => {
    if (!currentKey && visibleIssues.length) setCurrentKey(nextIssue(visibleIssues, null));
  }, [currentKey, visibleIssues]);

  useEffect(() => {
    if (!exploreIssues.length) {
      if (exploreKey) setExploreKey(null);
      return;
    }
    if (!exploreKey || !exploreIssues.some((issue) => issue.key === exploreKey)) {
      setExploreKey(nextIssue(exploreIssues, null));
    }
  }, [exploreIssues, exploreKey]);

  useEffect(() => {
    setProfile(initialProfile);
  }, [initialProfile]);

  useEffect(() => {
    if (needsProfile && !profile) setAuthStep("profile");
  }, [needsProfile, profile]);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(PENDING_VOTE_KEY);
      if (stored) setPendingVote(JSON.parse(stored) as PendingVote);
    } catch {
      localStorage.removeItem(PENDING_VOTE_KEY);
    }
  }, []);

  useEffect(() => {
    try {
      setLocalProposals(JSON.parse(localStorage.getItem(LOCAL_PROPOSALS_KEY) || "[]") as LocalProposal[]);
    } catch {
      setLocalProposals([]);
    }
    setProposalsReady(true);
  }, []);

  useEffect(() => {
    if (!proposalsReady) return;
    localStorage.setItem(LOCAL_PROPOSALS_KEY, JSON.stringify(localProposals));
  }, [localProposals, proposalsReady]);

  useEffect(() => {
    if (!profile || !pendingVote) return;
    const votedIssue = issues.find((issue) => issue.key === pendingVote.key);
    if (votedIssue) setLastVote({ issue: votedIssue, choice: pendingVote.choice, bars: resultBars(votedIssue, pendingVote.choice) });
    setVotes((current) => ({ ...current, [pendingVote.key]: current[pendingVote.key] ?? pendingVote.choice }));
    setCurrentKey(nextIssue(visibleIssues, pendingVote.key));
    localStorage.removeItem(PENDING_VOTE_KEY);
    setPendingVote(null);
  }, [issues, pendingVote, profile, setVotes, visibleIssues]);

  function applyVote(key: string, choice: string) {
    const votedIssue = issues.find((issue) => issue.key === key);
    if (votedIssue) setLastVote({ issue: votedIssue, choice, bars: resultBars(votedIssue, choice) });
    setVotes((current) => ({ ...current, [key]: choice }));
    setCurrentKey(nextIssue(visibleIssues, key));
  }

  function requestVote(issue: Issue, choice: string) {
    if (!profile) {
      const nextPending = { key: issue.key, choice, title: issue.titleFull };
      setPendingVote(nextPending);
      localStorage.setItem(PENDING_VOTE_KEY, JSON.stringify(nextPending));
      setAuthStep("start");
      return;
    }
    applyVote(issue.key, choice);
  }

  function clearPendingVote() {
    localStorage.removeItem(PENDING_VOTE_KEY);
    setPendingVote(null);
  }

  function closeAuthDialog() {
    if (authStep === "start" && pendingVote) clearPendingVote();
    setAuthStep("closed");
  }

  function openProposalComposer() {
    if (!profile) {
      setAuthStep("start");
      return;
    }
    setProposalMessage("");
    setProposalOpen(true);
  }

  function submitProposal() {
    const title = proposalTitle.trim();
    const body = proposalBody.trim();
    if (title.length < 6) {
      setProposalMessage("제목은 6자 이상 입력하세요.");
      return;
    }
    if (body.length < 20) {
      setProposalMessage("근거와 기대 효과를 20자 이상 적어주세요.");
      return;
    }
    setLocalProposals((current) => [
      {
        id: `proposal-${Date.now()}`,
        title,
        category: proposalCategory,
        body,
        createdAt: new Date().toISOString(),
      },
      ...current,
    ]);
    setProposalTitle("");
    setProposalBody("");
    setProposalMessage("");
    setProposalOpen(false);
  }

  function handleProfileComplete() {
    setAuthMessage("");
    startTransition(async () => {
      const result = await completeProfile({ nickname, world, rulesAccepted });
      if (!result.ok) {
        setAuthMessage(result.message);
        return;
      }
      setProfile(result.profile);
      setAuthStep("closed");
      if (pendingVote) {
        applyVote(pendingVote.key, pendingVote.choice);
        setPendingVote(null);
      }
      router.refresh();
    });
  }

  return (
    <div className="page">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="에린광장 홈">
          <span className="brand-mark">에</span>
          <span>
            에린광장<small>검증 · 응답 · 이행현황</small>
          </span>
        </a>
        <nav className="topnav" aria-label="주요 화면">
          <a href="#top">오늘</a>
          <a href="#explore">탐색</a>
          <a href="#archive">보관소</a>
          <a href="#roadmap">이행현황</a>
          <a href="#trust">지표</a>
        </nav>
        <div className="auth-slot">
          {profile ? (
            <div className="profile-pill">
              <span className="avatar">{profile.nickname.slice(0, 1)}</span>
              <span>{profile.nickname}</span>
              <form action={signOutUser}>
                <button type="submit">로그아웃</button>
              </form>
            </div>
          ) : (
            <button className="auth-button" type="button" onClick={() => setAuthStep("start")}>
              <span>G</span> Google 로그인
            </button>
          )}
        </div>
      </header>

      <main>
        <section className="workbench" id="top">
          <aside className="last-vote-panel" aria-label="직전 투표 결과">
            <div className="last-vote-title">
              <p className="eyebrow">에린광장</p>
              <h1>오늘의 안건</h1>
            </div>
            {lastVote ? (
              <LastVoteCard
                result={lastVote}
                onEvidence={() => {
                  setSelectedIssueKey(lastVote.issue.key);
                  setDetailTab("result");
                }}
              />
            ) : (
              <div className="last-vote-empty">
                <strong>직전 결과 없음</strong>
                <span>대기 중</span>
              </div>
            )}
          </aside>

          <section className="today-panel" aria-label="오늘의 안건">
            <div className="panel-titlebar">
              <div>
                <p className="section-kicker">안건 카드</p>
                <h2>{profile ? "내가 아직 보지 않은 안건" : "오늘의 공개 안건"}</h2>
              </div>
              <button className="button secondary" type="button" onClick={() => currentIssue && setCurrentKey(nextIssue(visibleIssues, currentIssue.key))}>
                스킵
              </button>
            </div>
            <div className="issue-filter" aria-label="안건 유형">
              {issueFilters.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="queue-state" aria-label="응답 상태">
              <span>
                표시<strong>{currentIssue ? "1건" : "없음"}</strong>
              </span>
              <span>
                후보<strong>{fmt.format(visibleIssues.length)}</strong>
              </span>
              <span>
                저장<strong>{profile ? `${fmt.format(Object.keys(votes).length)}건` : "로그인 후"}</strong>
              </span>
            </div>
            <div className="today-body">
              {currentIssue ? (
                <PollCard
                  issue={currentIssue}
                  votes={votes}
                  onVote={requestVote}
                  onNext={() => setCurrentKey(nextIssue(visibleIssues, currentIssue.key))}
                  onEvidence={() => {
                    setSelectedIssueKey(currentIssue.key);
                    setDetailTab("evidence");
                  }}
                />
              ) : (
                <EmptyCard signedIn={Boolean(profile)} />
              )}
            </div>
          </section>

          <aside className="insight-rail" aria-label="광장 현황">
            <section className="rail-block">
              <div className="rail-head">
                <span>이행률</span>
                <strong>{completionRate}%</strong>
              </div>
              <StatusBars counts={counts} total={connect.length} />
            </section>
            <section className="rail-block">
              <div className="rail-head">
                <span>확인 대기</span>
                <strong>{claimIssues.length}</strong>
              </div>
              <div className="compact-list">
                {claimIssues.map((issue) => (
                  <button key={issue.key} type="button" onClick={() => {
                    setSelectedIssueKey(issue.key);
                    setDetailTab("evidence");
                  }}>
                    <span>{issue.source}</span>
                    <strong>{truncate(issue.titleFull, 64)}</strong>
                  </button>
                ))}
              </div>
            </section>
          </aside>
        </section>

        <section className="section issue-lab" id="explore">
          <div className="section-head">
            <div>
              <p className="section-kicker">탐색</p>
              <h2>안건 탐색</h2>
            </div>
            <button className="button primary" type="button" onClick={openProposalComposer}>
              안건 올리기
            </button>
          </div>
          <div className="toolbar">
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="브리 레흐, 수리비, 전투 분석기, 세공..." />
            <div className="filter-group">
              {issueFilters.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={exploreFilter === key} onClick={() => setExploreFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="issue-count">
            <span>큐 후보</span>
            <strong>{fmt.format(exploreIssues.length)} / {fmt.format(issues.length)}</strong>
          </div>
          <div className="single-issue-shell">
            <div className="single-issue-card">
              {exploreIssue ? (
                <PollCard
                  issue={exploreIssue}
                  votes={votes}
                  onVote={requestVote}
                  onNext={() => setExploreKey(nextIssue(exploreIssues, exploreIssue.key))}
                  onEvidence={() => {
                    setSelectedIssueKey(exploreIssue.key);
                    setDetailTab("source");
                  }}
                />
              ) : (
                <EmptyCard signedIn={Boolean(profile)} />
              )}
            </div>
          </div>
        </section>

        <section className="section archive" id="archive">
          <div className="section-head">
            <div>
              <p className="section-kicker">보관</p>
              <h2>판정 보관소</h2>
            </div>
          </div>
          <div className="archive-layout">
            <div className="archive-list">
              {archiveRecords.map((record) => (
                <ArchiveCard key={record.title} record={record} />
              ))}
            </div>
            <aside className="claim-board">
              <div className="rail-head">
                <span>미확인 주장</span>
                <strong>{factClaims.length}</strong>
              </div>
              {factClaims.map((claim) => (
                <article key={claim.claim}>
                  <span>{claim.origin}</span>
                  <strong>{claim.claim}</strong>
                  <p>{claim.angle}</p>
                </article>
              ))}
            </aside>
          </div>
        </section>

        <section className="section roadmap-section" id="roadmap">
          <div className="section-head">
            <div>
              <p className="section-kicker">이행</p>
              <h2>약속 이행 현황</h2>
            </div>
          </div>
          <div className="roadmap-layout">
            <div className="roadmap-score">
              <strong>{completionRate}%</strong>
              <span>일정 확정</span>
              <StatusBars counts={counts} total={connect.length} />
            </div>
            <div className="roadmap-open">
              <h3>확인 우선 후보</h3>
              {openRoadmap.map((row) => (
                <button key={`${row.no}-${row.content}`} type="button" onClick={() => {
                  const issue = issues.find((item) => item.row === row);
                  if (issue) {
                    setSelectedIssueKey(issue.key);
                    setDetailTab("source");
                  }
                }}>
                  <span>#{row.no}</span>
                  <strong>{truncate(row.content, 92)}</strong>
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="section trust" id="trust">
          <div className="section-head">
            <div>
              <p className="section-kicker">지표</p>
              <h2>광장 체감 지표</h2>
            </div>
          </div>
          <div className="trust-layout">
            <div className="index-chart" aria-label="목업 지표 차트">
              <div className="chart-head">
                <span>월간 지표</span>
                <strong>6.1 / 10</strong>
              </div>
              <svg viewBox="0 0 760 280" role="img" aria-label="운영 신뢰도, 유저 만족도, 패치 기대감, 소통 명확도 추세">
                <polyline className="line green" points="20,190 160,176 300,168 440,150 580,132 740,118" />
                <polyline className="line blue" points="20,164 160,158 300,146 440,142 580,122 740,104" />
                <polyline className="line amber" points="20,146 160,138 300,120 440,112 580,96 740,82" />
                <polyline className="line red" points="20,210 160,202 300,196 440,186 580,176 740,160" />
              </svg>
            </div>
            <div className="score-grid">
              <Score label="운영 신뢰도" value="5.8" />
              <Score label="유저 만족도" value="6.2" />
              <Score label="패치 기대감" value="6.8" />
              <Score label="소통 명확도" value="5.4" />
            </div>
          </div>
        </section>
      </main>

      {selectedIssue ? (
        <DetailModal
          issue={selectedIssue}
          tab={detailTab}
          setTab={setDetailTab}
          selected={votes[selectedIssue.key] || "미응답"}
          onClose={() => setSelectedIssueKey(null)}
          onVote={requestVote}
          votes={votes}
        />
      ) : null}

      {proposalOpen ? (
        <div className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="proposal-title">
          <button className="modal-backdrop" type="button" aria-label="닫기" onClick={() => setProposalOpen(false)} />
          <section className="auth-dialog proposal-dialog">
            <div className="auth-head">
              <div>
                <h2 id="proposal-title">안건 올리기</h2>
                <p>토론할 문제와 근거를 짧게 남깁니다.</p>
              </div>
              <button type="button" onClick={() => setProposalOpen(false)}>
                닫기
              </button>
            </div>
            <div className="auth-body form">
              <label>
                <span>제목</span>
                <input value={proposalTitle} onChange={(event) => setProposalTitle(event.target.value)} placeholder="예: 수리비 구조 개선 우선순위 조정" />
              </label>
              <label>
                <span>분류</span>
                <select value={proposalCategory} onChange={(event) => setProposalCategory(event.target.value)}>
                  <option>시스템</option>
                  <option>경제</option>
                  <option>콘텐츠</option>
                  <option>운영</option>
                  <option>UX</option>
                </select>
              </label>
              <label>
                <span>근거와 기대 효과</span>
                <textarea value={proposalBody} onChange={(event) => setProposalBody(event.target.value)} placeholder="왜 필요한지, 어떤 유저에게 영향을 주는지 적어주세요." />
              </label>
              {proposalMessage ? <p className="form-error">{proposalMessage}</p> : null}
              <button className="button primary" type="button" onClick={submitProposal}>
                등록
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {authStep !== "closed" ? (
        <div className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
          <button className="modal-backdrop" type="button" aria-label="닫기" onClick={closeAuthDialog} />
          <section className="auth-dialog">
            <div className="auth-head">
              <div>
                <h2 id="auth-title">{authStep === "profile" ? "회원가입 완료" : pendingVote ? "응답을 저장할까요?" : "에린광장 로그인"}</h2>
                <p>{authStep === "profile" ? "광장에서 사용할 닉네임과 서버를 저장합니다." : "Google 계정으로 내 응답과 제안을 저장합니다."}</p>
              </div>
              <button type="button" onClick={closeAuthDialog}>
                닫기
              </button>
            </div>
            {authStep === "start" ? (
              <div className="auth-body">
                <form action={signInWithGoogle}>
                  <button className="google-button" type="submit">
                    <span>G</span> Google로 계속
                  </button>
                </form>
                <ul>
                  <li>가입된 Google 계정이면 닉네임을 다시 묻지 않습니다.</li>
                  <li>로그인 후에는 내가 아직 답하지 않은 안건부터 이어집니다.</li>
                  <li>방금 누른 반응은 로그인 완료 후 자동으로 저장됩니다.</li>
                </ul>
              </div>
            ) : (
              <div className="auth-body form">
                <div className="linked-account">
                  <strong>Google 계정 확인됨</strong>
                  <span>{accountLabel ?? "Google 계정 연결됨"}</span>
                </div>
                <label>
                  <span>광장 닉네임</span>
                  <input value={nickname} maxLength={18} onChange={(event) => setNickname(event.target.value)} />
                </label>
                <label>
                  <span>대표 서버</span>
                  <select value={world} onChange={(event) => setWorld(event.target.value)}>
                    <option>류트</option>
                    <option>만돌린</option>
                    <option>하프</option>
                    <option>울프</option>
                  </select>
                </label>
                <label className="check-field">
                  <input type="checkbox" checked={rulesAccepted} onChange={(event) => setRulesAccepted(event.target.checked)} />
                  <span>출처 기반 토론, 개인 비방 금지, 중복 안건 정리 원칙에 동의합니다.</span>
                </label>
                {authMessage ? <p className="form-error">{authMessage}</p> : null}
                <button className="button primary" type="button" onClick={handleProfileComplete} disabled={isPending}>
                  시작하기
                </button>
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}

function Score({ label, value }: { label: string; value: string }) {
  return (
    <article>
      <span>{label}</span>
      <strong>{value}</strong>
      <em>수집 전 표본</em>
    </article>
  );
}

function StatusBars({ counts, total }: { counts: Record<keyof typeof statusDefs, number>; total: number }) {
  return (
    <div className="status-bars">
      {(["dated", "planned", "open", "held"] as const).map((key) => (
        <div className="status-bar" key={key}>
          <div>
            <span>{statusDefs[key].label}</span>
            <strong>{fmt.format(counts[key])}</strong>
          </div>
          <i>
            <b style={{ width: `${statusPercent(counts[key], total)}%` }} />
          </i>
        </div>
      ))}
    </div>
  );
}

function ArchiveCard({ record }: { record: ArchiveRecord }) {
  return (
    <article className="archive-card">
      <div className="archive-card-head">
        <span className="archive-grade">{record.grade}</span>
        <span className={`verdict-pill ${record.tone}`}>{record.verdict}</span>
      </div>
      <h3>{record.title}</h3>
      <p>{record.record}</p>
      <div className="evidence-box">
        <strong>{record.source}</strong>
        <ExpandableCopy text={record.evidence} limit={180} />
      </div>
    </article>
  );
}

function ExpandableCopy({ text, limit }: { text: string; limit: number }) {
  const clean = normalize(text || "데이터가 없습니다.");
  if (clean.length <= limit) return <span>{clean}</span>;
  return (
    <details className="expandable-copy">
      <summary>{truncate(clean, limit)}</summary>
      <p>{clean}</p>
    </details>
  );
}

function EmptyCard({ signedIn }: { signedIn: boolean }) {
  return (
    <article className="poll-card">
      <h3>{signedIn ? "응답할 카드가 없습니다" : "표시할 공개 안건이 없습니다"}</h3>
      <p>{signedIn ? "모든 후보에 응답했습니다." : "다른 유형을 선택해보세요."}</p>
    </article>
  );
}

function LastVoteCard({ result, onEvidence }: { result: LastVoteResult; onEvidence: () => void }) {
  return (
    <article className="last-result-card">
      <div className="result-mini-meta">
        <span>{result.issue.category}</span>
        <span>내 선택 {result.choice}</span>
      </div>
      <h2>{truncate(result.issue.titleFull, 118)}</h2>
      <div className="mini-bars" aria-label="투표 결과">
        {result.bars.map((bar) => (
          <div className="mini-bar" key={bar.label}>
            <div>
              <span>{bar.label}</span>
              <strong>{bar.value}%</strong>
            </div>
            <i>
              <b style={{ width: `${bar.value}%` }} />
            </i>
          </div>
        ))}
      </div>
      <button type="button" onClick={onEvidence}>
        결과 보기
      </button>
    </article>
  );
}

function PollCard({
  issue,
  votes,
  onVote,
  onNext,
  onEvidence,
}: {
  issue: Issue;
  votes: Record<string, string>;
  onVote: (issue: Issue, choice: string) => void;
  onNext: () => void;
  onEvidence: () => void;
}) {
  const status = statusDefs[classifyStatus(issue.row)];
  return (
    <article className="poll-card">
      <div className="poll-meta">
        <span className="tag cyan">{issue.category}</span>
        <span className={`tag ${status.color}`}>{status.label}</span>
        <span>{issue.row ? `#${issue.row.no}` : "AI 수집 후보"}</span>
      </div>
      <h3>{issue.question}</h3>
      <div className="subject-box">
        <strong>안건</strong>
        <ExpandableCopy text={issue.titleFull} limit={220} />
      </div>
      <div className="answer-box">
        <strong>{issue.answerLabel}</strong>
        <ExpandableCopy text={issue.answerFull || "답변 데이터가 없습니다."} limit={320} />
      </div>
      <div className="choice-row">
        {issue.labels.map((label) => (
          <button key={label} type="button" aria-pressed={votes[issue.key] === label} onClick={() => onVote(issue, label)}>
            {label}
          </button>
        ))}
      </div>
      <div className="card-actions">
        <button type="button" onClick={onNext}>
          스킵
        </button>
        <button type="button" onClick={onEvidence}>
          증거 보기
        </button>
      </div>
    </article>
  );
}

function DetailModal({
  issue,
  tab,
  setTab,
  selected,
  onClose,
  onVote,
  votes,
}: {
  issue: Issue;
  tab: DetailTab;
  setTab: (tab: DetailTab) => void;
  selected: string;
  onClose: () => void;
  onVote: (issue: Issue, choice: string) => void;
  votes: Record<string, string>;
}) {
  const status = statusDefs[classifyStatus(issue.row)];
  return (
    <div className="detail-modal" role="dialog" aria-modal="true" aria-labelledby="detail-title">
      <button className="modal-backdrop" type="button" aria-label="닫기" onClick={onClose} />
      <section className="detail-panel">
        <div className="detail-head">
          <div>
            <span className={`tag ${status.color}`}>{issue.category}</span>
            <h2 id="detail-title">{issue.titleFull}</h2>
          </div>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="detail-tabs">
          {([
            ["source", "원문"],
            ["answer", "답변"],
            ["evidence", "증거"],
            ["result", "반응"],
          ] as Array<[DetailTab, string]>).map(([key, label]) => (
            <button key={key} type="button" aria-selected={tab === key} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>
        <div className="detail-body">
          <div className="detail-summary">
            <SummaryItem label="유형" value={issue.category} />
            <SummaryItem label="상태" value={normalize(issue.row?.status) || status.label} />
            <SummaryItem label="출처" value={issue.source} />
            <SummaryItem label="내 반응" value={selected} />
          </div>
          {tab === "source" ? <DetailCard title="안건" body={issue.titleFull} /> : null}
          {tab === "answer" ? <DetailCard title={issue.answerLabel} body={issue.answerFull || "답변 데이터가 없습니다."} /> : null}
          {tab === "evidence" ? <DetailCard title="근거 후보" body={`${issue.answerFull}\n\n출처: ${issue.source}${issue.row ? ` · #${issue.row.no}` : ""}`} /> : null}
          {tab === "result" ? (
            <div className="result-stack">
              <section className="reaction-card">
                <div className="reaction-head">
                  <h3>{issue.question}</h3>
                  <span>{selected}</span>
                </div>
                <div className="choice-row">
                  {issue.labels.map((label) => (
                    <button key={label} type="button" aria-pressed={votes[issue.key] === label} onClick={() => onVote(issue, label)}>
                      {label}
                    </button>
                  ))}
                </div>
              </section>
              <section className="result-panel">
                <div className="result-head">
                  <h3>공개 결과</h3>
                  <span className="tag amber">수집 전</span>
                </div>
                <div className="result-grid">
                  <ResultCell label="내 선택" value={selected} note={selected === "미응답" ? "아직 저장되지 않음" : "로그인 세션에 저장됨"} />
                  <ResultCell label="전체" value="대기" note="인증 유저 가중 집계" />
                  <ResultCell label="미인증만" value="대기" note="검증 영향 없는 신호" />
                  <ResultCell label="차이값" value="대기" note="가중치 영향 표시" />
                </div>
              </section>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="summary-item">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function DetailCard({ title, body }: { title: string; body: string }) {
  return (
    <section className="detail-card">
      <h3>{title}</h3>
      <p>{body}</p>
    </section>
  );
}

function ResultCell({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="result-cell">
      <span>{label}</span>
      <strong>{value}</strong>
      <em>{note}</em>
    </div>
  );
}
