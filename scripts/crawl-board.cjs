/**
 * 마비노기 간담회 밀레시안 건의 사항 알림판 크롤러
 * URL: https://mabinogi.nexon.com/page/event/2021/0318_list/index.asp
 *
 * 탭 5개 전부 수집:
 *   0. 마비노기 커넥트 약속 이행 현황
 *   1. 2025년 밀레시안 개선 희망안
 *   2. 밀레시안 개선 희망안
 *   3. 간담회 현장 요청 리스트
 *   4. 추가 건의&문의 답변
 *
 * 실행: node scripts/crawl-board.cjs
 * 출력: docs/data/community-board.json
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'https://mabinogi.nexon.com/page/event/2021/0318_list/index.asp';
const OUT  = path.join(__dirname, '..', 'docs', 'data', 'community-board.json');

const TAB_NAMES = [
  '마비노기 커넥트 약속 이행 현황',
  '2025년 밀레시안 개선 희망안',
  '밀레시안 개선 희망안',
  '간담회 현장 요청 리스트',
  '추가 건의&문의 답변',
];

function extractRows(tabName) {
  const result = [];
  const tableRows = document.querySelectorAll('table tr');
  tableRows.forEach((tr) => {
    const cells = Array.from(tr.querySelectorAll('td'));
    if (cells.length < 2) return; // 헤더 스킵
    const row = { _tab: tabName };
    if (cells.length >= 5) {
      row.no             = cells[0]?.innerText?.trim() || '';
      row.broadcast_date = cells[1]?.innerText?.trim() || '';
      row.content        = cells[2]?.innerText?.trim() || '';
      row.schedule       = cells[3]?.innerText?.trim() || '';
      row.status         = cells[4]?.innerText?.trim() || '';
    } else {
      cells.forEach((td, idx) => { row[`col_${idx}`] = td.innerText?.trim() || ''; });
    }
    const hasContent = Object.entries(row).some(([k, v]) => k !== '_tab' && v && v.length > 1);
    if (hasContent) result.push(row);
  });
  return result;
}

async function clickTab(page, name) {
  // 정확한 텍스트 매칭으로 탭 클릭
  const keywords = [name.slice(0, 8), name.slice(0, 12)];
  for (const kw of keywords) {
    try {
      const locator = page.locator(`li:has-text("${kw}")`).first();
      if (await locator.count() > 0) {
        await locator.click();
        await page.waitForTimeout(1500);
        return true;
      }
    } catch (_) {}
  }
  // fallback: listitem index
  return false;
}

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });

  console.log('브라우저 시작...');
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
    locale: 'ko-KR',
  });
  const page = await ctx.newPage();

  console.log('페이지 로딩:', URL);
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 40000 });
  await page.waitForTimeout(2000);

  const allData = {};
  const totalCounts = {};

  for (let i = 0; i < TAB_NAMES.length; i++) {
    const name = TAB_NAMES[i];
    process.stdout.write(`\n[${i + 1}/${TAB_NAMES.length}] "${name}" ... `);

    if (i > 0) {
      const clicked = await clickTab(page, name);
      if (!clicked) {
        // index 기반 fallback
        try {
          const lis = page.locator('ul li').nth(i);
          await lis.click();
          await page.waitForTimeout(1500);
        } catch (e) {
          console.warn('탭 클릭 실패, 스킵:', e.message);
          allData[name] = [];
          totalCounts[name] = 0;
          continue;
        }
      }
    }

    // "더 보기" / 페이지네이션 처리 — 모두 펼치기
    let expanded = true;
    while (expanded) {
      expanded = false;
      try {
        const moreBtn = page.locator('button:has-text("더 보기"), button:has-text("더보기")').first();
        if (await moreBtn.count() > 0 && await moreBtn.isVisible()) {
          await moreBtn.click();
          await page.waitForTimeout(1000);
          expanded = true;
        }
      } catch (_) {}
    }

    const rows = await page.evaluate(extractRows, name);
    allData[name] = rows;
    totalCounts[name] = rows.length;
    process.stdout.write(`${rows.length}건`);
  }

  const output = {
    crawled_at: new Date().toISOString(),
    source_url: URL,
    total: Object.values(totalCounts).reduce((a, b) => a + b, 0),
    summary: totalCounts,
    tabs: allData,
  };

  fs.writeFileSync(OUT, JSON.stringify(output, null, 2), 'utf-8');
  console.log(`\n\n✅ 완료 → ${OUT}`);
  console.log('탭별 건수:', totalCounts);
  console.log('합계:', output.total, '건');

  await browser.close();
}

main().catch(err => {
  console.error('\n크롤링 실패:', err.message);
  process.exit(1);
});
