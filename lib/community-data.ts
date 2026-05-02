import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

export type CommunityRow = {
  no?: string;
  broadcast_date?: string;
  content?: string;
  schedule?: string;
  status?: string;
  sourceTab?: string;
  _tab?: string;
};

export type CommunityData = {
  crawled_at: string;
  source_url: string;
  total: number;
  summary: Record<string, number>;
  tabs: Record<string, CommunityRow[]>;
};

export async function loadCommunityData(): Promise<CommunityData> {
  const file = path.join(process.cwd(), "docs", "data", "community-board.json");
  const raw = await readFile(file, "utf8");
  return JSON.parse(raw) as CommunityData;
}
