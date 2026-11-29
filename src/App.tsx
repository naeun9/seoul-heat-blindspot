import { SheetHandle, listSnaps, detailSnaps } from './Sheet';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Loaded, ShelterType } from './data';
import { loadData } from './data';
import type { MetricId, Scored } from './metrics';
import { fmt, metricById, policiesFor, rawValue, score } from './metrics';
import MapView, { rampFor, colorFor } from './MapView';
import { NearPage, PageNav } from './NearPage';

type Tab = { id: MetricId; label: string };

/** 목록 제목: 순위가 '나쁜 쪽'부터라는 게 바로 읽히게 */
const TOP_TITLE: Partial<Record<MetricId, string>> = {
  priority: '가장 먼저 챙길 5개 동',
  tempDmax: '낮에 가장 더운 5개 동',
  tempNight: '밤에 가장 더운 5개 동',
  walkGap: '쉼터가 가장 부족한 5개 동',
  shelterPer1000: '쉼터 1곳당 어르신이 많은 5개 동',
};
const ALL_SHELTERS: Record<ShelterType, boolean> = { heat: true, climate: true, library: true };
const NO_SHELTERS: Record<ShelterType, boolean> = { heat: false, climate: false, library: false };
type HeatMode = 'day' | 'night';

export default function App() {
  const [data, setData] = useState<Loaded | 'missing' | null>(null);
  const [route, setRoute] = useState(location.hash);

  useEffect(() => {
    const on = () => setRoute(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  useEffect(() => {
    loadData()
      .then(setData)
      .catch(() => setData('missing'));
  }, []);

  if (data === null) return <div className="state">지도를 불러오는 중</div>;
  if (data === 'missing')
    return (
      <div className="state">
        <h1>분석 데이터가 없습니다</h1>
        <p>
          원자료를 raw 폴더에 넣고 <code>npm run data</code>를 실행한 뒤 다시 배포하세요.
        </p>
      </div>
    );
  if (route === '#/near') return <NearPage data={data} />;
  return <Dashboard data={data} />;
}

function Dashboard({ data }: { data: Loaded }) {
  const { stats } = data;
  const initial = new URLSearchParams(location.search).get('dong');
  const [selected, setSelectedState] = useState<string | null>(initial);
  // 같은 동을 다시 눌러도 이동하도록 누를 때마다 새 값 (코드|시각)
  const [focus, setFocusRaw] = useState<string | null>(initial);
  const setFocus = (code: string | null) => setFocusRaw(code ? `${code}|${Date.now()}` : null);
  // 휴대폰 아래 시트: 펼침 여부
  const [sheet, setSheet] = useState(0);
  const [detailLv, setDetailLv] = useState(0);
  useEffect(() => setDetailLv(0), [selected]);
  // 닫히는 동안에도 내용이 남아 있게 마지막 선택을 기억
  const lastSel = useRef<string | null>(initial);
  if (selected) lastSel.current = selected;
  const shown = selected ?? lastSel.current;
  const [metricId, setMetricId] = useState<MetricId>('priority');
  const [shelterOn, setShelterOn] = useState(false);
  // 탭마다 따로: 전체 보기 펼침 상태와 검색어
  const [allByTab, setAllByTab] = useState<Record<string, boolean>>({});
  const [queryByTab, setQueryByTab] = useState<Record<string, string>>({});
  const [heatMode, setHeatMode] = useState<HeatMode>('day');

  const heatId: MetricId = heatMode === 'day' ? 'tempDmax' : 'tempNight';
  const tabs: Tab[] = (
    [
      { id: 'priority', label: '우선 지역' },
      { id: 'tempDmax', label: '더위' },
      { id: 'shelterPer1000', label: '쉼터 부족' },
    ] as Tab[]
  ).filter((t) => metricById(t.id).available(stats));
  const tabId = tabs.some((t) => t.id === metricId) ? metricId : tabs[0].id;
  const metric = metricById(tabId === 'tempDmax' ? heatId : tabId);
  const showAll = !!allByTab[tabId];
  const setShowAll = (v: boolean) => setAllByTab((m) => ({ ...m, [tabId]: v }));
  const query = queryByTab[tabId] ?? '';
  const setQuery = (v: string) => setQueryByTab((m) => ({ ...m, [tabId]: v }));

  const scored = useMemo(() => score(stats, metric.id, 0.5), [stats, metric.id]);
  const names = useMemo(() => new Map(data.geo.features.map((f) => [f.properties.code, f.properties])), [data]);
  const usesTemp = ['priority', 'tempDmax', 'tempNight'].includes(metric.id) && stats.meta.has.temp;
  const imputed = useMemo(() => new Set(Object.entries(stats.dongs).filter(([, d]) => d.tempImputed).map(([c]) => c)), [stats]);

  const setSelected = (code: string | null) => {
    setSelectedState(code);
    const url = new URL(location.href);
    if (code) url.searchParams.set('dong', code);
    else url.searchParams.delete('dong');
    history.replaceState(null, '', url);
  };
  const pick = (code: string) => {
    setSelected(code);
    setFocus(code);
  };

  const q = query.replace(/\s/g, '');
  const list = showAll
    ? scored.rank.filter((c) => {
        if (!q) return true;
        const n = names.get(c);
        return !!n && `${n.gu}${n.dong}`.includes(q);
      })
    : scored.rank.slice(0, 5);

  return (
    <div className={selected ? 'app' : 'app closed'}>
      {/* 휴대폰: 위쪽 고정 바 (제목 + 페이지 이동) */}
      <header className="m-bar">
        <h1>서울 폭염 사각지대 지도</h1>
        <PageNav current="gap" />
      </header>
      <aside className={`panel left sheet lv${sheet}`}>
        <SheetHandle level={sheet} setLevel={setSheet} snaps={listSnaps} label="목록 높이 바꾸기" />
        <header className="brand">
          <h1>서울 폭염 사각지대 지도</h1>
        </header>
        <PageNav current="gap" />

        <div className="tabs" role="tablist" aria-label="지도에 칠할 지표" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={t.id === tabId} className={t.id === tabId ? 'on' : ''} onClick={() => setMetricId(t.id)}>
              {t.label}
            </button>
          ))}
        </div>

        <section aria-labelledby="top-h" className={showAll ? 'top all' : 'top'}>
          <div className="top-head">
            <h2 id="top-h">{showAll ? `전체 ${scored.rank.length}개 동` : TOP_TITLE[metric.id] ?? '먼저 봐야 할 5개 동'}</h2>
            <button
              className="more"
              aria-expanded={showAll}
              onClick={() => {
                setShowAll(!showAll);
                setQuery('');
              }}
            >
              {showAll ? '접기' : '전체 보기'}
            </button>
          </div>
          {showAll && (
            <input className="search" type="search" placeholder="동 이름 검색" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="동 이름 검색" />
          )}
          <ol className="rank">
            {list.map((code) => {
              const n = names.get(code);
              const v = scored.value.get(code);
              return (
                <li key={code}>
                  <button className={code === selected ? 'on' : ''} onClick={() => pick(code)}>
                    <span className="no">{scored.rankOf.get(code)}</span>
                    <i className="chip" style={{ background: colorFor(scored.risk.get(code), metric.id) }} />
                    <span className="nm">
                      {n?.dong}
                      <small>{n?.gu}</small>
                    </span>
                    {metric.id !== 'priority' && (
                      <span className="val">
                        {fmt(v, metric.digits)}
                        <small>{metric.unit}</small>
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
          {showAll && list.length === 0 && <p className="muted">'{query}'에 맞는 동이 없어요.</p>}
        </section>
        <footer className="sources">
          자료: 서울시 S-DoT·무더위쉼터·기후동행쉼터·등록인구·독거노인·그늘막·쿨링포그, 서울시 보도자료(쿨링로드), vuski/admdongkor. 기온 {stats.meta.period} 기준
        </footer>
      </aside>

      <main className="map-wrap">
          {tabId === 'tempDmax' && metricById('tempNight').available(stats) && (
            <div className={`daynight on-map ${heatMode}`} role="radiogroup" aria-label="낮 더위, 밤 더위 전환">
              <span className="thumb" aria-hidden="true" />
              <button role="radio" aria-checked={heatMode === 'day'} className={heatMode === 'day' ? 'on' : ''} onClick={() => setHeatMode('day')}>
                <SunIcon />낮
              </button>
              <button role="radio" aria-checked={heatMode === 'night'} className={heatMode === 'night' ? 'on night' : ''} onClick={() => setHeatMode('night')}>
                <MoonIcon />밤
              </button>
            </div>
          )}
        <MapView
          data={data}
          scored={scored}
          metric={metric}
          selected={selected}
          onSelect={setSelected}
          showShelters={shelterOn ? ALL_SHELTERS : NO_SHELTERS}
          focusCode={focus}
          faded={usesTemp ? imputed : null}
        />
        {stats.meta.has.shelters && (
          <div className="map-tools">
            <label className="tool">
              <input type="checkbox" checked={shelterOn} onChange={(e) => setShelterOn(e.target.checked)} />
              쉼터 위치 보기
            </label>
          </div>
        )}
        <div className="legend" aria-label="범례">
          <div className="ramp">
            {rampFor(metric.id).map((c) => (
              <span key={c} style={{ background: c }} />
            ))}
          </div>
          <div className="ramp-ends">
            <span>{metric.higherIsWorse ? '낮음' : '많음'}</span>
            <span>{metric.higherIsWorse ? '높음' : '적음'}</span>
          </div>
        </div>
      </main>

      <aside className={`panel right sheet dlv${detailLv}`} aria-live="polite" aria-hidden={!selected}>
        <SheetHandle level={detailLv} setLevel={setDetailLv} snaps={detailSnaps} label="상세 높이 바꾸기" />
        <div className="right-inner">
          {shown && (
            <Detail code={shown} data={data} scored={scored} heatMode={heatMode} active={tabId === 'priority' ? 'priority' : tabId === 'tempDmax' ? 'heat' : 'gap'} onClose={() => setSelected(null)} />
          )}
        </div>
      </aside>
    </div>
  );
}

function Detail({ code, data, scored, heatMode, active, onClose }: { code: string; data: Loaded; scored: Scored; heatMode: HeatMode; active: 'priority' | 'heat' | 'gap'; onClose: () => void }) {
  const d = data.stats.dongs[code];
  const n = data.geo.features.find((f) => f.properties.code === code)!.properties;
  const policies = policiesFor(code, data.stats, scored).slice(0, 3);
  const has = data.stats.meta.has;

  // 순위: [이름, 순위, 지금 탭인지, 옆에 붙는 값]
  const ranks: [string, number | undefined, boolean, string][] = [];
  if (has.temp && has.shelters) ranks.push(['먼저 챙길 순서', rankPriority(scored, code), active === 'priority', '']);
  if (has.temp)
    ranks.push(
      heatMode === 'day'
        ? ['낮에 더운 순서', scored.heatRank.get(code), active === 'heat', `평균 최고 ${fmt(d.tempDmax, 1)}℃`]
        : ['밤에 더운 순서', ranksOf(scored.pct.tempNight).get(code), active === 'heat', `평균 최저 ${fmt(d.tempNight, 1)}℃`],
    );
  {
    const per = rawValue(d, 'shelterPer1000');
    if (has.shelters && per != null)
      ranks.push(['쉼터 부족한 순서', scored.gapRank.get(code), active === 'gap', `1곳당 어르신 ${fmt(per, 0)}명`]);
    else if (has.shelters) ranks.push(['쉼터 부족한 순서', scored.gapRank.get(code), active === 'gap', '']);
  }

  const facts: [string, string][] = [];
  if (has.popTotal && d.popTotal != null) facts.push(['인구', `${fmt(d.popTotal, 0)}명`]);
  if (has.pop65) facts.push(['65세 이상', `${fmt(d.pop65, 0)}명`]);
  if (has.shelters) facts.push(['쉼터', `${d.shelters.places ?? d.shelters.total}곳`]);
  if (has.shade) facts.push(['그늘막', `${d.facilities?.shade ?? 0}개`]);
  if (has.fog) facts.push(['쿨링포그', `${d.facilities?.fog ?? 0}개`]);
  if (has.road && (d.facilities?.road ?? 0) > 0) facts.push(['쿨링로드', `${d.facilities!.road}곳`]);

  return (
    <div className="dt">
      <header className="dt-head">
        <div>
          <p className="dt-gu">{n.gu}</p>
          <h2 className="dt-name">{n.dong}</h2>
        </div>
        <button className="close" onClick={onClose} aria-label="선택 해제">
          닫기
        </button>
      </header>

      <section className="dt-sec">
        {(() => {
          // 지금 보고 있는 탭의 순위를 크게, 나머지 둘은 작게
          const main = ranks.find((r) => r[2]) ?? ranks[0];
          const others = ranks.filter((r) => r !== main);
          const imputed = d.tempImputed ? ' (구 평균)' : '';
          return (
            <>
              <div className={`dt-hero${active === 'heat' && heatMode === 'night' ? ' night' : ''}`}>
                <p className="k">
                  {main[0]}
                  {main[3] && <span className="t">{main[3]}{imputed}</span>}
                </p>
                <p className="v">
                  <b>{main[1] ?? '–'}</b>번째<span> / {data.geo.features.length}개 동</span>
                </p>
              </div>
              <dl className="dt-sub">
                {others.map(([k, v, , sub]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>
                      {v ? `${v}번째` : '–'}
                      {sub && <span className="t">{sub}{imputed}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          );
        })()}
      </section>

      <section className="dt-sec">
        <h3 className="dt-label">동네 현황</h3>
        <dl className="dt-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      {policies.length > 0 && (
        <section className="dt-sec">
          <h3 className="dt-label">필요한 정책</h3>
          <ul className="dt-policies">
            {policies.map((po) => (
              <li key={po.title}>{po.title}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** 종합 순위: 지금 탭과 상관없이 더위·쉼터 부족 반반 기준 */
function rankPriority(s: Scored, code: string) {
  const combo = (c: string) => 0.5 * (s.heatPct.get(c) ?? 0) + 0.5 * (s.gapPct.get(c) ?? 0);
  const mine = combo(code);
  const keys = new Set([...s.heatPct.keys(), ...s.gapPct.keys()]);
  let higher = 0;
  for (const k of keys) if (combo(k) > mine) higher++;
  return higher + 1;
}

function ranksOf(pct: Map<string, number>) {
  const out = new Map<string, number>();
  for (const [k, v] of pct) {
    let higher = 0;
    for (const x of pct.values()) if (x > v) higher++;
    out.set(k, higher + 1);
  }
  return out;
}

function SunIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none" />
      <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor" />
    </svg>
  );
}