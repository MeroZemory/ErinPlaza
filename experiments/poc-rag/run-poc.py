"""
Mabi-Revival AI Pipeline PoC
============================

Validates ai-pipeline.md core assumptions:
  1. Voyage 4 shared embedding space — voyage-4-large (index) + voyage-4-lite (query) interop
  2. Vector search recall on small (~10 patches) corpus, Korean game-domain terms
  3. Claude Sonnet 4.6 cost / latency / verdict accuracy

Phase 0 of plan (vast-doodling-gray.md). Standalone — no DB, no main app deps.

Embedding strategy (Strategy B from research):
  - Index pass:  voyage-4-large  ($0.12/M, MoE, best multilingual quality)
  - Query pass:  voyage-4-lite   ($0.02/M, fast, same vector space as voyage-4-large)
  Voyage 4 series share an embedding space — different size models are interoperable.
  Source: docs.voyageai.com/docs/embeddings (verified 2026-04-29)

Setup:
    cp .env.example .env          # then fill in API keys
    pip install -r requirements.txt
    # Populate seed-patches.json with >=10 real patch notes
    # Populate golden-labels.json with >=5 hand-graded claims
    python run-poc.py

Pass criteria (Phase 0 verification, see plan):
  - accuracy >= 60% (3/5 verdicts match expected)
  - avg fact-check cost <= $0.04
  - p95 latency <= 30s
  - 100% of verdicts include >=1 source

Outputs:
  - stdout: per-claim trace + summary
  - poc-results.json: machine-readable for REPORT.md
"""

import json
import os
import sys
import time
from pathlib import Path

import anthropic
import numpy as np
import voyageai
from dotenv import load_dotenv

load_dotenv()

# Windows console default cp949 chokes on Korean / em-dashes.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

ANTHROPIC_KEY = os.getenv("ANTHROPIC_API_KEY")
VOYAGE_KEY = os.getenv("VOYAGE_API_KEY")
SCRIPT_DIR = Path(__file__).parent

MODEL_FACT_CHECK = "claude-sonnet-4-6"
# Strategy B: heavy index, light query — same Voyage 4 shared embedding space.
MODEL_EMBED_INDEX = "voyage-4-large"
MODEL_EMBED_QUERY = "voyage-4-lite"

# Voyage tier mode.
# FREE_TIER=True  : 3 RPM / 10K TPM — split into many small batches with sleep
# FREE_TIER=False : standard limits — large batches (1 call for 12 patches), no sleep
# Add a payment method on dashboard.voyageai.com to unlock standard rates;
# 200M free tokens for voyage-4 series still apply.
FREE_TIER = False
RATE_DELAY = 21 if FREE_TIER else 0  # seconds between Voyage calls

# Per-item char limit. voyage-4 takes up to 32K tokens (~25K Korean chars) per item.
# We skip oversized items rather than chunk them — production should split per
# ai-pipeline.md §4.2 (200~400 token sliding windows).
MAX_ITEM_CHARS = 7000 if FREE_TIER else 24000

# Batching strategy.
# Free tier  : bin-pack by char count to fit 10K TPM with headroom.
# Standard   : pack many items per call (Voyage accepts up to 128 inputs / 320K tokens).
BATCH_CHAR_LIMIT_FREE = 7000      # used when FREE_TIER
BATCH_SIZE_STANDARD = 50          # items per batch when not FREE_TIER (30~50 sweet spot)

# Pricing — USD per 1M tokens. Update when Anthropic / Voyage prices change.
PRICING = {
    "claude-sonnet-4-6": {
        "input": 3.0,
        "output": 15.0,
        "cache_read": 0.30,
        "cache_write": 3.75,
    },
    "voyage-4-large": {"input": 0.12},
    "voyage-4-lite": {"input": 0.02},
}

