import type { IChartApi } from "lightweight-charts";

export function observeChartWidth(chart: IChartApi, element: HTMLElement): () => void {
  const observer = new ResizeObserver(() => chart.applyOptions({ width: element.clientWidth }));
  observer.observe(element);
  return () => {
    observer.disconnect();
    chart.remove();
  };
}
