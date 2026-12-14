import { KoreaTradeBoard } from "@/components/KoreaTradeBoard";
import { PageHeader } from "@/components/PageHeader";

export default function TradePage() {
  return (
    <div>
      <PageHeader title="한국 수출입" description="월별 수출과 수입을 비교하고, 반도체·자동차 등 주요 품목의 수출입 통계를 확인합니다." />
      <KoreaTradeBoard />
    </div>
  );
}
