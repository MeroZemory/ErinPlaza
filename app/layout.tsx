import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "에린광장 - 마비노기 공론장",
  description: "마비노기 커뮤니티 안건을 검증, 응답, 로드맵 이행 현황으로 정리하는 비공식 공론장.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%2316745f'/%3E%3Ctext x='32' y='42' text-anchor='middle' font-size='34' font-family='Arial,sans-serif' font-weight='800' fill='white'%3E%EC%97%90%3C/text%3E%3C/svg%3E" />
      </head>
      <body>{children}</body>
    </html>
  );
}
