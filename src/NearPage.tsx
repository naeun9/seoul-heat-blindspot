import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Geometry } from 'geojson';
import type { Loaded, ShelterProps, ShelterType } from './data';
import { SHELTER_LABEL } from './data';
import { SHELTER_COLOR } from './MapView';

const WALK_M_PER_MIN = 75;
const MAP_PICK = '지도에서 고른 위치';
const SEOUL: L.LatLngTuple = [37.5665, 126.978];

type Origin = { lat: number; lon: number; label: string } | null;
type Hit = { p: ShelterProps; lat: number; lon: number; m: number };
type Place = { key: string; name: string; sub: string; lat: number; lon: number };

/** 위치 → 가까운 쉼터 3곳 */
function useNearest(data: Loaded) {
  const [origin, setOrigin] = useState<Origin>(null);
  const nearest: Hit[] = useMemo(() => {
    if (!origin) return [];
    return data.shelters.features
      .map((f) => {
        const [lon, lat] = f.geometry.coordinates;
        return { p: f.properties, lat, lon, m: distM(origin.lat, origin.lon, lat, lon) };
      })
      .sort((a, b) => a.m - b.m)
      .slice(0, 3);
  }, [origin, data]);
  return { origin, setOrigin, nearest };
}

/* ---------------- 위치 검색: 동 이름(내장) + 카카오 장소·주소(키 있을 때) ---------------- */
const KAKAO_KEY = import.meta.env.VITE_KAKAO_JS_KEY as string | undefined;
const norm = (t: string) => t.replace(/\s+/g, '').toLowerCase();

function useDongIndex(data: Loaded): Place[] {
  return useMemo(
    () =>
      data.geo.features.map((f) => {
        const [lat, lon] = centroid(f.geometry);
        return { key: f.properties.code, name: f.properties.dong, sub: `서울 ${f.properties.gu}`, lat, lon };
      }),
    [data],
  );
}

