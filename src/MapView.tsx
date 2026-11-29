import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { cartoTiles } from './tiles';
import 'leaflet/dist/leaflet.css';
import type { Loaded, ShelterType } from './data';
import { SHELTER_LABEL } from './data';
import type { Metric, Scored } from './metrics';
import { fmt } from './metrics';

export const RAMP = ['#FFF2C7', '#FDD08A', '#F9A65C', '#EE7140', '#D23D26', '#8F1A12'];
/** 밤 더위: 열대야 느낌의 자주·와인 계열 (진할수록 심함) */
export const RAMP_NIGHT = ['#F8E9EF', '#F0C3D6', '#E293B9', '#C9609B', '#9A3279', '#5C164F'];
export const rampFor = (metricId: string) => (metricId === 'tempNight' ? RAMP_NIGHT : RAMP);
export const SHELTER_COLOR: Record<ShelterType, string> = {
  heat: '#2AA4E6',
  climate: '#2F57B0',
  library: '#6B47A3',
};
const NO_DATA = '#D9DDDA';

export function colorFor(risk: number | undefined, metricId = '') {
  if (risk == null) return NO_DATA;
  const ramp = rampFor(metricId);
  return ramp[Math.min(ramp.length - 1, Math.floor(risk * ramp.length))];
}

type Props = {
  data: Loaded;
  scored: Scored;
  metric: Metric;
  selected: string | null;
  onSelect: (code: string | null) => void;
  showShelters: Record<ShelterType, boolean>;
  focusCode: string | null;
  faded: Set<string> | null;
};

/** 오른쪽 상세 패널은 지도 위에 겹쳐 열리므로, 동으로 이동할 때 그만큼 비켜서 가운데 맞춤 */
const panelW = () => {
  const el = document.querySelector('.panel.right') as HTMLElement | null;
  return el && window.innerWidth > 960 ? el.offsetWidth : 0;
};
/** 휴대폰: 아래 시트(상세가 열려 있으면 상세, 아니면 목록)가 가리는 높이 */
export const sheetH = () => {
  if (window.innerWidth > 960) return 0;
  const open = !document.querySelector('.app.closed');
  const el = document.querySelector(open ? '.panel.right' : '.panel.left') as HTMLElement | null;
  return el ? el.offsetHeight : 0;
};

