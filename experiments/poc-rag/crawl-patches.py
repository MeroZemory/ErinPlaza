"""
Mabi-Revival patch crawler
==========================

Crawls the official Mabinogi notice/patch pages and writes seed-patches.json.

Strategy:
  - Use Playwright (Chromium) — handles EUC-KR encoding via DOM textContent
  - List page: /page/news/notice_list.asp (paginated, query: ?page=N)
  - Optional 2nd source: /page/news/update_list.asp (developer notes / patch index)
  - Filter notice titles: keep those that look like patch / change-log entries,
    drop maintenance, coupons, collabs, event-only posts.
  - Detail page: /page/news/notice_view.asp?id=<id>
  - Extract: title, url, published_at (ISO 8601 + KST), body text

Run:
    pip install playwright
    playwright install chromium
    python crawl-patches.py             # default 10
    python crawl-patches.py --max 15    # collect up to 15

Output: seed-patches.json (overwritten)

Note: politeness — 0.7s delay between detail fetches.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

# Windows console default cp949 chokes on Korean special chars (nbsp etc).
# Force UTF-8 for both streams; replace unencodable chars instead of crashing.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = Path(__file__).parent
BASE = "https://mabinogi.nexon.com"
LIST_PATHS = [
    "/page/news/notice_list.asp",
    "/page/news/update_list.asp",
]

# Title keywords. include = "looks like a patch / change-log".
INCLUDE_KEYWORDS = [
    "패치", "변경점", "업데이트", "개선", "추가", "스킬", "밸런스",
    "수정", "개편", "리뉴얼",
]
# Strong negative signals — drop even if include keywords match.
EXCLUDE_KEYWORDS = [
    "점검 안내", "쿠폰", "선물", "콜라보", "당첨자", "사전 안내",
    "이벤트 안내", "출석체크", "이벤트 종료", "이벤트 시작",
]


def looks_like_patch(title: str) -> bool:
    if any(s in title for s in EXCLUDE_KEYWORDS):
        return False
    return any(k in title for k in INCLUDE_KEYWORDS)


def parse_date(text: str) -> str | None:
    """Mabinogi format: 2026.04.30 06:30 → 2026-04-30T06:30:00+09:00"""
    m = re.search(r"(\d{4})\.(\d{1,2})\.(\d{1,2})\s*(\d{1,2}):?(\d{2})?", text)
    if not m:
        return None
    y, mo, d = m.group(1), m.group(2).zfill(2), m.group(3).zfill(2)
    h = (m.group(4) or "00").zfill(2)
    mi = (m.group(5) or "00").zfill(2)
    return f"{y}-{mo}-{d}T{h}:{mi}:00+09:00"


def collect_links_from_list(page: Page, list_path: str, page_num: int = 1) -> list[dict]:
    url = f"{BASE}{list_path}"
    if page_num > 1:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}page={page_num}"
    page.goto(url, wait_until="domcontentloaded")
    try:
        page.wait_for_load_state("networkidle", timeout=8000)
    except Exception:
        pass

    items = page.evaluate(
        """() => {
          const out = [];
          const links = document.querySelectorAll('a[href*="notice_view.asp"], a[href*="update_view.asp"]');
          links.forEach(a => {
            const title = (a.textContent || '').trim();
            if (!title) return;
            const href = a.getAttribute('href');
            const row = a.closest('tr, li, .item, .news_item');
            let category = '';
            if (row) {
              const c = row.querySelector('td:first-child, .category, .label, .badge');
              if (c) category = c.textContent.trim();
            }
            out.push({ href, title, category });
          });
          // dedupe by href, keep first occurrence
          const seen = new Set();
          return out.filter(x => {
            const key = x.href.split('#')[0];
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }"""
    )
    return items


def fetch_detail(page: Page, url: str) -> dict:
    page.goto(url, wait_until="domcontentloaded")
    try:
        page.wait_for_load_state("networkidle", timeout=8000)
    except Exception:
        pass

    return page.evaluate(
        """() => {
          // Mabinogi notice_view / update_view share the same DOM structure:
          //   <div class="board_view01">
          //     <dl>
          //       <dt>{title}</dt>
          //       <dd class="view_info">{YYYY.MM.DD HH:MM}</dd>
          //       <dd class="view_cont_wrap">{body}</dd>
          //       <dd class="link">{share urls — drop}</dd>
          //     </dl>
          //   </div>
          const board = document.querySelector('.board_view01');
          if (!board) {
            return { title: '', dateText: '', body: '', _selectorMissing: true };
          }
          const dt = board.querySelector('dt');
          const info = board.querySelector('.view_info');
          const cont = board.querySelector('.view_cont_wrap') || board.querySelector('.view_cont');
          const title = dt ? dt.textContent.trim() : '';
          const dateText = info ? info.textContent.trim() : '';
          const body = cont ? cont.innerText.trim() : '';
          return { title, dateText, body };
        }"""
    )


def absolutize(href: str, list_path: str) -> str:
    if href.startswith("http"):
        return href
    if href.startswith("/"):
        return f"{BASE}{href}"
    # relative like "notice_view.asp?id=..." — resolve under list_path's directory
    base_dir = list_path.rsplit("/", 1)[0]
    return f"{BASE}{base_dir}/{href}"


def extract_id(url: str) -> str:
    m = re.search(r"id=(\d+)", url)
    return m.group(1) if m else url.rsplit("/", 1)[-1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max", type=int, default=10, help="max patches to collect")
    ap.add_argument("--output", type=Path, default=SCRIPT_DIR / "seed-patches.json")
    ap.add_argument("--pages", type=int, default=3, help="how many list pages to scan per source")
    args = ap.parse_args()

    print(f"[crawler] target={args.max} patches → {args.output.name}")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            user_agent="Mozilla/5.0 (mabi-revival-crawler/0.1; research; contact: github.com/MeroZemory)",
            locale="ko-KR",
        )
        page = context.new_page()

        # 1. Walk list pages and collect candidate links
        candidates: list[dict] = []
        for list_path in LIST_PATHS:
            for pg in range(1, args.pages + 1):
                try:
                    items = collect_links_from_list(page, list_path, pg)
                except Exception as e:
                    print(f"[list] {list_path} page={pg} error: {e}")
                    continue
                print(f"[list] {list_path} page={pg}: {len(items)} links")
                for it in items:
                    it["abs_url"] = absolutize(it["href"], list_path)
                candidates.extend(items)
                time.sleep(0.4)

        # Dedupe across sources
        seen = set()
        unique = []
        for c in candidates:
            key = c["abs_url"]
            if key in seen:
                continue
            seen.add(key)
            unique.append(c)
        print(f"[list] total unique candidates: {len(unique)}")

        # Filter for patch-like
        patch_like = [c for c in unique if looks_like_patch(c["title"])]
        print(f"[filter] patch-like after include/exclude: {len(patch_like)}")

        # 2. Fetch detail for each, until --max
        results = []
        for i, c in enumerate(patch_like, 1):
            if len(results) >= args.max:
                break
            url = c["abs_url"]
            patch_id = f"mabinogi-{extract_id(url)}"
            print(f"[fetch {i}] {patch_id}: {c['title'][:60]}")
            try:
                detail = fetch_detail(page, url)
            except Exception as e:
                print(f"  ! fetch error: {e}")
                continue

            body = detail.get("body", "").strip()
            if len(body) < 100:
                print(f"  ! body too short ({len(body)} chars), skipping")
                continue

            results.append(
                {
                    "id": patch_id,
                    "url": url,
                    "title": detail.get("title", c["title"]).strip(),
                    "published_at": parse_date(detail.get("dateText", ""))
                    or "2026-01-01T00:00:00+09:00",
                    "body": body,
                    "_meta_category": c.get("category", ""),
                }
            )
            time.sleep(0.7)  # be polite

        browser.close()

    if len(results) < args.max:
        print(
            f"[warn] collected only {len(results)}/{args.max} — "
            f"loosen INCLUDE_KEYWORDS or increase --pages."
        )

    args.output.write_text(
        json.dumps(results, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"[done] wrote {len(results)} patches to {args.output}")
    return 0 if results else 1


if __name__ == "__main__":
    sys.exit(main())
