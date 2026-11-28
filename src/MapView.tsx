import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Loaded, ShelterType } from './data';
import { SHELTER_LABEL } from './data';
import type { Metric, Scored } from './metrics';
import { fmt } from './metrics';

export const RAMP = ['#FFF2C7', '#FDD08A', '#F9A65C', '#EE7140', '#D23D26', '#8F1A12'];
export const SHELTER_COLOR: Record<ShelterType, string> = {
  heat: '#2AA4E6',
  climate: '#2F57B0',
  library: '#6B47A3',
};
const NO_DATA = '#D9DDDA';

export function colorFor(risk: number | undefined) {
  if (risk == null) return NO_DATA;
  return RAMP[Math.min(RAMP.length - 1, Math.floor(risk * RAMP.length))];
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

export default function MapView({ data, scored, metric, selected, onSelect, showShelters, focusCode, faded }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const dongLayer = useRef<L.GeoJSON | null>(null);
  const shelterLayers = useRef<Record<ShelterType, L.LayerGroup> | null>(null);
  const latest = useRef({ scored, metric, selected, onSelect });
  latest.current = { scored, metric, selected, onSelect };

  // 지도 생성 (한 번)
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, minZoom: 10, maxZoom: 17, preferCanvas: true }).setView([37.5665, 126.978], 11);
    L.control.zoom({ position: 'topright' }).addTo(m);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
    }).addTo(m);
    m.createPane('labels');
    m.getPane('labels')!.style.zIndex = '450';
    m.getPane('labels')!.style.pointerEvents = 'none';
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{r}.png', { subdomains: 'abcd', pane: 'labels' }).addTo(m);

    const layer = L.geoJSON(data.geo, {
      style: () => ({ weight: 0.6, color: '#ffffff', fillOpacity: 0.82 }),
      onEachFeature: (f, lyr) => {
        const p = f.properties;
        lyr.on({
          click: () => latest.current.onSelect(p.code),
          mouseover: (e) => {
            const { scored: s, metric: mt } = latest.current;
            const v = s.value.get(p.code);
            const r = s.rankOf.get(p.code);
            const line = mt.id === 'priority' ? (r ? `종합 ${r}위` : '자료 없음') : `${mt.label} ${fmt(v, mt.digits)}${v == null ? '' : mt.unit}`;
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
    m.fitBounds(layer.getBounds(), { padding: [12, 12] });

    const groups = { heat: L.layerGroup(), climate: L.layerGroup(), library: L.layerGroup() } as Record<ShelterType, L.LayerGroup>;
    for (const f of data.shelters.features) {
      const p = f.properties;
      const [lon, lat] = f.geometry.coordinates;
      L.circleMarker([lat, lon], {
        radius: 2.4,
        weight: 1,
        color: '#ffffff',
        fillColor: SHELTER_COLOR[p.type],
        fillOpacity: 1,
        pane: 'markerPane',
      })
        .bindTooltip(`<b>${p.name || SHELTER_LABEL[p.type]}</b><br>${SHELTER_LABEL[p.type]}${p.hours ? ` · ${p.hours}` : ''}`, { className: 'dong-tip' })
        .addTo(groups[p.type]);
    }
    const resize = () => {
      const r = m.getZoom() <= 11 ? 2.2 : m.getZoom() <= 13 ? 3.2 : 4.5;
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
  useEffect(() => {
    dongLayer.current?.eachLayer((lyr) => {
      const p = (lyr as L.GeoJSON & { feature: GeoJSON.Feature<GeoJSON.Geometry, { code: string }> }).feature.properties;
      const sel = p.code === selected;
      (lyr as L.Path).setStyle({
        fillColor: colorFor(scored.risk.get(p.code)),
        fillOpacity: faded?.has(p.code) ? 0.42 : 0.82,
        weight: sel ? 2.5 : 0.6,
        color: sel ? '#1A2420' : '#ffffff',
      });
      if (sel) (lyr as L.Path).bringToFront();
    });
  }, [scored, selected, faded]);

  // 쉼터 표시
  useEffect(() => {
    const m = map.current;
    const g = shelterLayers.current;
    if (!m || !g) return;
    (Object.keys(g) as ShelterType[]).forEach((t) => {
      if (showShelters[t]) g[t].addTo(m);
      else g[t].remove();
    });
  }, [showShelters]);

  // 목록에서 고른 동으로 이동
  useEffect(() => {
    if (!focusCode || !map.current || !dongLayer.current) return;
    dongLayer.current.eachLayer((lyr) => {
      const p = (lyr as L.GeoJSON & { feature: GeoJSON.Feature<GeoJSON.Geometry, { code: string }> }).feature.properties;
      if (p.code === focusCode) map.current!.flyToBounds((lyr as L.Polygon).getBounds(), { maxZoom: 13, duration: 0.6 });
    });
  }, [focusCode]);

  return <div ref={el} className="map" role="region" aria-label="서울 행정동 지도" />;
}