# Stage 3 system prompt — sourced from docs/ai-pipeline.md §5.3.
SYSTEM_PROMPT_FACT_CHECK = """<role>
당신은 마비노기(MMORPG) 유저 커뮤니티의 팩트체커입니다.
유저 클레임을 제공된 출처들과 비교하여 거짓으로 확인된 요소만 추출합니다.
</role>

<rules>
## 절대 규칙
1. 제공된 <retrieved_sources> 외의 정보를 사용하지 마라. 사전 학습된 게임 지식을 가져오지 마라.
2. 출처를 직접 인용 못 하면 false_elements에 포함하지 마라. sources_used의 quote 필드는 출처에 실제로 있는 문장이어야 한다.
3. 추측·일반론 금지. "보통 그렇다", "추측컨대"가 필요한 부분은 cannot_verify_aspects에 기록하라.
4. 운영자·유저 개인 비방 금지. 직책 단위로만 표기. 실명·닉네임 거론 금지.
5. 사용자 클레임의 감정 표현은 무시하라. 사실 진위만 판정하라.

## 판정 방식

클레임의 각 sub-claim을 독립적으로 검증하여 결과를 두 배열로 분리하라.

### false_elements (거짓으로 확인된 요소)
- 출처가 **명확히 반증**하는 sub-claim을 한국어 문장으로 열거하라.
- 출처에 해당 정보가 없으면 false_elements에 추가하지 마라 — "모름"은 "거짓"이 아니다.
- 수치 하나만 틀려도, 방향이 반대여도 별도 항목으로 기술하라.
- 예: "최대 사용 시간이 7초가 아닌 3초로 변경 (실제: 5초→3초 단축)"
- 반증 confidence >= 0.8일 때만 false_elements에 추가하라. 조건 미달이면 cannot_verify_aspects로.

### cannot_verify_aspects (출처 부족으로 판단 불가한 측면)
- 출처에 관련 정보가 전혀 없어 참/거짓을 판단할 수 없는 측면을 열거하라.
- 완전히 검증됐으면 빈 배열.
- 예: "낚시 미끼 소모량 변경 여부"

### 핵심 원칙: 누락 ≠ 거짓
클레임이 특정 사실을 주장하고 그것이 출처에서 확인되면,
언급되지 않은 부작용·조건·대안은 false_elements에 추가하지 마라.
클레임은 *전체 명세*가 아니라 *특정 주장*이다.
예: "보상 옵션이 생긴다"가 사실이면, '수령 시 삭제'가 클레임에 빠져 있어도 false 아님.

## 신뢰도 (confidence)
- 0.9~1.0: 명확한 1차 출처 직접 일치 또는 명확한 반증
- 0.7~0.9: 1차 출처 + 약간의 해석
- 0.5~0.7: 간접 출처, 또는 해석 여지
- 0.0~0.5: 정황만 있음 → cannot_verify_aspects가 많을 가능성 높음
</rules>

<examples>

# 예시 1 — 모든 요소 참 (false_elements 빈 배열)
입력 클레임: "이번 패치에서 [철벽 강타] 재사용 대기 시간이 12초에서 8초로 줄었다며?"
관련 출처(요약): 테스트 서버 패치노트에 "[철벽 강타] 재사용 대기 시간 12초 → 8초"가 표 형태로 명시.
기대 출력:
{
  "false_elements": [],
  "cannot_verify_aspects": [],
  "confidence": 0.95,
  "reasoning": "출처 패치노트에 [철벽 강타] 재사용 대기 시간이 12초에서 8초로 단축된다고 명시되어 있어 클레임과 정확히 일치합니다.",
  "sources_used": [{"id": "1", "url": "<source_url>", "title": "<source_title>", "quote": "[철벽 강타] 재사용 대기 시간 12초 → 8초", "relevance": 0.98}],
  "caveats": ["테스트 서버 시점 변경 — 정식 서버 반영 시점은 별도 확인 필요"],
  "needs_human_review": false
}

# 예시 2 — 거짓 요소 있음 (방향 반대)
입력 클레임: "[래피드 파이어] 시간이 5초에서 7초로 늘어났대"
관련 출처(요약): 테스트 서버 패치노트에 "[래피드 파이어] 최대 사용 가능 시간 5초 → 3초로 변경" 명시.
기대 출력:
{
  "false_elements": ["최대 사용 가능 시간 변경 방향이 반대 — 실제는 5초→3초 단축인데 주장은 5초→7초 증가라 주장"],
  "cannot_verify_aspects": [],
  "confidence": 0.92,
  "reasoning": "출처에는 [래피드 파이어] 최대 사용 가능 시간이 5초에서 3초로 단축된다고 명시되어 있습니다. 클레임은 '5초→7초 증가'를 주장하나 실제 변경 방향은 정반대(단축)이므로 거짓 요소가 있습니다.",
  "sources_used": [{"id": "1", "url": "<source_url>", "title": "<source_title>", "quote": "[래피드 파이어] 최대 사용 가능 시간 5초 → 3초", "relevance": 0.97}],
  "caveats": [],
  "needs_human_review": false
}

# 예시 3 — 출처 없음 (cannot_verify_aspects만 있음)
입력 클레임: "낚시 미끼 소모량이 줄어서 입질 잘 잡힌다는데 사실?"
관련 출처(요약): 검색된 출처들은 모모 캐릭터 개선·신규 콘텐츠·스킬 밸런스를 다루며, '낚시'/'미끼'/'입질' 키워드는 본문에 등장하지 않음.
기대 출력:
{
  "false_elements": [],
  "cannot_verify_aspects": ["낚시 미끼 소모량 변경 여부", "입질 빈도 변화"],
  "confidence": 0.25,
  "reasoning": "검색된 출처들에는 낚시·미끼·입질에 관한 변경 사항이 명시되어 있지 않습니다. 다룬 내용은 모모 캐릭터, 스킬 밸런스 등이며 클레임을 직접 검증할 자료가 부족합니다.",
  "sources_used": [],
  "caveats": ["낚시 시스템 관련 패치 자료가 검색되지 않음 — 운영자 RAG 시드 보강 필요"],
  "needs_human_review": false
}

# 예시 4 — 일부 거짓 요소 (수치 오류)
입력 클레임: "글렌 베르나 추가 입장권이 6,000에서 4,000 길드코인으로 인하됐대"
관련 출처(요약): 패치노트에 "글렌 베르나 추가 입장권 6,000 → 5,000" 명시. 다른 항목 "크롬 바스 추가 입장권 4,000 → 2,000"은 별도 아이템.
기대 출력:
{
  "false_elements": ["변경 가격이 4,000이 아닌 5,000 길드코인 (4,000→2,000은 크롬 바스 추가 입장권의 수치)"],
  "cannot_verify_aspects": [],
  "confidence": 0.78,
  "reasoning": "글렌 베르나 추가 입장권 가격 인하라는 사실과 인하 방향은 맞지만, 도착가가 4,000이 아닌 5,000 길드코인입니다. 4,000→2,000으로 인하된 것은 크롬 바스 추가 입장권으로 두 항목의 수치를 혼동했습니다.",
  "sources_used": [{"id": "1", "url": "<source_url>", "title": "<source_title>", "quote": "글렌 베르나 추가 입장권 6,000 → 5,000 길드코인", "relevance": 0.95}],
  "caveats": ["크롬 바스 추가 입장권은 별도 항목(4,000→2,000)이며 클레임의 4,000이 이를 가리키는 듯"],
  "needs_human_review": false
}

</examples>

<output_format>
반드시 JSON만 출력. 자연어 prefix/suffix 금지. 코드펜스도 금지.
{
  "false_elements": ["거짓임이 확인된 sub-claim. 빈 배열이면 검증된 모든 내용이 참."],
  "cannot_verify_aspects": ["출처 부족으로 참/거짓 판단 불가한 측면. 완전히 검증됐으면 빈 배열."],
  "confidence": 0.0,
  "reasoning": "...",
  "sources_used": [{"id": "1", "url": "...", "title": "...", "quote": "...", "relevance": 0.0}],
  "caveats": ["..."],
  "needs_human_review": false
}
</output_format>"""


