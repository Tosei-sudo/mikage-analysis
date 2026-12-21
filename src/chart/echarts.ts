// Apache ECharts（使う部分だけ。棒・折れ線・面・散布図・円・ヒートマップ・ゲージ、サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー・
// タイムライン（custom）、軸・凡例・吹き出し・基準線・網掛け・色の帯・横の拡大（inside）・文字（graphic）、canvas で描く）。
import * as echarts from "echarts/core";
import { BarChart, BoxplotChart, CustomChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, SankeyChart, ScatterChart, SunburstChart, TreemapChart } from "echarts/charts";
import { DataZoomInsideComponent, GraphicComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, RadarComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart, LineChart, ScatterChart, PieChart, HeatmapChart, GaugeChart, SankeyChart, TreemapChart, SunburstChart, BoxplotChart, RadarChart, CustomChart, FunnelChart,
  GridComponent, LegendComponent, TooltipComponent, MarkLineComponent, MarkAreaComponent, VisualMapComponent, RadarComponent, DataZoomInsideComponent, GraphicComponent, LabelLayout, CanvasRenderer,
]);

export { echarts };
export type { EChartsType } from "echarts/core";
