import type { DongStat, Stats } from './data';

export type MetricId = 'priority' | 'tempDmax' | 'tempAvg' | 'hotShare' | 'tempNight' | 'walkGap' | 'shelterPer1000' | 'pop65' | 'solo65';

export type Metric = {
  id: MetricId;
  label: string;
  unit: string;
  /** 값이 클수록 위험한지 (색이 진해지는 방향) */
  higherIsWorse: boolean;
  digits: number;
  available: (s: Stats) => boolean;
  note: (s: Stats) => string;
};

export const METRICS: Metric[] = [
  {
    id: 'priority',
    label: '종합 우선순위',
    unit: '점',
    higherIsWorse: true,
    digits: 0,
    available: (s) => s.meta.has.temp || s.meta.has.shelters,
    note: () => '낮 더위 순위와 쉼터 부족 순위를 반씩 합친 순위',
  },
  {
    id: 'tempDmax',
    label: '일 최고기온 평균',
    unit: '℃',
    higherIsWorse: true,
    digits: 1,
    available: (s) => s.meta.has.temp,
    note: (s) => `${s.meta.period} 일 최고기온 평균`,
  },
  {
    id: 'tempAvg',
    label: '평균기온',
    unit: '℃',
    higherIsWorse: true,
    digits: 1,
    available: (s) => s.meta.has.temp,
    note: (s) => `S-DoT 센서, ${s.meta.period} 1시간 평균값의 평균`,
  },
  {
    id: 'hotShare',
    label: '폭염 시간 비율',
    unit: '%',
    higherIsWorse: true,
    digits: 1,
    available: (s) => s.meta.has.temp,
    note: (s) => `${s.meta.period} 중 기온이 ${s.meta.hotThreshold}℃ 이상이었던 시간의 비율`,
  },
  {
    id: 'tempNight',
    label: '밤 최저기온 평균',
    unit: '℃',
    higherIsWorse: true,
    digits: 1,
    available: (s) => s.meta.has.temp,
    note: (s) => `${s.meta.period} 밤(18시~다음날 9시) 최저기온 평균`,
  },
  {
    id: 'walkGap',
    label: '쉼터까지 5분 넘는 땅',
    unit: '%',
    higherIsWorse: true,
    digits: 0,
    available: (s) => s.meta.has.walk,
    note: (s) => `동네 땅 중 가장 가까운 쉼터까지 걸어서 5분(직선 ${s.meta.walkMeters}m)이 넘는 곳의 비율. 85%면 동네 대부분이 쉼터에서 멀다는 뜻`,
  },
  {
    id: 'shelterPer1000',
    // 이름은 예전 그대로지만 값은 '쉼터 1곳이 맡는 어르신 수' (클수록 부족, 정수라 읽기 쉬움)
    label: '쉼터 1곳당 어르신',
    unit: '명',
    higherIsWorse: true,
    digits: 0,
    available: (s) => s.meta.has.shelters && s.meta.has.pop65,
    note: () => '65세 이상 인구 ÷ 쉼터 수 (같은 건물은 한 곳)',
  },
  {
    id: 'pop65',
    label: '65세 이상 인구',
    unit: '명',
    higherIsWorse: true,
    digits: 0,
    available: (s) => s.meta.has.pop65,
    note: () => '서울시 주민등록인구(연령별/동별) 최신 분기',
  },
  {
    id: 'solo65',
    label: '독거노인',
    unit: '명',
    higherIsWorse: true,
    digits: 0,
    available: (s) => s.meta.has.solo65,
    note: () => '서울시 독거노인 현황',
  },
];

export const metricById = (id: MetricId) => METRICS.find((m) => m.id === id)!;

export function rawValue(d: DongStat | undefined, id: Exclude<MetricId, 'priority'>): number | null {
  if (!d) return null;
  switch (id) {
    case 'tempDmax':
      return d.tempDmax ?? null;
    case 'tempAvg':
      return d.tempAvg ?? null;
    case 'hotShare':
      return d.hotShare == null ? null : d.hotShare * 100;
    case 'tempNight':
      return d.tempNight ?? null;
    case 'walkGap':
      return d.walkOutside == null ? null : d.walkOutside * 100;
    case 'pop65':
      return d.pop65;
    case 'solo65':
      return d.solo65;
    case 'shelterPer1000':
      {
        const n = d.shelters.places ?? d.shelters.total;
        // 쉼터가 0곳이면 어르신 전체를 한 곳이 맡는 것보다 나쁘게 (최댓값 쪽으로)
        return d.pop65 == null ? null : d.pop65 / Math.max(n, 0.5);
      }
  }
}