function usePlaceSearch(q: string, dongs: Place[]) {
  const [kakao, setKakao] = useState<Place[]>([]);
  const local = useMemo(() => {
    const k = norm(q);
    if (!k) return [];
    return dongs
      .filter((d) => norm(d.name).includes(k) || norm(d.sub + d.name).includes(k))
      .sort((a, b) => Number(!norm(a.name).startsWith(k)) - Number(!norm(b.name).startsWith(k)))
      .slice(0, 6);
  }, [q, dongs]);

  useEffect(() => {
    setKakao([]);
    if (!KAKAO_KEY || q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      kakaoSearch(q.trim())
        .then((r) => live && setKakao(r))
        .catch(() => live && setKakao([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  return [...local, ...kakao].slice(0, 8);
}

let kakaoReady: Promise<any> | null = null;
function loadKakao(): Promise<any> {
  if (kakaoReady) return kakaoReady;
  kakaoReady = new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KAKAO_KEY}&libraries=services&autoload=false`;
    s.onload = () => (window as any).kakao.maps.load(() => ok((window as any).kakao));
    s.onerror = () => {
      kakaoReady = null;
      fail(new Error('kakao sdk'));
    };
    document.head.appendChild(s);
  });
  return kakaoReady;
}

async function kakaoSearch(q: string): Promise<Place[]> {
  const kakao = await loadKakao();
  const svc = kakao.maps.services;
  const inSeoulAddr = (a: string) => a.startsWith('서울');
  const keyword = new Promise<Place[]>((ok) =>
    new svc.Places().keywordSearch(
      q,
      (rows: any[], status: string) =>
        ok(
          status === svc.Status.OK
            ? rows
                .filter((r) => inSeoulAddr(r.address_name))
                .map((r) => ({ key: 'k' + r.id, name: r.place_name, sub: r.road_address_name || r.address_name, lat: +r.y, lon: +r.x }))
            : [],
        ),
      { rect: '126.76,37.42,127.19,37.72', size: 5 },
    ),
  );
  const address = new Promise<Place[]>((ok) =>
    new svc.Geocoder().addressSearch(q, (rows: any[], status: string) =>
      ok(
        status === svc.Status.OK
          ? rows
              .filter((r) => inSeoulAddr(r.address_name))
              .slice(0, 3)
              .map((r, i) => ({ key: 'a' + i + r.address_name, name: r.road_address?.address_name || r.address_name, sub: '주소', lat: +r.y, lon: +r.x }))
          : [],
      ),
    ),
  );
  const [a, k] = await Promise.all([address, keyword]);
  return [...a, ...k];
}

function PlaceSearch({ data, origin, onPick }: { data: Loaded; origin: Origin; onPick: (p: Place) => void }) {
  const dongs = useDongIndex(data);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const results = usePlaceSearch(q, dongs);
  useEffect(() => {
    if (origin?.label === MAP_PICK) setQ('');
  }, [origin]);
  const pick = (p: Place) => {
    onPick(p);
    setQ(p.name);
    setOpen(false);
  };
  return (
    <div className="place-search">
      <label htmlFor="place-q">어디서 출발해요?</label>
      <input
        id="place-q"
        type="search"
        autoComplete="off"
        placeholder={KAKAO_KEY ? '주소, 역, 건물 이름' : '동 이름 (예: 청파동)'}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!results.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, results.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(results[active]);
          }
        }}
      />
      {open && q.trim() && (
        <ul className="place-results" role="listbox">
          {results.length === 0 ? (
            <li className="none">찾는 곳이 없어요. 지도에서 직접 눌러 주세요.</li>
          ) : (
            results.map((r, i) => (
              <li key={r.key} role="option" aria-selected={i === active}>
                <button onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r)}>
                  <b>{r.name}</b>
                  <small>{r.sub}</small>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

const dist = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`);
const walkMin = (m: number) => Math.max(1, Math.round(m / WALK_M_PER_MIN));
function kakaoRoute(o: NonNullable<Origin>, h: Hit) {
  const name = encodeURIComponent(h.p.name || SHELTER_LABEL[h.p.type]);
  return `https://map.kakao.com/link/from/${encodeURIComponent('출발')},${o.lat},${o.lon}/to/${name},${h.lat},${h.lon}`;
}

/* ---------------- 내 주변 쉼터: 왼쪽 메뉴 · 지도 · 오른쪽 결과 ---------------- */
export function NearPage({ data }: { data: Loaded }) {
  const n = useNearest(data);
  const [first, ...rest] = n.nearest;
  return (
    <div className="app">
      <aside className="panel left">
        <header className="brand">
          <h1>서울 폭염 사각지대 지도</h1>
          <p>더운데 쉼터가 부족한 동네를 찾아요</p>
        </header>
        <PageNav current="near" />
        <section className="near-side">
          <PlaceSearch data={data} origin={n.origin} onPick={(p) => n.setOrigin({ lat: p.lat, lon: p.lon, label: p.name })} />
          <p className="note">지도를 눌러서 고를 수도 있어요.</p>
        </section>
        <section className="type-count-sec">
          <h2>서울 쉼터 {data.shelters.features.length.toLocaleString()}곳</h2>
          <ul className="type-count">
            {(Object.keys(SHELTER_LABEL) as ShelterType[])
              .map((t) => [t, data.shelters.features.filter((f) => f.properties.type === t).length] as const)
              .filter(([, c]) => c > 0)
              .map(([t, c]) => (
                <li key={t}>
                  <i style={{ background: SHELTER_COLOR[t] }} />
                  {SHELTER_LABEL[t]}
                  <span>{c.toLocaleString()}</span>
                </li>
              ))}
          </ul>
        </section>
      </aside>

      <main className="map-wrap">
        <NearMap data={data} origin={n.origin} nearest={n.nearest} onPick={(lat, lon) => n.setOrigin({ lat, lon, label: MAP_PICK })} zoomAt="topright" />
      </main>

      <aside className="panel right" aria-live="polite">
        {!n.origin || !first ? (
          <div className="empty">
            <p>출발 위치를 찾거나 지도를 누르면 가장 가까운 쉼터 3곳이 여기에 나와요.</p>
          </div>
        ) : (
          <div className="near-result">
            <p className="gu">{n.origin.label}에서 가장 가까운 곳</p>
            <h2>{first.p.name || SHELTER_LABEL[first.p.type]}</h2>
            <p className="nr-dist">
              {dist(first.m)}
              <span>걸어서 약 {walkMin(first.m)}분</span>
            </p>
            <p className="near-type">
              <i style={{ background: SHELTER_COLOR[first.p.type] }} />
              {SHELTER_LABEL[first.p.type]}
              {first.p.hours && ` · ${first.p.hours}`}
            </p>
            {first.p.addr && <p className="near-addr">{first.p.addr}</p>}
            <a className="route" href={kakaoRoute(n.origin, first)} target="_blank" rel="noreferrer">
              카카오맵 길찾기
            </a>

            {rest.length > 0 && (
              <>
                <h3>그다음 가까운 곳</h3>
                <ul className="nr-rest">
                  {rest.map((h, i) => (
                    <li key={i}>
                      <span className="near-no small">{i + 2}</span>
                      <span className="nr-name">
                        {h.p.name || SHELTER_LABEL[h.p.type]}
                        <small>{SHELTER_LABEL[h.p.type]}</small>
                      </span>
                      <a href={kakaoRoute(n.origin!, h)} target="_blank" rel="noreferrer">
                        {dist(h.m)}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="note nr-foot">거리는 직선거리 기준이에요.</p>
          </div>
        )}
      </aside>
    </div>
  );
}

export function PageNav({ current }: { current: 'gap' | 'near' }) {
  return (
    <nav className="page-nav" aria-label="페이지">
      <a href="#/" aria-current={current === 'gap' ? 'page' : undefined}>
        사각지대 지도
      </a>
      <a href="#/near" aria-current={current === 'near' ? 'page' : undefined}>
        내 주변 쉼터
      </a>
    </nav>
  );
}

/* ---------------- 공통 지도 ---------------- */
function NearMap({
  data,
  origin,
  nearest,
  onPick,
  zoomAt = 'bottomright',
}: {
  data: Loaded;
  origin: Origin;
  nearest: Hit[];
  onPick: (lat: number, lon: number) => void;
  zoomAt?: L.ControlPosition;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const top = useRef<L.LayerGroup | null>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, minZoom: 10, maxZoom: 18, preferCanvas: true }).setView(SEOUL, 12);
    L.control.zoom({ position: zoomAt }).addTo(m);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
    }).addTo(m);
    for (const f of data.shelters.features) {
      const [lon, lat] = f.geometry.coordinates;
      L.circleMarker([lat, lon], { radius: 3, weight: 1, color: '#ffffff', fillColor: SHELTER_COLOR[f.properties.type], fillOpacity: 0.5, interactive: false }).addTo(m);
    }
    top.current = L.layerGroup().addTo(m);
    m.on('click', (e) => pickRef.current(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, [data]);

  useEffect(() => {
    const m = map.current;
    const g = top.current;
    if (!m || !g) return;
    g.clearLayers();
    if (!origin) return;
    const pts: L.LatLngExpression[] = [[origin.lat, origin.lon]];
    nearest.forEach((s, i) => {
      L.polyline(
        [
          [origin.lat, origin.lon],
          [s.lat, s.lon],
        ],
        { color: '#17211D', weight: i === 0 ? 2.5 : 1.2, dashArray: i === 0 ? undefined : '4 4', interactive: false },
      ).addTo(g);
      L.circleMarker([s.lat, s.lon], { radius: i === 0 ? 13 : 10, weight: 2, color: '#ffffff', fillColor: '#1E96DC', fillOpacity: 1 })
        .bindTooltip(String(i + 1), { permanent: true, direction: 'center', className: 'near-num' })
        .addTo(g);
      pts.push([s.lat, s.lon]);
    });
    L.circleMarker([origin.lat, origin.lon], { radius: 9, weight: 3, color: '#ffffff', fillColor: '#17211D', fillOpacity: 1, interactive: false }).addTo(g);
    m.flyToBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 17, duration: 0.6 });
  }, [origin, nearest]);

  return <div ref={el} className="near-map picking" role="region" aria-label="쉼터 지도, 누르면 그 위치에서 가까운 쉼터를 찾아요" />;
}

function distM(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

/** 가장 큰 폴리곤 외곽선의 면적 중심 → [lat, lon] */
function centroid(g: Geometry): [number, number] {
  const rings: number[][][] = g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : [];
  let best = { a: 0, x: 0, y: 0 };
  for (const r of rings) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < r.length - 1; i++) {
      const [x0, y0] = r[i];
      const [x1, y1] = r[i + 1];
      const c = x0 * y1 - x1 * y0;
      a += c;
      cx += (x0 + x1) * c;
      cy += (y0 + y1) * c;
    }
    if (Math.abs(a) > Math.abs(best.a)) best = { a, x: cx / (3 * a), y: cy / (3 * a) };
  }
  return [best.y, best.x];
}