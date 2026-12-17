import { notFound } from "next/navigation";
import { isMinerviniUniverse, minerviniUniverseIds } from "@/config/minervini";
import { InvestorFlowBoard } from "@/components/InvestorFlowBoard";

export const dynamicParams = false;
export function generateStaticParams() {
  return minerviniUniverseIds.map(universe => ({ universe }));
}

export default async function Page({ params }: { params: Promise<{ universe: string }> }) {
  const { universe } = await params;
  if (!isMinerviniUniverse(universe)) notFound();
  return <InvestorFlowBoard key={universe} universe={universe} view="stocks" />;
}
