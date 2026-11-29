import { SheetHandle, listSnaps } from './Sheet';
import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { cartoTiles } from './tiles';
import 'leaflet/dist/leaflet.css';
import type { Geometry } from 'geojson';
import type { Loaded, ShelterProps } from './data';
import { SHELTER_LABEL } from './data';
import { SHELTER_COLOR } from './MapView';

const MAP_PICK = '지도에서 고른 위치';
const SEOUL: L.LatLngTuple = [37.5665, 126.978];

type Origin = { lat: number; lon: number; label: string; fromMap?: boolean } | null;
/** also: 같은 주소(같은 건물)에 함께 지정된 다른 쉼터 이름들 */
type Hit = { p: ShelterProps; lat: number; lon: number; m: number; also: string[] };
type Place = { key: string; name: string; sub: string; lat: number; lon: number };

/** 위치 → 가까운 쉼터 3곳 */
function useNearest(data: Loaded) {
  const [origin, setOrigin] = useState<Origin>(null);
  const nearest: Hit[] = useMemo(() => {
    if (!origin) return [];
    // 복지관 안 경로당처럼 주소가 같은 곳은 한 건물이라 한 줄로 묶음
    const sorted = data.shelters.features
      .map((f) => {
        const [lon, lat] = f.geometry.coordinates;
        return { p: f.properties, lat, lon, m: distM(origin.lat, origin.lon, lat, lon), also: [] as string[] };
      })
      .sort((a, b) => a.m - b.m);
    const out: Hit[] = [];
    const byAddr = new Map<string, Hit>();
    for (const h of sorted) {
      const key = shortAddr(h.p.addr || '') || `${h.lat.toFixed(5)},${h.lon.toFixed(5)}`;
      const same = byAddr.get(key);
      if (same) {
        if (h.p.name && h.p.name !== same.p.name) same.also.push(h.p.name);
        continue;
      }
      if (out.length === 3) {
        if (h.m > out[2].m + 50) break;
        continue;
      }
      byAddr.set(key, h);
      out.push(h);
    }
    return out;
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

/** 좌표 → 건물명 또는 도로명/지번 주소 (카카오 키 없으면 null) */
async function reverseGeocode(lat: number, lon: number): Promise<string | null> {
  if (!KAKAO_KEY) return null;
  try {
    const kakao = await loadKakao();
    const svc = kakao.maps.services;
    return await new Promise((ok) =>
      new svc.Geocoder().coord2Address(lon, lat, (rows: any[], status: string) => {
        if (status !== svc.Status.OK || !rows.length) return ok(null);
        const r = rows[0];
        const b = r.road_address?.building_name?.trim();
        const road = r.road_address?.address_name;
        const jibun = r.address?.address_name;
        ok(b || (road || jibun || '').replace(/^서울(특별시)?\s*/, '') || null);
      }),
    );
  } catch {
    return null;
  }
}

/** 좌표가 들어 있는 행정동 이름 */
function dongAt(data: Loaded, lat: number, lon: number): string | null {
  const inRing = (r: number[][]) => {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i];
      const [xj, yj] = r[j];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  for (const f of data.geo.features) {
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    if (polys.some((poly) => inRing(poly[0]) && !poly.slice(1).some(inRing))) return f.properties.dong;
  }
  return null;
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
    if (origin?.fromMap) setQ(origin.label);
  }, [origin]);
  const pick = (p: Place) => {
    onPick(p);
    setQ(p.name);
    setOpen(false);
  };
  return (
    <div className="place-search">
      <label htmlFor="place-q" className="sr-only">
        출발 위치
      </label>
      <input
        id="place-q"
        type="search"
        autoComplete="off"
        placeholder={KAKAO_KEY ? '주소·장소 검색, 또는 지도 클릭' : '동 이름 검색, 또는 지도 클릭'}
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
function kakaoRoute(o: NonNullable<Origin>, h: Hit) {
  const name = encodeURIComponent(h.p.name || SHELTER_LABEL[h.p.type]);
  return `https://map.kakao.com/link/from/${encodeURIComponent('출발')},${o.lat},${o.lon}/to/${name},${h.lat},${h.lon}`;
}

/* ---------------- 내 주변 쉼터: 왼쪽 메뉴 · 지도 · 오른쪽 결과 ---------------- */
export function NearPage({ data }: { data: Loaded }) {
  const n = useNearest(data);
  const [focus, setFocus] = useState<{ i: number; t: number } | null>(null);
  // 휴대폰 아래 시트: 펼침 여부
  const [sheet, setSheet] = useState(0);
  // 위치를 고르면 결과가 보이게 시트를 중간 높이로
  useEffect(() => {
    if (n.origin) setSheet((v) => Math.max(v, 1));
  }, [n.origin]);
  const [open, setOpen] = useState(0);
  useEffect(() => setOpen(0), [n.origin]);
  // 지도에서 고른 곳: 먼저 동 이름(내장 경계)으로, 카카오 키가 있으면 건물명·도로명 주소로 바꿈
  const pickOnMap = (lat: number, lon: number) => {
    const dong = dongAt(data, lat, lon);
    n.setOrigin({ lat, lon, label: dong ? `${dong} 부근` : MAP_PICK, fromMap: true });
    reverseGeocode(lat, lon).then((name) => {
      if (name) n.setOrigin((o) => (o && o.lat === lat && o.lon === lon ? { ...o, label: name } : o));
    });
  };
  const select = (i: number) => {
    setOpen(i);
    if (i >= 0) setFocus({ i, t: Date.now() });
  };
  const name = (h: Hit) => h.p.name || SHELTER_LABEL[h.p.type];
  return (
    <div className="app near-app">
      {/* 휴대폰: 위쪽 고정 바 (제목 + 페이지 이동) */}
      <header className="m-bar">
        <h1>서울 폭염 사각지대 지도</h1>
        <PageNav current="near" />
      </header>
      <aside className={`panel left sheet lv${sheet}`}>
        <SheetHandle level={sheet} setLevel={setSheet} snaps={listSnaps} label="목록 높이 바꾸기" />
        <header className="brand">
          <h1>서울 폭염 사각지대 지도</h1>
        </header>
        <PageNav current="near" />
        <section className="near-side">
          <h2 className="near-title">가까운 쉼터 찾기</h2>
          <PlaceSearch data={data} origin={n.origin} onPick={(p) => n.setOrigin({ lat: p.lat, lon: p.lon, label: p.name })} />
          {n.origin && <p className="note">서울 쉼터 {data.shelters.features.length.toLocaleString()}곳</p>}
        </section>

        {!n.origin && (
          <section className="near-empty">
            <div className="ne-total">
              <b>{data.shelters.features.length.toLocaleString()}</b>곳
              <p>서울 무더위쉼터·기후동행쉼터</p>
            </div>
            <ul className="ne-steps">
              <li>
                <i>1</i>위치를 검색하거나 지도를 눌러요
              </li>
              <li>
                <i>2</i>가장 가까운 쉼터 3곳이 나와요
              </li>
              <li>
                <i>3</i>카카오맵으로 길을 찾아요
              </li>
            </ul>
          </section>
        )}

        {n.origin && n.nearest.length > 0 && (
          <section className="near-result" aria-live="polite">
            <ul className="nr-list">
              {n.nearest.map((h, i) => {
                const isOpen = open === i;
                return (
                  <li key={i} className={isOpen ? 'open' : undefined}>
                    <button className="nr-row" aria-expanded={isOpen} onClick={() => select(isOpen ? -1 : i)}>
                      <span className="near-no small">{i + 1}</span>
                      <span className="nr-name">
                        {name(h)}
                        <small>
                          {SHELTER_LABEL[h.p.type]}
                          {h.also.length > 0 && ` · 같은 건물 ${h.also.join(', ')}`}
                        </small>
                        <OpenTags p={h.p} />
                      </span>
                      <span className="nr-m">{dist(h.m)}</span>
                    </button>
                    {isOpen && (
                      <div className="nr-detail">
                        {h.p.hours && (
                          <dl className="nr-hours">
                            {h.p.hours.split(' · ').map((t) => {
                              // '평일 09:00~20:00' → 요일 / 시간, 요일 없는 한 줄('10:00~20:00')은 '운영'
                              const m = t.match(/^(\S+)\s+(\d.*)$/);
                              const [day, time] = m ? [m[1], m[2]] : /\d/.test(t) ? ['운영', t] : ['', t];
                              return (
                                <div key={t}>
                                  <dt>{day}</dt>
                                  <dd>{time.replace('~', ' – ')}</dd>
                                </div>
                              );
                            })}
                          </dl>
                        )}
                        {h.p.addr && <p>{shortAddr(h.p.addr)}</p>}
                        <a className="route" href={kakaoRoute(n.origin!, h)} target="_blank" rel="noreferrer">
                          카카오맵 길찾기
                        </a>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </aside>

      <main className="map-wrap">
        <NearMap data={data} origin={n.origin} nearest={n.nearest} focus={focus} onMarker={setOpen} onPick={(lat, lon) => pickOnMap(lat, lon)} zoomAt="topright" />
      </main>
    </div>
  );
}

/** 운영시간 문자열에서 가장 늦게 닫는 시각 (24시간 운영이면 24) */
function latestClose(hours: string): number | null {
  if (/24\s*시간/.test(hours)) return 24;
  const ends = [...hours.matchAll(/~\s*(\d{1,2}):(\d{2})/g)].map((m) => Number(m[1]) + Number(m[2]) / 60);
  if (!ends.length) return null;
  return Math.max(...ends.map((e) => (e <= 6 ? e + 24 : e)));
}

/** 목록에 붙는 작은 표시: 늦게까지 여는지, 주말에 여는지 */
function OpenTags({ p }: { p: ShelterProps }) {
  const close = latestClose(p.hours);
  const tags: [string, string][] = [];
  if (close != null && close >= 24) tags.push(['night', close === 24 && /24\s*시간/.test(p.hours) ? '24시간' : '밤늦게까지']);
  else if (p.night && close != null) tags.push(['night', `${Math.floor(close)}시까지`]);
  if (p.weekend) tags.push(['weekend', '주말 운영']);
  if (!tags.length) return null;
  return (
    <span className="open-tags">
      {tags.map(([k, t]) => (
        <i key={k} className={k}>
          {t}
        </i>
      ))}
    </span>
  );
}

/** 휴대폰: 아래 시트가 가리는 높이 */
const nearSheetH = () => {
  if (window.innerWidth > 960) return 0;
  // 위치를 고르면 시트가 중간 높이로 올라가므로 그 높이 기준 (지금 더 높으면 지금 높이)
  const el = document.querySelector('.near-app .panel.left') as HTMLElement | null;
  return Math.max(el ? el.offsetHeight : 0, Math.round(window.innerHeight * 0.46));
};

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
  focus,
  onMarker,
  zoomAt = 'bottomright',
}: {
  data: Loaded;
  origin: Origin;
  nearest: Hit[];
  onPick: (lat: number, lon: number) => void;
  focus?: { i: number; t: number } | null;
  onMarker?: (i: number) => void;
  zoomAt?: L.ControlPosition;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const top = useRef<L.LayerGroup | null>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const marks = useRef<L.CircleMarker[]>([]);
  const home = useRef<L.LatLngBounds | null>(null);
  const markerRef = useRef(onMarker);
  markerRef.current = onMarker;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, minZoom: 10, maxZoom: 18, preferCanvas: true }).setView(SEOUL, 12);
    L.control.zoom({ position: zoomAt }).addTo(m);
    // 출발 위치로 돌아가기
    const Back = L.Control.extend({
      onAdd() {
        const btn = L.DomUtil.create('button', 'back-home');
        btn.type = 'button';
        btn.textContent = '출발 위치로';
        L.DomEvent.disableClickPropagation(btn);
        L.DomEvent.on(btn, 'click', () => {
          if (home.current) m.flyToBounds(home.current, { paddingTopLeft: [50, 70], paddingBottomRight: [50, nearSheetH() + 50], maxZoom: 17, duration: 0.6 });
        });
        return btn;
      },
    });
    new Back({ position: zoomAt }).addTo(m);
    L.tileLayer(cartoTiles('rastertiles/voyager'), {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
    }).addTo(m);
    for (const f of data.shelters.features) {
      const [lon, lat] = f.geometry.coordinates;
      L.circleMarker([lat, lon], { radius: 3, weight: 1, color: '#ffffff', fillColor: SHELTER_COLOR[f.properties.type], fillOpacity: 0.5, interactive: false }).addTo(m);
    }
    top.current = L.layerGroup().addTo(m);
    // 빈 곳을 누르면 바로 옮기지 않고 '여기서 찾기' 확인을 띄움 (잘못 눌러도 출발 위치 유지)
    m.on('click', (e) => {
      const btn = L.DomUtil.create('button', 'pick-here');
      btn.textContent = '여기서 쉼터 찾기';
      L.DomEvent.on(btn, 'click', () => {
        m.closePopup();
        pickRef.current(e.latlng.lat, e.latlng.lng);
      });
      L.popup({ className: 'pick-pop', closeButton: false, offset: [0, -2] }).setLatLng(e.latlng).setContent(btn).openOn(m);
    });
    // 줌 애니메이션 중엔 캔버스가 통째로 확대돼 점이 커져 보임 → 줌하는 동안 점·선을 숨김
    const box = el.current;
    m.on('zoomstart', () => box.classList.add('zooming'));
    m.on('zoomend', () => box.classList.remove('zooming'));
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
    marks.current = [];
    el.current?.classList.toggle('has-origin', !!origin);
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
      const mk = L.circleMarker([s.lat, s.lon], {
        radius: i === 0 ? 13 : 10,
        weight: 2,
        color: '#ffffff',
        fillColor: '#1E96DC',
        fillOpacity: 1,
        bubblingMouseEvents: false, // 번호를 눌러도 출발 위치가 바뀌지 않게
      })
        .bindTooltip(String(i + 1), { permanent: true, direction: 'center', className: 'near-num', interactive: true })
        .bindPopup(popupHtml(origin, s), { className: 'near-pop', offset: [0, -8], autoPanPadding: [40, 40] })
        .addTo(g);
      mk.getTooltip()?.on('click', () => mk.openPopup());
      mk.on('popupopen', () => markerRef.current?.(i));
      marks.current[i] = mk;
      pts.push([s.lat, s.lon]);
    });
    L.circleMarker([origin.lat, origin.lon], { radius: 9, weight: 3, color: '#ffffff', fillColor: '#17211D', fillOpacity: 1, interactive: false })
      .bindTooltip(origin.label === MAP_PICK ? '출발' : `출발 · ${esc(origin.label)}`, { permanent: true, direction: 'top', offset: [0, -10], className: 'origin-tag' })
      .addTo(g);
    home.current = L.latLngBounds(pts);
    m.flyToBounds(home.current, { paddingTopLeft: [50, 70], paddingBottomRight: [50, nearSheetH() + 50], maxZoom: 17, duration: 0.6 });
  }, [origin, nearest]);

  useEffect(() => {
    if (focus) marks.current[focus.i]?.openPopup();
  }, [focus]);

  return <div ref={el} className="near-map picking" role="region" aria-label="쉼터 지도, 누르면 그 위치에서 가까운 쉼터를 찾아요" />;
}

/** '서울특별시 용산구 청파로71길 100 (청파동1가)' → '용산구 청파로71길 100' */
const shortAddr = (a: string) => a.replace(/^서울(특별시)?\s*/, '').replace(/\s*\(.*\)\s*$/, '').replace(/,.*$/, '').trim();

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
function popupHtml(o: NonNullable<Origin>, h: Hit) {
  const name = esc(h.p.name || SHELTER_LABEL[h.p.type]);
  const also = h.also.length ? `<p class="np-meta">같은 건물: ${h.also.map(esc).join(', ')}</p>` : '';
  return `<b class="np-name">${name}</b>${also}
<p class="np-dist">${dist(h.m)}</p>
${h.p.hours ? `<p class="np-meta">${h.p.hours.split(' · ').map(esc).join('<br>')}</p>` : ''}
${h.p.addr ? `<p class="np-meta">${esc(shortAddr(h.p.addr))}</p>` : ''}
<a class="np-route" href="${kakaoRoute(o, h)}" target="_blank" rel="noreferrer">카카오맵 길찾기</a>`;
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