/** 값 → 0~1 백분위 (같은 값은 같은 순위) */
function percentiles(values: Map<string, number>): Map<string, number> {
  const sorted = [...values.values()].sort((a, b) => a - b);
  const n = sorted.length;
  const out = new Map<string, number>();
  for (const [k, v] of values) {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    let up = lo;
    while (up < n && sorted[up] === v) up++;
    out.set(k, n > 1 ? (lo + up - 1) / 2 / (n - 1) : 0.5);
  }
  return out;
}

export type Scored = {
  value: Map<string, number>;
  /** 0~1, 1에 가까울수록 위험 */
  risk: Map<string, number>;
  heatPct: Map<string, number>;
  gapPct: Map<string, number>;
  pct: Record<Exclude<MetricId, 'priority'>, Map<string, number>>;
  rank: string[];
  /** 순위(1부터, 같은 값은 같은 순위) */
  rankOf: Map<string, number>;
  heatRank: Map<string, number>;
  gapRank: Map<string, number>;
};

function ranks(m: Map<string, number>): Map<string, number> {
  const vals = [...m.values()].sort((a, b) => b - a);
  const out = new Map<string, number>();
  for (const [k, v] of m) out.set(k, vals.findIndex((x) => x === v) + 1);
  return out;
}

/** heatWeight: 0~1, 종합 점수에서 더위가 차지하는 비중 */
export function score(stats: Stats, metric: MetricId, heatWeight: number): Scored {
  const codes = Object.keys(stats.dongs);
  const collect = (id: Exclude<MetricId, 'priority'>) => {
    const m = new Map<string, number>();
    for (const c of codes) {
      const v = rawValue(stats.dongs[c], id);
      if (v != null && Number.isFinite(v)) m.set(c, v);
    }
    return m;
  };
  const ids: Exclude<MetricId, 'priority'>[] = ['tempDmax', 'tempAvg', 'hotShare', 'tempNight', 'walkGap', 'shelterPer1000', 'pop65', 'solo65'];
  const values = Object.fromEntries(ids.map((id) => [id, collect(id)])) as Record<Exclude<MetricId, 'priority'>, Map<string, number>>;
  const pct = Object.fromEntries(ids.map((id) => [id, percentiles(values[id])])) as Scored['pct'];

  const heatPct = pct.tempDmax;
  // 쉼터 부족: 도보 5분 밖 면적이 넓을수록 1에 가깝게.
  // 접근권 자료가 없으면 고령인구 대비 쉼터 수, 그것도 없으면 쉼터 수로
  let gapPct: Map<string, number>;
  // 쉼터 부족 = 어르신 수 대비 쉼터(건물) 수가 적은 순.
  // (도보 거리 기준은 산·공원 땅까지 '쉼터에서 먼 곳'으로 잡혀 산을 낀 동이 위로 올라와서 쓰지 않음)
  if (values.shelterPer1000.size) {
    gapPct = pct.shelterPer1000;
  } else {
    const counts = new Map(codes.map((c) => [c, stats.dongs[c].shelters.total]));
    gapPct = new Map([...percentiles(counts)].map(([k, v]) => [k, 1 - v]));
  }

  let value: Map<string, number>;
  let risk: Map<string, number>;
  if (metric === 'priority') {
    value = new Map();
    for (const c of codes) {
      const h = heatPct.get(c);
      const g = gapPct.get(c);
      if (h == null && g == null) continue;
      const w = h == null ? 0 : g == null ? 1 : heatWeight;
      value.set(c, 100 * (w * (h ?? 0) + (1 - w) * (g ?? 0)));
    }
    risk = new Map([...value].map(([k, v]) => [k, v / 100]));
  } else {
    const m = metricById(metric);
    value = values[metric];
    risk = new Map([...pct[metric]].map(([k, v]) => [k, m.higherIsWorse ? v : 1 - v]));
  }
  const rank = [...risk.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return { value, risk, heatPct, gapPct, pct, rank, rankOf: ranks(risk), heatRank: ranks(heatPct), gapRank: ranks(gapPct) };
}

export type Policy = { title: string; reason: string };

/** 회의에서 정리한 기존 정책을 동 지표에 맞춰 연결하는 규칙 */
export function policiesFor(code: string, stats: Stats, s: Scored): Policy[] {
  const d = stats.dongs[code];
  if (!d) return [];
  const out: Policy[] = [];
  const pctTxt = (p: number) => `상위 ${Math.max(1, Math.round((1 - p) * 100))}%`;
  const heat = s.heatPct.get(code);
  const gap = s.gapPct.get(code);
  const per = rawValue(d, 'shelterPer1000');
  const nightPct = s.pct.tempNight.get(code);

  if (gap != null && gap >= 0.8)
    out.push({
      title: '쉼터 추가 지정',
      reason:
        per != null
          ? `쉼터 1곳당 어르신 ${Math.round(per).toLocaleString()}명, 쉼터 부족 ${pctTxt(gap)}`
          : `동 안 쉼터 ${d.shelters.places ?? d.shelters.total}곳, 쉼터 부족 ${pctTxt(gap)}`,
    });
  // 더운 동인데 그늘막·쿨링포그가 서울 동 평균보다 적으면 설치, 더운 동이면 도로 물뿌리기
  if (heat != null && heat >= 0.8) {
    const f = d.facilities;
    if (f && (stats.meta.has.shade || stats.meta.has.fog) && f.shade + f.fog < cityAvgCooling(stats))
      out.push({
        title: '그늘막·쿨링포그 설치',
        reason: `일 최고기온 평균 ${d.tempDmax!.toFixed(1)}℃, 그늘막 ${f.shade}개·쿨링포그 ${f.fog}개`,
      });
    out.push({
      title: '도로 물뿌리기',
      reason: `일 최고기온 평균 ${d.tempDmax!.toFixed(1)}℃, 더위 ${pctTxt(heat)}`,
    });
  }
  const nightHot = nightPct ?? heat;
  if (stats.meta.has.night && d.shelters.total > 0 && d.shelters.night === 0 && nightHot != null && nightHot >= 0.6)
    out.push({
      title: '쉼터 야간 운영',
      reason:
        nightPct != null
          ? `밤 최저기온 평균 ${d.tempNight!.toFixed(1)}℃, 밤에 여는 쉼터 0곳`
          : `쉼터 ${d.shelters.total}곳 중 야간 운영 0곳, 더위 ${pctTxt(heat!)}`,
    });
  if (stats.meta.has.weekend && d.shelters.total > 0 && d.shelters.weekend === 0)
    out.push({ title: '쉼터 주말 운영', reason: `쉼터 ${d.shelters.total}곳 중 주말 운영 0곳` });
  const old = s.pct.pop65.get(code);
  const solo = s.pct.solo65.get(code);
  if ((solo != null && solo >= 0.8) || (old != null && old >= 0.8))
    out.push({
      title: '어르신 안부 확인',
      reason:
        solo != null && solo >= 0.8
          ? `독거노인 ${d.solo65?.toLocaleString()}명, ${pctTxt(solo)}`
          : `65세 이상 ${d.pop65?.toLocaleString()}명, ${pctTxt(old!)}`,
    });
  if (heat != null && heat >= 0.7 && old != null && old >= 0.6)
    out.push({ title: '쿨루프 지원', reason: `더위 ${pctTxt(heat)}, 65세 이상 인구 ${pctTxt(old)}` });
  const pri = heat != null && gap != null ? 0.5 * heat + 0.5 * gap : null;
  if (pri != null && pri >= 0.8) out.push({ title: '에너지바우처 안내', reason: '더위와 쉼터 부족이 함께 높은 동' });
  return out;
}

/** 동 하나당 그늘막+쿨링포그 평균 개수 */
let coolingAvg: number | null = null;
function cityAvgCooling(stats: Stats) {
  if (coolingAvg == null) {
    const v = Object.values(stats.dongs).map((d) => (d.facilities?.shade ?? 0) + (d.facilities?.fog ?? 0));
    coolingAvg = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  }
  return coolingAvg;
}

export function fmt(v: number | null | undefined, digits: number) {
  if (v == null || !Number.isFinite(v)) return '–';
  return v.toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}