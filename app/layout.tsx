import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "에린광장 - 마비노기 공론장",
  description: "마비노기 커뮤니티 안건을 검증, 응답, 로드맵 이행 현황으로 정리하는 비공식 공론장.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
