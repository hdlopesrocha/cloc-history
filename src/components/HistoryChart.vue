<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import {
  buildAlignedHeatmap,
  bucketWord,
  formatHeatHour,
  heatLevel,
} from '../utils/heatmap.js';
import {
  escapeHtml,
  formatCompact,
  formatDate,
  formatNumber,
  metricLabel,
} from '../utils/format.js';

echarts.use([
  LineChart,
  BarChart,
  CustomChart,
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  LegendComponent,
  TitleComponent,
  CanvasRenderer,
]);

const props = defineProps({
  commits: { type: Array, required: true },
  languages: { type: Array, required: true },
  metric: { type: String, required: true },
  chartType: { type: String, default: 'area' },
  theme: { type: String, default: 'dark' },
});

const SCREEN_LAYOUT = {
  height: 660,
  left: 46,
  right: 18,
  timelineTop: 14,
  timelineHeight: 290,
  heatmapTop: 348,
  heatmapHeight: 228,
  sliderHeight: 24,
  sliderBottom: 8,
};

const EXPORT_LAYOUT = {
  height: 940,
  left: 58,
  right: 34,
  timelineTop: 148,
  timelineHeight: 344,
  heatmapTop: 570,
  heatmapHeight: 300,
};

const HOUR_LABELS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
const HEAT_LEVEL_TINTS = [0, 0.16, 0.32, 0.5, 0.7, 0.9];

const container = ref(null);
let chart = null;
let resizeObserver = null;

const isDark = computed(() => props.theme !== 'light');
const heatInfo = computed(() => buildAlignedHeatmap(props.commits, { metric: props.metric }));
const heatSizeLabel = computed(() => (
  heatInfo.value.usesChurn
    ? 'lines changed'
    : `${metricLabel(props.metric).longLabel.toLowerCase()} change`
));

function commitTime(commit) {
  return new Date(commit.date).getTime();
}

function languageValue(commit, name) {
  const language = commit.languages.find((entry) => entry.name === name);
  if (!language) return 0;
  if (props.metric === 'lines') return language.code + language.comment + language.blank;
  return language[props.metric] ?? 0;
}

function timeExtent() {
  let min = Infinity;
  let max = -Infinity;
  for (const commit of props.commits) {
    const time = commitTime(commit);
    if (!Number.isFinite(time)) continue;
    if (time < min) min = time;
    if (time > max) max = time;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: null, max: null };
  if (min === max) {
    const padding = 12 * 60 * 60 * 1000;
    return { min: min - padding, max: max + padding };
  }
  return { min, max };
}

function parseHexColor(value) {
  const hex = String(value).replace('#', '');
  const normalized = hex.length === 3
    ? hex.split('').map((part) => part + part).join('')
    : hex;
  return [
    parseInt(normalized.slice(0, 2), 16) || 0,
    parseInt(normalized.slice(2, 4), 16) || 0,
    parseInt(normalized.slice(4, 6), 16) || 0,
  ];
}

function mixColor(from, to, amount) {
  const [fr, fg, fb] = parseHexColor(from);
  const [tr, tg, tb] = parseHexColor(to);
  const ratio = Math.max(0, Math.min(1, amount));
  return `rgb(${Math.round(fr + (tr - fr) * ratio)}, ${Math.round(fg + (tg - fg) * ratio)}, ${Math.round(fb + (tb - fb) * ratio)})`;
}

