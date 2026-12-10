import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { BriefingBoard } from "@/components/BriefingBoard";

export default function BriefingPage() {
  return <div>
    <div className="briefing-controls">
      <PageHeader title="장 마감 브리핑" description="일간·주간 시장 흐름을 확인하고 PDF로 저장합니다." />
      <Link href="/health#post-close-status" className="mb-4 inline-block text-sm text-zinc-300 underline underline-offset-4 hover:text-white">장후 자료 게시 상태</Link>
    </div>
    <BriefingBoard />
  </div>;
}
