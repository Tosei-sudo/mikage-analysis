// Apache ECharts（使う部分だけ。棒・折れ線・面・散布図・円・ヒートマップ・ゲージ、軸・凡例・吹き出し・基準線・網掛け・色の帯、canvas で描く）。
import * as echarts from "echarts/core";
import { BarChart, GaugeChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([BarChart, LineChart, ScatterChart, PieChart, HeatmapChart, GaugeChart, GridComponent, LegendComponent, TooltipComponent, MarkLineComponent, MarkAreaComponent, VisualMapComponent, CanvasRenderer]);

export { echarts };
export type { EChartsType } from "echarts/core";