function tooltipFormatter(params) {
  const index = params?.[0]?.dataIndex;
  const commit = props.commits[index];
  if (!commit) return '';

  const rows = params
    .map((param) => ({
      name: param.seriesName,
      color: param.color,
      value: Number(Array.isArray(param.value) ? param.value[1] : param.value) || 0,
    }))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value);

  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const list = rows.length
    ? rows.map((row) => `
        <div class="chart-tip-row">
          <span class="chart-tip-swatch" style="background:${escapeHtml(row.color)}"></span>
          <span class="chart-tip-name">${escapeHtml(row.name)}</span>
          <span class="chart-tip-value">${formatNumber(row.value)}</span>
        </div>`).join('')
    : '<div class="chart-tip-empty">No visible lines at this commit.</div>';
  const hasChurn = Number.isFinite(commit.changes?.added) || Number.isFinite(commit.changes?.deleted);
  const churn = hasChurn
    ? `<div class="chart-tip-churn">
        <span class="added">+${formatNumber(commit.changes?.added ?? 0)} added</span>
        <span class="deleted">−${formatNumber(commit.changes?.deleted ?? 0)} deleted</span>
      </div>`
    : '';

  return `
    <div class="chart-tip">
      <div class="chart-tip-heading">
        <span>${escapeHtml(formatDate(commit.date))}</span>
        <code>${escapeHtml(commit.shortSha)}</code>
      </div>
      <div class="chart-tip-subject">${escapeHtml(commit.subject)}</div>
      <div class="chart-tip-author">${escapeHtml(commit.author)}</div>
      ${churn}
      <div class="chart-tip-list">${list}</div>
      <div class="chart-tip-total">
        <span>Visible total</span>
        <strong>${formatNumber(total)}</strong>
      </div>
    </div>
  `;
}

function heatTooltipFormatter(cell, sizeLabel, unitLabel) {
  if (!cell) return '';
  const hourRange = `${formatHeatHour(cell.hour)} – ${formatHeatHour((cell.hour + 1) % 24)}`;
  const churn = cell.hasChurn
    ? `<div class="chart-tip-churn">
        <span class="added">+${formatNumber(cell.added)} added</span>
        <span class="deleted">−${formatNumber(cell.deleted)} deleted</span>
      </div>`
    : '';
  const top = cell.topCommit;
  const topMarkup = top
    ? `<div class="heat-tip-top">
        <div class="heat-tip-top-label">Largest commit</div>
        <div class="heat-tip-top-subject">
          <code>${escapeHtml(top.shortSha)}</code>
          <span>${escapeHtml(top.subject)}</span>
        </div>
        <strong>${formatNumber(top.size)} ${escapeHtml(sizeLabel)}</strong>
      </div>`
    : '';

  return `
    <div class="chart-tip heat-tip">
      <div class="chart-tip-heading">
        <span>${escapeHtml(cell.bucketLabel)}</span>
        <code>${escapeHtml(hourRange)}</code>
      </div>
      <div class="chart-tip-subject">${formatNumber(cell.count)} commit${cell.count === 1 ? '' : 's'} in this ${escapeHtml(unitLabel)} · local time</div>
      ${churn}
      <div class="chart-tip-list">
        <div class="chart-tip-row">
          <span class="chart-tip-swatch" style="background:var(--accent)"></span>
          <span class="chart-tip-name">Average commit size</span>
          <span class="chart-tip-value">${formatNumber(cell.avgSize)}</span>
        </div>
        <div class="chart-tip-row">
          <span class="chart-tip-swatch" style="background:var(--chart-blue)"></span>
          <span class="chart-tip-name">Total size</span>
          <span class="chart-tip-value">${formatNumber(cell.totalSize)}</span>
        </div>
        <div class="chart-tip-row">
          <span class="chart-tip-swatch" style="background:var(--chart-amber)"></span>
          <span class="chart-tip-name">Commits</span>
          <span class="chart-tip-value">${formatNumber(cell.count)}</span>
        </div>
      </div>
      ${topMarkup}
    </div>
  `;
}