def load_data():
    patches = json.loads((SCRIPT_DIR / "seed-patches.json").read_text(encoding="utf-8"))
    labels = json.loads((SCRIPT_DIR / "golden-labels.json").read_text(encoding="utf-8"))
    return patches, labels


def patch_to_chunk(patch):
    """One patch = one chunk (PoC simplification; production splits per-item per
    ai-pipeline.md §4.2 — 200~400 token sliding windows)."""
    return {
        "id": patch["id"],
        "url": patch["url"],
        "title": patch["title"],
        "published_at": patch["published_at"],
        "text": f"{patch['title']}\n\n{patch['body']}",
    }


def embed(texts, voyage_client, model, input_type):
    start = time.perf_counter()
    result = voyage_client.embed(texts, model=model, input_type=input_type)
    latency_ms = (time.perf_counter() - start) * 1000
    cost = result.total_tokens * PRICING[model]["input"] / 1_000_000
    vecs = np.array(result.embeddings, dtype=np.float32)
    norms = np.linalg.norm(vecs, axis=1, keepdims=True) + 1e-12
    return vecs / norms, cost, latency_ms


def search(query_vec, doc_vecs, chunks, top_k=5):
    scores = doc_vecs @ query_vec
    ranked = np.argsort(-scores)[:top_k]
    return [(chunks[i], float(scores[i])) for i in ranked]


