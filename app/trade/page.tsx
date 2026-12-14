import { KoreaTradeBoard } from "@/components/KoreaTradeBoard";
import { PageHeader } from "@/components/PageHeader";

export default function TradePage() {
  return (
    <div>
      <PageHeader title="한국 수출입" description="전체 상품과 주요 품목의 월별 실적과 10일 단위 누계 잠정치를 비교합니다." />
      <KoreaTradeBoard />
    </div>
  );
}