function buildOption(layout = SCREEN_LAYOUT) {
  const dark = isDark.value;
  const axisLabel = dark ? 'rgba(207, 228, 216, 0.58)' : 'rgba(35, 52, 44, 0.64)';
  const splitLine = dark ? 'rgba(207, 228, 216, 0.085)' : 'rgba(35, 52, 44, 0.09)';
  const heatSplitLine = dark ? 'rgba(207, 228, 216, 0.035)' : 'rgba(35, 52, 44, 0.045)';
  const tooltipBackground = dark ? 'rgba(12, 23, 18, 0.96)' : 'rgba(255, 253, 247, 0.98)';
  const tooltipBorder = dark ? 'rgba(207, 228, 216, 0.14)' : 'rgba(35, 52, 44, 0.12)';
  const extent = timeExtent();
  const heat = heatInfo.value;
  const sizeWord = heatSizeLabel.value;
  const unitWord = bucketWord(heat.bucketUnit);

  const palette = dark
    ? { accent: '#c5f77e', panel: '#0c1713' }
    : { accent: '#2f6b3f', panel: '#fbf8ef' };
  const heatFills = HEAT_LEVEL_TINTS.map((tint) => mixColor(palette.panel, palette.accent, tint));
  const heatRowHeight = layout.heatmapHeight / HOUR_LABELS.length;

  const heatData = heat.cells.map((cell) => [
    cell.bucketStart,
    cell.hour,
    cell.bucketEnd,
    cell.count,
    cell.avgSize,
    cell.totalSize,
  ]);

  const renderHeatCell = (params, api) => {
    const cell = heat.cells[params.dataIndex];
    if (!cell) return null;

    const start = Number(api.value(0));
    const hour = Number(api.value(1));
    const end = Number(api.value(2));
    const count = Number(api.value(3));
    const startPoint = api.coord([start, hour]);
    const endPoint = api.coord([end, hour]);
    const center = api.coord([(start + end) / 2, hour]);
    const x0 = Math.min(startPoint[0], endPoint[0]);
    const x1 = Math.max(startPoint[0], endPoint[0]);
    const rawWidth = x1 - x0;
    if (!(rawWidth > 0.2)) return null;

    const gap = rawWidth > 6 ? 0.9 : rawWidth > 2.5 ? 0.55 : 0.25;
    const width = Math.max(0.7, rawWidth - gap);
    const height = Math.max(2.4, heatRowHeight - (heatRowHeight > 10 ? 1.2 : 0.9));
    const x = x0 + gap / 2;
    const y = center[1] - height / 2;
    const level = heatLevel(count, heat.maxCount);

    return {
      type: 'rect',
      shape: {
        x,
        y,
        width,
        height,
        r: Math.min(1.4, Math.max(0.4, Math.min(width, height) / 6)),
      },
      style: {
        fill: heatFills[level] || heatFills[1],
      },
    };
  };

  const series = props.languages.map((language) => {
    const data = props.commits.map((commit) => [commitTime(commit), languageValue(commit, language.name)]);
    if (props.chartType === 'bar') {
      return {
        name: language.name,
        type: 'bar',
        xAxisIndex: 0,
        yAxisIndex: 0,
        stack: 'total',
        data,
        barMaxWidth: 18,
        itemStyle: { color: language.color, borderRadius: 1.5 },
        emphasis: { focus: 'series' },
        animationDelay: (index) => index * 1.2,
      };
    }

    return {
      name: language.name,
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: 0,
      stack: 'total',
      data,
      smooth: false,
      showSymbol: false,
      symbol: 'circle',
      symbolSize: 4,
      sampling: 'lttb',
      lineStyle: {
        color: language.color,
        width: props.chartType === 'area' ? 1.2 : 1.7,
      },
      itemStyle: { color: language.color },
      areaStyle: props.chartType === 'area'
        ? { color: language.color, opacity: 0.37 }
        : undefined,
      emphasis: { focus: 'series' },
      animationDelay: (index) => index * 1.2,
    };
  });

  series.push({
    name: 'Commit heatmap',
    type: 'custom',
    xAxisIndex: 1,
    yAxisIndex: 1,
    clip: true,
    animation: false,
    renderItem: renderHeatCell,
    data: heatData,
  });

  const dateAxisLabel = {
    color: axisLabel,
    fontSize: 10.5,
    margin: 14,
    hideOverlap: true,
    formatter: {
      year: '{yyyy}',
      month: '{MMM} {yyyy}',
      day: '{MMM} {d}',
      hour: '{HH}:{mm}',
      minute: '{HH}:{mm}',
      second: '{HH}:{mm}:{ss}',
      millisecond: '{HH}:{mm}:{ss}.{S}',
    },
  };

  return {
    backgroundColor: 'transparent',
    animation: true,
    animationDuration: 450,
    animationEasing: 'cubicOut',
    textStyle: {
      fontFamily: 'Inter, "Avenir Next", "Segoe UI", sans-serif',
    },
    grid: [
      {
        left: layout.left,
        right: layout.right,
        top: layout.timelineTop,
        height: layout.timelineHeight,
        containLabel: false,
        outerBoundsMode: 'none',
      },
      {
        left: layout.left,
        right: layout.right,
        top: layout.heatmapTop,
        height: layout.heatmapHeight,
        containLabel: false,
        outerBoundsMode: 'none',
        tooltip: {
          trigger: 'item',
          formatter: (params) => heatTooltipFormatter(heat.cells[params?.dataIndex], sizeWord, unitWord),
        },
      },
    ],
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: tooltipBackground,
      borderColor: tooltipBorder,
      borderWidth: 1,
      padding: 0,
      extraCssText: 'border-radius: 12px; box-shadow: 0 20px 50px rgba(0,0,0,.22); overflow: hidden;',
      axisPointer: {
        type: props.chartType === 'bar' ? 'shadow' : 'line',
        lineStyle: { color: dark ? 'rgba(211, 255, 178, 0.3)' : 'rgba(32, 82, 54, 0.25)' },
        shadowStyle: { color: dark ? 'rgba(255,255,255,.025)' : 'rgba(24, 61, 43, .035)' },
      },
      formatter: tooltipFormatter,
    },
    xAxis: [
      {
        type: 'time',
        gridIndex: 0,
        boundaryGap: false,
        min: extent.min,
        max: extent.max,
        axisLine: {
          lineStyle: { color: splitLine },
        },
        axisTick: { show: false },
        axisLabel: { show: false },
        splitLine: { show: false },
      },
      {
        type: 'time',
        gridIndex: 1,
        boundaryGap: false,
        min: extent.min,
        max: extent.max,
        axisLine: {
          lineStyle: { color: splitLine },
        },
        axisTick: { show: false },
        axisLabel: dateAxisLabel,
        splitLine: {
          show: true,
          lineStyle: { color: heatSplitLine, type: 'solid' },
        },
      },
    ],
    yAxis: [
      {
        type: 'value',
        gridIndex: 0,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: axisLabel,
          fontSize: 10.5,
          formatter: (value) => formatCompact(value),
        },
        splitLine: {
          lineStyle: { color: splitLine, type: [4, 5] },
        },
      },
      {
        type: 'category',
        gridIndex: 1,
        data: HOUR_LABELS,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: axisLabel,
          fontSize: 8.5,
          interval: 3,
          margin: 10,
        },
        splitLine: {
          show: true,
          lineStyle: { color: heatSplitLine, type: 'solid' },
        },
      },
    ],
    dataZoom: [
      {
        type: 'inside',
        xAxisIndex: [0, 1],
        filterMode: 'none',
        zoomOnMouseWheel: 'shift',
        moveOnMouseMove: true,
      },
      {
        type: 'slider',
        xAxisIndex: [0, 1],
        height: layout.sliderHeight || 24,
        bottom: layout.sliderBottom ?? 8,
        borderColor: 'transparent',
        backgroundColor: dark ? 'rgba(255,255,255,.025)' : 'rgba(20,48,35,.035)',
        fillerColor: dark ? 'rgba(191, 245, 124, 0.11)' : 'rgba(52, 122, 81, 0.1)',
        dataBackground: {
          lineStyle: { color: dark ? 'rgba(208, 232, 218, 0.18)' : 'rgba(42, 75, 58, 0.2)', width: 1 },
          areaStyle: { color: dark ? 'rgba(208, 232, 218, 0.045)' : 'rgba(42, 75, 58, 0.06)' },
        },
        selectedDataBackground: {
          lineStyle: { color: dark ? 'rgba(191, 245, 124, 0.48)' : 'rgba(52, 122, 81, 0.55)', width: 1 },
          areaStyle: { color: dark ? 'rgba(191, 245, 124, 0.09)' : 'rgba(52, 122, 81, 0.08)' },
        },
        handleStyle: {
          color: dark ? '#25382e' : '#f8f5ea',
          borderColor: dark ? 'rgba(191,245,124,.55)' : 'rgba(48,108,75,.5)',
          borderWidth: 1,
        },
        moveHandleStyle: {
          color: dark ? 'rgba(191,245,124,.28)' : 'rgba(48,108,75,.25)',
        },
        textStyle: { color: axisLabel, fontSize: 9 },
        brushSelect: false,
      },
    ],
    series,
  };
}

