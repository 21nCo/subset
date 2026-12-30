<!-- A quota trend on the kit's colours, also for a balance and for spend by day. Dashed lines mark each reset and top-up. -->
<script lang="ts">
  import { onMount } from 'svelte'; import * as echarts from 'echarts/core'; import { CustomChart, LineChart, type CustomSeriesOption } from 'echarts/charts'; import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'; import { SVGRenderer } from 'echarts/renderers';
  import { dayLabel, dayText, daysHeld } from './graphs.js';
  import { amount, usd } from './model.js'; import type { Trend } from './trend.js';
  echarts.use([CustomChart, LineChart, GridComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);
  let { trend, name, height = 104 }: { trend: Trend; /** Whose trend, for a screen reader. */ name: string; height?: number } = $props();
  let element: HTMLDivElement | undefined = $state(); let chart: echarts.ECharts | undefined; let theme = $state(0);
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
  const COLOURS = ['--ui-usage-s1', '--ui-usage-s2', '--ui-usage-s3', '--ui-usage-s4'];
  /** The kit's colours as the browser resolves them, since the chart can't read a variable. */
  const colours = (node: HTMLElement) => {
    const probe = document.createElement('i');
    node.append(probe);
    const forced = matchMedia('(forced-colors: active)').matches;
    if (forced) probe.style.forcedColorAdjust = 'none';
    const read = (token: string) => {
      probe.style.color = token.startsWith('--') ? `var(${token})` : token;
      return getComputedStyle(probe).color;
    };
    const out = {
      text: read(forced ? 'CanvasText' : '--ui-color-text-muted'),
      line: read(forced ? 'GrayText' : '--ui-color-border-default'),
      surface: read(forced ? 'Canvas' : '--ui-color-surface-overlay'),
      ink: read(forced ? 'CanvasText' : '--ui-color-text-primary'),
      bad: read(forced ? 'LinkText' : '--ui-color-danger-solid'),
      lines: (forced ? ['CanvasText', 'Highlight', 'LinkText', 'VisitedText'] : COLOURS).map(read),
    };
    probe.remove();
    return out;
  };
  const value = (input: number) => trend.unit === '%' ? `${input}%` : trend.unit === 'USD' ? usd(input) : amount(input, trend.unit);
  const axis = (input: number) => trend.unit === '%' ? `${input}%` : `${input < 0 ? '−' : ''}${trend.unit === 'USD' ? '$' : ''}${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.abs(input))}`;
  const known = $derived(trend.series.flatMap((item) => item.points.flatMap((point) => point[1] === null ? [] : [point[1]]))); const below = $derived(Math.min(0, ...known));
  /** Red below zero. The gradient spans the line from its highest to its lowest value, with a hard step at zero. */
  const owed = (c: ReturnType<typeof colours>) => { const top = Math.max(...known); if (below >= 0) return undefined; if (top <= 0) return c.bad; const at = top / (top - below); return new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: c.lines[0] }, { offset: at, color: c.lines[0] }, { offset: at, color: c.bad }, { offset: 1, color: c.bad }]); };

  // The width belongs to the observation interval. A missing day alone never widens a bar.
  function spendBars(c: ReturnType<typeof colours>): CustomSeriesOption {
    const days = trend.days!;
    const past = days.map((day) => day.amount);
    const { points, name } = trend.series[0];
    return {
      type: 'custom', name, data: points, encode: { x: 0, y: 1 },
      renderItem({ dataIndex }, api) {
        const day = days[dataIndex];
        if (day.amount === null) return null;
        const start = Math.max(0, dataIndex + 1 - daysHeld(past, dataIndex, days));
        const [x, y] = api.coord([points[dataIndex][0], day.amount]);
        const [first, bottom] = api.coord([points[start][0], 0]);
        const half = (api.coord([points[1][0], 0])[0] - api.coord([points[0][0], 0])[0]) * .29;
        return { type: 'rect', shape: { x: first - half, y, width: x - first + 2 * half, height: bottom - y, r: [2, 2, 0, 0] },
          style: { fill: c.lines[0], opacity: day.today ? .45 : 1 } };
      },
    };
  }

  function render() {
    if (!element?.clientWidth) return;
    chart ??= echarts.init(element, undefined, { renderer: 'svg' }); const c = colours(element); const percent = trend.kind === 'percent'; const bars = trend.kind === 'bars'; const days = trend.days;
    const label = (at: number, short = false) => {
      const day = days?.[trend.series[0].points.findIndex(([time]) => time === at)];
      return !day ? '' : short ? weekday.format(Date.parse(day.date)) : dayLabel(day.date);
    };
    const tip = (params: { dataIndex: number }[]) => {
      if (!params.length) return '';
      const day = days?.[params[0].dataIndex];
      if (!day) return '';
      const held = bars && days?.find((entry) => entry.fromDate && entry.fromDate <= day.date && day.date <= entry.date);
      return dayText(held || day, trend.unit === '%' ? 'USD' : trend.unit).split(' · ').join('<br>');
    };
    chart.setOption({
      animation: false, color: c.lines, grid: { left: percent ? 30 : 38, right: 6, top: 8, bottom: 20 },
      tooltip: { trigger: 'axis', confine: true, formatter: percent ? undefined : tip, transitionDuration: 0, backgroundColor: c.surface, borderColor: c.line, textStyle: { color: c.ink, fontSize: 12, fontFamily: 'inherit' }, valueFormatter: (input: unknown) => typeof input === 'number' ? value(input) : 'No reading', axisPointer: { type: bars ? 'none' : 'line', lineStyle: { color: c.line }, label: percent ? undefined : { formatter: ({ value: at }: { value: unknown }) => label(Number(at)) } } },
      xAxis: { type: 'time', min: trend.start, max: trend.end, minInterval: percent ? undefined : 86_400_000, axisLine: { onZero: false, lineStyle: { color: c.line } }, axisTick: { show: false }, axisLabel: { color: c.text, fontSize: 10, hideOverlap: true, customValues: percent ? undefined : trend.series[0].points.map(([at]) => at), formatter: percent ? { day: '{ee}', hour: '{HH}:{mm}' } : (at: number) => label(at, true) }, splitLine: { show: false } },
      yAxis: { type: 'value', ...(percent ? { min: 0, max: 100, interval: 50 } : { min: below < 0 ? undefined : 0, splitNumber: 2 }), axisLabel: { color: c.text, fontSize: 10, formatter: axis, hideOverlap: true }, splitLine: { lineStyle: { color: c.line, type: 'dashed' } } },
      series: bars ? [spendBars(c)] : trend.series.map((item, index) => ({
        name: item.name, type: 'line', data: below < 0 ? item.points.map(([at, input]) => ({ value: [at, input], itemStyle: { color: input !== null && input < 0 ? c.bad : c.lines[0] } })) : item.line ?? item.points, showSymbol: item.points.length < 9, symbol: 'circle', symbolSize: 4, connectNulls: false,
        lineStyle: { width: 1.6, color: owed(c) }, areaStyle: trend.series.length === 1 ? { opacity: .08, origin: 0 } : undefined,
        ...(index === 0 && trend.marks.length ? { markLine: { silent: true, symbol: 'none', animation: false, lineStyle: { color: c.text, type: 'dashed', width: 1 }, label: { position: 'insideEndTop', color: c.text, fontSize: 9, formatter: ({ data }: { data: { text: string } }) => data.text }, data: trend.marks.map(({ at, text }) => ({ xAxis: at, text })) } } : {}),
      })),
    }, true);
    // Whole pixels, rounded down: the library rounds up, and a wider drawing than its place would overflow it.
    chart.resize({ width: Math.floor(parseFloat(getComputedStyle(element).width)) });
  }
  onMount(() => {
    const again = () => { theme++; }; const media = matchMedia('(prefers-color-scheme: dark)'); media.addEventListener('change', again); const look = new MutationObserver(again); const root = element?.closest('.ui-root'); if (root) look.observe(root, { attributes: true, attributeFilter: ['data-ui-mode', 'data-ui-scheme'] });
    const forced = matchMedia('(forced-colors: active)'); forced.addEventListener('change', again);
    const size = new ResizeObserver(() => { if (element?.clientWidth) render(); }); if (element) size.observe(element);
    return () => { media.removeEventListener('change', again); forced.removeEventListener('change', again); look.disconnect(); size.disconnect(); chart?.dispose(); chart = undefined; };
  });
  $effect(() => { void theme; void trend; void height; render(); });
  const marks = $derived(trend.marks.map((mark) => `${mark.text || 'Reset'} ${new Date(mark.at).toLocaleString()}`).join('. '));
</script>

<div bind:this={element} style:height={`${height}px`} role="img" aria-label={`${name} trend, ${trend.kind === 'bars' ? trend.series[0].name + ', ' : ''}${trend.label}. ${trend.text ?? ''} ${marks}`}></div>

<style>
  div { width: 100%; }
  @media (forced-colors: active) { div { forced-color-adjust: none; } }
</style>