export default function MapView({ data, scored, metric, selected, onSelect, showShelters, focusCode, faded }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const dongLayer = useRef<L.GeoJSON | null>(null);
  const shelterLayers = useRef<Record<ShelterType, L.LayerGroup> | null>(null);
  const byCode = useRef(new Map<string, L.Path>());
  const dotsByCode = useRef(new Map<string, L.CircleMarker[]>());
  const dotR = useRef(2.2);
  const latest = useRef({ scored, metric, selected, onSelect });
  const pendingFly = useRef<L.LatLngBounds | null>(null);
  const flyTimer = useRef<number | undefined>(undefined);
  /** 이번 선택으로 패널이 닫혀 있다가 열리는 중인지 */
  const opening = useRef(false);
  /** 동으로 이동: 동 전체가 보이게, 최소 13단계 (이미 더 확대돼 있으면 그대로), 오른쪽 패널만큼 비켜서 */
  const flyTo = (b: L.LatLngBounds) => {
    const m = map.current;
    if (!m) return;
    m.stop();
    // 부드럽게 이동하되(fitBounds 애니메이션), 패널이 미끄러지는 동안은 기다렸다가 시작
    const go = () =>
      m.fitBounds(b, { maxZoom: Math.max(m.getZoom(), 13), paddingTopLeft: [40, 60], paddingBottomRight: [panelW() + 40, sheetH() + 40], animate: true, duration: 0.45, easeLinearity: 0.3 });
    // 패널이 막 열리는 중이면 미끄러짐이 끝난 뒤에 이동 (동시에 하면 둘 다 끊겨 보임)
    clearTimeout(flyTimer.current);
    if (opening.current) flyTimer.current = window.setTimeout(go, 330);
    else go();
  };
  latest.current = { scored, metric, selected, onSelect };

  // 지도 생성 (한 번)
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, minZoom: 10, maxZoom: 17, preferCanvas: true }).setView([37.5665, 126.978], 11);
    L.control.zoom({ position: 'topright' }).addTo(m);
    new ResizeObserver(() => m.invalidateSize({ pan: false })).observe(el.current);
    L.tileLayer(cartoTiles('light_nolabels'), {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
    }).addTo(m);
    m.createPane('labels');
    m.getPane('labels')!.style.zIndex = '450';
    m.getPane('labels')!.style.pointerEvents = 'none';
    L.tileLayer(cartoTiles('light_only_labels'), { subdomains: 'abcd', pane: 'labels' }).addTo(m);

    const layer = L.geoJSON(data.geo, {
      style: () => ({ weight: 0.6, color: '#ffffff', fillOpacity: 0.82 }),
      onEachFeature: (f, lyr) => {
        const p = f.properties;
        byCode.current.set(p.code, lyr as L.Path);
        lyr.on({
          click: () => {
            // 이동은 색·테두리를 다 바꾼 뒤에 시작 (움직이는 중에 다시 그리면 지도가 튐)
            pendingFly.current = (lyr as L.Polygon).getBounds();
            latest.current.onSelect(p.code);
          },
          mouseover: (e) => {
            const { scored: s, metric: mt } = latest.current;
            const v = s.value.get(p.code);
            const r = s.rankOf.get(p.code);
            const line = mt.id === 'priority' ? (r ? `먼저 챙길 순서 ${r}번째` : '자료 없음') : `${mt.label} ${fmt(v, mt.digits)}${v == null ? '' : mt.unit}`;
            (e.target as L.Path).setStyle({ weight: 2, color: '#1A2420' });
            lyr
              .bindTooltip(`<b>${p.gu} ${p.dong}</b><br>${line}`, {
                sticky: true,
                className: 'dong-tip',
              })
              .openTooltip();
          },
          mouseout: (e) => {
            const sel = latest.current.selected === p.code;
            (e.target as L.Path).setStyle(sel ? { weight: 2.5, color: '#1A2420' } : { weight: 0.6, color: '#ffffff' });
          },
        });
      },
    }).addTo(m);
    // 휴대폰에선 아래 목록 시트를 피해서 서울 전체를 맞춤
    m.fitBounds(layer.getBounds(), { paddingTopLeft: [12, 12], paddingBottomRight: [12, sheetH() + 12] });

    const groups = { heat: L.layerGroup(), climate: L.layerGroup(), library: L.layerGroup() } as Record<ShelterType, L.LayerGroup>;
    for (const f of data.shelters.features) {
      const p = f.properties;
      const [lon, lat] = f.geometry.coordinates;
      const dot = L.circleMarker([lat, lon], {
        radius: 2.4,
        weight: 1,
        color: '#ffffff',
        fillColor: SHELTER_COLOR[p.type],
        fillOpacity: 1,
        // 동 경계와 같은 캔버스에 그려야 점 사이 빈 곳을 눌러도 동이 선택됨
        // (다른 pane이면 그 캔버스가 지도 전체를 덮어 동 클릭을 가로챔)
      })
        .bindTooltip(`<b>${p.name || SHELTER_LABEL[p.type]}</b><br>${SHELTER_LABEL[p.type]}${p.hours ? ` · ${p.hours}` : ''}`, { className: 'dong-tip shelter-tip', direction: 'top', offset: [0, -8] })
        // 마우스를 올리면 점을 키워서 어느 점인지 보이게
        .on('mouseover', () => {
          dot.setRadius(dotR.current + 4).setStyle({ weight: 2 });
          dot.bringToFront();
        })
        .on('mouseout', () => dot.setRadius(dotR.current).setStyle({ weight: 1 }))
        .on('click', () => {
          const code = p.code;
          if (code) latest.current.onSelect(code);
        })
        .addTo(groups[p.type]);
      if (p.code) {
        const arr = dotsByCode.current.get(p.code) ?? [];
        arr.push(dot);
        dotsByCode.current.set(p.code, arr);
      }
    }
    const resize = () => {
      const r = m.getZoom() <= 11 ? 2.2 : m.getZoom() <= 13 ? 3.2 : 4.5;
      dotR.current = r;
      Object.values(groups).forEach((g) => g.eachLayer((l) => (l as L.CircleMarker).setRadius(r)));
    };
    m.on('zoomend', resize);
    resize();
    shelterLayers.current = groups;
    dongLayer.current = layer;
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, [data]);

  // 색칠
  const styleOf = (code: string) => ({
    fillColor: colorFor(latest.current.scored.risk.get(code), latest.current.metric.id),
    fillOpacity: fadedRef.current?.has(code) ? 0.42 : 0.82,
    weight: code === selRef.current ? 2.5 : 0.6,
    color: code === selRef.current ? '#1A2420' : '#ffffff',
  });
  const fadedRef = useRef(faded);
  fadedRef.current = faded;
  const selRef = useRef(selected);

  /** 선택한 동을 맨 앞으로 올리고, 그 동 안의 쉼터 점만 다시 그 위로 (전체 점을 건드리면 느려짐) */
  const raiseSelected = () => {
    const code = selRef.current;
    if (!code) return;
    byCode.current.get(code)?.bringToFront();
    const m = map.current;
    for (const d of dotsByCode.current.get(code) ?? []) if (m?.hasLayer(d)) d.bringToFront();
  };

  // 색이 바뀌는 경우(탭·데이터): 전체 다시 칠하기
  useEffect(() => {
    for (const [code, lyr] of byCode.current) lyr.setStyle(styleOf(code));
    raiseSelected();
  }, [scored, faded]);

  // 선택만 바뀌는 경우: 이전·새 동 두 개만 다시 칠하고 이동
  useEffect(() => {
    const prev = selRef.current;
    opening.current = !prev && !!selected;
    selRef.current = selected;
    if (prev && prev !== selected) byCode.current.get(prev)?.setStyle(styleOf(prev));
    if (selected) byCode.current.get(selected)?.setStyle(styleOf(selected));
    raiseSelected();
    if (pendingFly.current) {
      flyTo(pendingFly.current);
      pendingFly.current = null;
    }
  }, [selected]);

  // 쉼터 표시
  useEffect(() => {
    const m = map.current;
    const g = shelterLayers.current;
    if (!m || !g) return;
    (Object.keys(g) as ShelterType[]).forEach((t) => {
      if (showShelters[t]) g[t].addTo(m);
      else g[t].remove();
    });
    raiseSelected();
  }, [showShelters]);

  // 목록에서 고른 동으로 이동
  useEffect(() => {
    if (!focusCode || !map.current || !dongLayer.current) return;
    const target = focusCode.split('|')[0];
    dongLayer.current.eachLayer((lyr) => {
      const p = (lyr as L.GeoJSON & { feature: GeoJSON.Feature<GeoJSON.Geometry, { code: string }> }).feature.properties;
      if (p.code === target) flyTo((lyr as L.Polygon).getBounds());
    });
  }, [focusCode]);

  return <div ref={el} className="map" role="region" aria-label="서울 행정동 지도" />;
}