function renderChart() {
  if (!chart) return;
  if (!props.commits.length) {
    chart.clear();
    return;
  }
  const previousZoom = chart.getOption()?.dataZoom?.[0];
  const option = buildOption();
  if (previousZoom && Number.isFinite(previousZoom.start)) {
    for (const zoom of option.dataZoom) {
      zoom.start = previousZoom.start;
      zoom.end = previousZoom.end;
    }
  }
  chart.setOption(option, { notMerge: true });
}

function resize() {
  chart?.resize();
}

onMounted(async () => {
  await nextTick();
  if (!container.value) return;
  chart = echarts.init(container.value, null, { renderer: 'canvas' });
  renderChart();
  resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(container.value);
});

watch(
  () => [props.commits, props.languages, props.metric, props.chartType, props.theme],
  () => {
    renderChart();
  },
  { deep: true },
);

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  chart?.dispose();
  chart = null;
});

function waitForPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

async function downloadPng({ backgroundColor = '#0c1713', title = 'Codebase history', subtitle = '', theme = props.theme } = {}) {
  if (!chart || !props.commits.length || !props.languages.length) return null;

  const dark = theme !== 'light';
  const axisLabel = dark ? 'rgba(207, 228, 216, 0.6)' : 'rgba(35, 52, 44, 0.66)';
  const titleColor = dark ? '#edf5ef' : '#18251f';
  const fontFamily = 'Inter, "Avenir Next", "Segoe UI", sans-serif';
  const layout = EXPORT_LAYOUT;

  const container = document.createElement('div');
  container.style.cssText = `position:fixed;left:-100000px;top:0;width:1440px;height:${layout.height}px;`;
  document.body.appendChild(container);

  let exportChart = null;
  try {
    exportChart = echarts.init(container, null, { renderer: 'canvas' });
    const option = buildOption(layout);
    option.animation = false;
    option.backgroundColor = backgroundColor;
    option.tooltip = { show: false };
    option.dataZoom = [];
    option.grid = [
      {
        left: layout.left,
        right: layout.right,
        top: layout.timelineTop,
        height: layout.timelineHeight,
        containLabel: false,
        outerBoundsMode: 'none',
      },
      {
        left: layout.left,
        right: layout.right,
        top: layout.heatmapTop,
        height: layout.heatmapHeight,
        containLabel: false,
        outerBoundsMode: 'none',
        tooltip: { show: false },
      },
    ];
    option.title = [
      {
        text: title,
        subtext: subtitle,
        left: layout.left,
        top: 24,
        itemGap: 8,
        textStyle: {
          color: titleColor,
          fontSize: 24,
          fontWeight: 500,
          fontFamily,
        },
        subtextStyle: {
          color: axisLabel,
          fontSize: 11,
          fontFamily,
        },
      },
      {
        text: 'Commit heatmap',
        subtext: 'Hour of day × date · cell color = commit count (log scale) · local time',
        left: layout.left,
        top: layout.heatmapTop - 58,
        itemGap: 4,
        textStyle: {
          color: titleColor,
          fontSize: 15,
          fontWeight: 550,
          fontFamily,
        },
        subtextStyle: {
          color: axisLabel,
          fontSize: 10,
          fontFamily,
        },
      },
    ];
    option.legend = {
      type: 'plain',
      show: true,
      left: layout.left,
      right: layout.right,
      top: 96,
      itemGap: 15,
      itemWidth: 8,
      itemHeight: 8,
      icon: 'circle',
      data: props.languages.map((language) => language.name),
      textStyle: {
        color: axisLabel,
        fontSize: 11,
        fontFamily,
      },
    };
    exportChart.setOption(option, true);
    await waitForPaint();

    return exportChart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor,
    });
  } finally {
    exportChart?.dispose();
    container.remove();
  }
}