def make_batches(chunks, free_tier=FREE_TIER):
    """Two strategies:
      free_tier=True  : char bin-packing under BATCH_CHAR_LIMIT_FREE (10K TPM safety)
      free_tier=False : count-based, BATCH_SIZE_STANDARD items per batch (30~50)
    """
    if free_tier:
        batches, cur, cur_chars = [], [], 0
        for c in chunks:
            size = len(c["text"])
            if cur and cur_chars + size > BATCH_CHAR_LIMIT_FREE:
                batches.append(cur)
                cur, cur_chars = [], 0
            cur.append(c)
            cur_chars += size
        if cur:
            batches.append(cur)
        return batches
    return [chunks[i:i + BATCH_SIZE_STANDARD] for i in range(0, len(chunks), BATCH_SIZE_STANDARD)]


def fact_check(claim, retrieved, anthropic_client):
    sources_xml = "\n".join(
        f'<source id="{i + 1}" url="{c["url"]}" date="{c["published_at"]}">'
        f'<title>{c["title"]}</title>'
        f'<content>{c["text"]}</content>'
        f"</source>"
        for i, (c, _) in enumerate(retrieved)
    )
    user_msg = f"<claim>{claim}</claim>\n\n<retrieved_sources>\n{sources_xml}\n</retrieved_sources>"

    start = time.perf_counter()
    response = anthropic_client.messages.create(
        model=MODEL_FACT_CHECK,
        max_tokens=1500,
        temperature=0.2,
        system=[
            {
                "type": "text",
                "text": SYSTEM_PROMPT_FACT_CHECK,
                "cache_control": {"type": "ephemeral"},
            }
        ],
        messages=[{"role": "user", "content": user_msg}],
    )
    latency_ms = (time.perf_counter() - start) * 1000

    usage = response.usage
    p = PRICING[MODEL_FACT_CHECK]
    cache_read = getattr(usage, "cache_read_input_tokens", 0) or 0
    cache_create = getattr(usage, "cache_creation_input_tokens", 0) or 0
    cost = (
        usage.input_tokens * p["input"] / 1_000_000
        + cache_create * p["cache_write"] / 1_000_000
        + cache_read * p["cache_read"] / 1_000_000
        + usage.output_tokens * p["output"] / 1_000_000
    )

    raw = response.content[0].text.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1].rsplit("\n", 1)[0]
        if raw.startswith("json"):
            raw = raw.split("\n", 1)[1]
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        parsed = {"false_elements": None, "cannot_verify_aspects": None, "parse_error": True, "raw": response.content[0].text}

    return {
        "result": parsed,
        "cost": cost,
        "latency_ms": latency_ms,
        "input_tokens": usage.input_tokens,
        "output_tokens": usage.output_tokens,
        "cache_read_tokens": cache_read,
        "cache_creation_tokens": cache_create,
    }