defineExpose({ downloadPng, resize });
</script>

<template>
  <div class="history-chart-wrap">
    <div
      ref="container"
      class="history-chart"
      role="img"
      aria-label="Stacked timeline of lines by language with a commit heatmap by time of day aligned underneath"
    />
    <div v-if="heatInfo.totalCommits" class="rhythm-head" aria-hidden="true">
      <div class="rhythm-copy">
        <strong>Commit heatmap</strong>
        <span class="rhythm-sub">hour of day × date</span>
        <span class="rhythm-sep">·</span>
        <span class="rhythm-sub">color = commits</span>
        <span class="rhythm-sep">·</span>
        <span class="rhythm-sub">hover for size</span>
      </div>
      <div class="rhythm-legend">
        <span class="rhythm-legend-caption">Count · log</span>
        <span class="rhythm-legend-word">Less</span>
        <i v-for="level in 5" :key="level" class="rhythm-swatch" :class="`level-${level}`" />
        <span class="rhythm-legend-word">More</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.history-chart-wrap {
  position: relative;
}

.history-chart {
  width: 100%;
  height: 660px;
}

.rhythm-head {
  display: flex;
  position: absolute;
  z-index: 2;
  top: 314px;
  right: 18px;
  left: 46px;
  height: 18px;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  overflow: hidden;
  color: var(--text-faint);
  font-size: 9px;
  pointer-events: none;
  white-space: nowrap;
}

.rhythm-copy {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: 6px;
  overflow: hidden;
}

.rhythm-copy strong {
  flex: none;
  color: var(--text-soft);
  font-size: 10.5px;
  font-weight: 560;
  letter-spacing: -0.01em;
}

.rhythm-sub {
  overflow: hidden;
  text-overflow: ellipsis;
}

.rhythm-sep {
  opacity: 0.5;
}

.rhythm-legend {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  font-size: 8.5px;
}

.rhythm-legend-caption {
  margin-right: 2px;
  color: var(--text-muted);
  font-size: 8px;
  font-weight: 650;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.rhythm-swatch {
  display: inline-block;
  width: 11px;
  height: 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 2.5px;
}

.rhythm-swatch.level-1 {
  background: color-mix(in srgb, var(--accent) 14%, var(--panel-solid));
}

.rhythm-swatch.level-2 {
  background: color-mix(in srgb, var(--accent) 28%, var(--panel-solid));
}

.rhythm-swatch.level-3 {
  background: color-mix(in srgb, var(--accent) 46%, var(--panel-solid));
}

.rhythm-swatch.level-4 {
  background: color-mix(in srgb, var(--accent) 66%, var(--panel-solid));
}

.rhythm-swatch.level-5 {
  background: color-mix(in srgb, var(--accent) 86%, var(--panel-solid));
}

@media (max-width: 900px) {
  .rhythm-sub,
  .rhythm-sep {
    display: none;
  }
}

@media (max-width: 700px) {
  .rhythm-legend-caption,
  .rhythm-legend-word {
    display: none;
  }
}
</style>