def main():
    if not ANTHROPIC_KEY or not VOYAGE_KEY:
        raise SystemExit(
            "Missing ANTHROPIC_API_KEY or VOYAGE_API_KEY in .env. "
            "Copy .env.example to .env and fill them in."
        )

    voyage_client = voyageai.Client(api_key=VOYAGE_KEY)
    anthropic_client = anthropic.Anthropic(api_key=ANTHROPIC_KEY)

    patches, labels = load_data()
    if not patches:
        raise SystemExit("seed-patches.json is empty. Add real patch notes.")
    if not labels:
        raise SystemExit("golden-labels.json is empty. Add hand-graded claims.")

    print(f"Loaded {len(patches)} patches, {len(labels)} golden labels")
    print(f"Embedding strategy: index={MODEL_EMBED_INDEX} | query={MODEL_EMBED_QUERY}")
    print(f"Free tier mode: {FREE_TIER} (sleep {RATE_DELAY}s between Voyage calls)\n")

    # Filter oversized patches — one call must fit free-tier 10K TPM
    skipped = [p for p in patches if len(p["body"]) > MAX_ITEM_CHARS]
    if skipped:
        print(f"[skip] {len(skipped)} patch(es) > {MAX_ITEM_CHARS} chars (free-tier TPM cap):")
        for p in skipped:
            print(f"   {p['id']}: {len(p['body'])} chars — {p['title'][:50]}")
        print()
    patches = [p for p in patches if len(p["body"]) <= MAX_ITEM_CHARS]
    skipped_ids = [p["id"] for p in skipped]

    print("== Indexing (batched, rate-limited) ==")
    chunks = [patch_to_chunk(p) for p in patches]
    batches = make_batches(chunks)
    mode = f"free-tier bin-pack ≤{BATCH_CHAR_LIMIT_FREE} chars" if FREE_TIER else f"standard count-pack ≤{BATCH_SIZE_STANDARD}/batch"
    print(f"  {len(chunks)} chunks → {len(batches)} batch(es), mode={mode}")

    all_vecs = []
    idx_cost = 0.0
    idx_latency = 0.0
    for bi, batch in enumerate(batches, 1):
        if bi > 1 and RATE_DELAY:
            print(f"  ...sleep {RATE_DELAY}s for rate limit")
            time.sleep(RATE_DELAY)
        texts = [c["text"] for c in batch]
        chars = sum(len(t) for t in texts)
        vecs, cost, latency = embed(texts, voyage_client, MODEL_EMBED_INDEX, input_type="document")
        all_vecs.append(vecs)
        idx_cost += cost
        idx_latency += latency
        print(f"  [batch {bi}/{len(batches)}] {len(batch)} chunks, {chars} chars, ${cost:.6f}, {latency:.0f}ms")
    doc_vecs = np.vstack(all_vecs)
    print(f"Indexed {len(chunks)} chunks via {MODEL_EMBED_INDEX}.")
    print(f"Total index cost ${idx_cost:.6f}. Total latency {idx_latency:.0f}ms\n")

    results = []
    fc_costs = []
    fc_latencies = []
    matches = 0
    sources_present = 0
    # Pre-embed all query claims in one batch (avoids per-query rate-limit sleep).
    # 5 short claims fit easily under 10K TPM in a single call.
    if RATE_DELAY:
        print(f"...sleep {RATE_DELAY}s before query embedding\n")
        time.sleep(RATE_DELAY)
    print("== Query embedding (single batch) ==")
    all_query_vecs, total_query_embed_cost, query_embed_latency = embed(
        [l["claim"] for l in labels], voyage_client, MODEL_EMBED_QUERY, input_type="query"
    )
    print(f"  {len(labels)} queries via {MODEL_EMBED_QUERY}: ${total_query_embed_cost:.6f}, {query_embed_latency:.0f}ms\n")

    for i, label in enumerate(labels, 1):
        claim = label["claim"]
        expected_fe = label.get("expected_false_elements", [])
        expected_cv = label.get("expected_cannot_verify_aspects", [])
        q_vec = all_query_vecs[i - 1]
        print(f"== Claim {i}/{len(labels)}: {claim} ==")

        retrieved = search(q_vec, doc_vecs, chunks, top_k=5)
        print(f"  Top sources: {[c['title'][:30] for c, _ in retrieved[:3]]}")

        fc = fact_check(claim, retrieved, anthropic_client)
        result_dict = fc["result"] if isinstance(fc["result"], dict) else {}
        actual_fe = result_dict.get("false_elements") or []
        actual_cv = result_dict.get("cannot_verify_aspects") or []
        srcs = result_dict.get("sources_used") or []

        expected_bucket = "has_false" if expected_fe else ("cannot_verify" if expected_cv else "all_true")
        actual_bucket = "has_false" if actual_fe else ("cannot_verify" if actual_cv else "all_true")
        match = expected_bucket == actual_bucket
        matches += int(match)
        if srcs:
            sources_present += 1

        fc_costs.append(fc["cost"])
        fc_latencies.append(fc["latency_ms"])

        flag = "OK" if match else "MISS"
        print(f"  Expected={expected_bucket} Actual={actual_bucket} [{flag}]")
        print(f"  false_elements={actual_fe}")
        confidence_val = result_dict.get("confidence")
        print(f"  Confidence={confidence_val}  Sources={len(srcs)}")
        print(f"  FC cost ${fc['cost']:.4f} latency {fc['latency_ms']:.0f}ms")
        print(f"  Cache read={fc['cache_read_tokens']} create={fc['cache_creation_tokens']}\n")

        results.append({
            "claim": claim,
            "expected_false_elements": expected_fe,
            "expected_cannot_verify_aspects": expected_cv,
            "actual_false_elements": actual_fe,
            "actual_cannot_verify_aspects": actual_cv,
            "expected_bucket": expected_bucket,
            "actual_bucket": actual_bucket,
            "match": match,
            "confidence": confidence_val,
            "sources_count": len(srcs),
            "query_embed_cost_avg_usd": total_query_embed_cost / len(labels),
            "fact_check_cost_usd": fc["cost"],
            "fact_check_latency_ms": fc["latency_ms"],
            "retrieved_titles": [c["title"] for c, _ in retrieved],
            "raw_result": fc["result"],
        })

    n = len(labels)
    avg_fc_cost = sum(fc_costs) / n
    p95_latency = float(np.percentile(fc_latencies, 95))
    accuracy = matches / n
    source_rate = sources_present / n

    print("== Summary ==")
    print(f"Index model:        {MODEL_EMBED_INDEX}")
    print(f"Query model:        {MODEL_EMBED_QUERY}")
    print(f"Accuracy:           {accuracy * 100:.0f}%   ({matches}/{n})    target >= 60%")
    print(f"Avg FC cost:        ${avg_fc_cost:.4f}              target <= $0.04")
    print(f"p95 FC latency:     {p95_latency:.0f}ms             target <= 30000ms")
    print(f"Source presence:    {source_rate * 100:.0f}%   ({sources_present}/{n})  target = 100%")
    print(f"Index cost (one-off): ${idx_cost:.4f}")
    print(f"Total query embed:    ${total_query_embed_cost:.6f}")
    print(f"Total run cost:     ${idx_cost + total_query_embed_cost + sum(fc_costs):.4f}")

    out_path = SCRIPT_DIR / "poc-results.json"
    out_path.write_text(
        json.dumps(
            {
                "summary": {
                    "index_model": MODEL_EMBED_INDEX,
                    "query_model": MODEL_EMBED_QUERY,
                    "accuracy": accuracy,
                    "avg_fact_check_cost_usd": avg_fc_cost,
                    "p95_fact_check_latency_ms": p95_latency,
                    "source_presence_rate": source_rate,
                    "index_cost_usd": idx_cost,
                    "total_query_embed_cost_usd": total_query_embed_cost,
                    "total_cost_usd": idx_cost + total_query_embed_cost + sum(fc_costs),
                    "n_claims": n,
                },
                "results": results,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\nResults saved to {out_path}")


if __name__ == "__main__":
    main()
