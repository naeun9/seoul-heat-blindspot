import type { FeatureCollection, Geometry, Point } from 'geojson';

export type DongProps = { code: string; gu: string; dong: string };

export type DongStat = {
  tempAvg?: number;
  tempDmax?: number;
  hotShare?: number;
  tempNight?: number | null;
  sensors?: number;
  tempImputed?: boolean;
  pop65: number | null;
  /** 전체 등록인구 */
  popTotal?: number | null;
  solo65: number | null;
  walkOutside: number | null;
  shelters: { heat: number; climate: number; library: number; total: number;
    /** 건물(주소) 기준 개수 */
    places?: number; night: number; weekend: number };
  /** 폭염저감시설 개수: 그늘막, 쿨링포그, 쿨링로드 */
  facilities?: { shade: number; fog: number; road: number };
};

export type Stats = {
  meta: {
    generatedAt: string;
    period: string;
    hotThreshold: number;
    walkMeters: number;
    has: { temp: boolean; pop65: boolean; solo65: boolean; shelters: boolean; walk: boolean; popTotal?: boolean; night: boolean; weekend: boolean; shade?: boolean; fog?: boolean; road?: boolean };
  };
  dongs: Record<string, DongStat>;
};

export type ShelterType = 'heat' | 'climate' | 'library';
export type ShelterProps = {
  type: ShelterType;
  name: string;
  addr: string;
  hours: string;
  code: string | null;
  night: boolean | null;
  weekend: boolean | null;
};

export type Loaded = {
  geo: FeatureCollection<Geometry, DongProps>;
  stats: Stats;
  shelters: FeatureCollection<Point, ShelterProps>;
};

export async function loadData(): Promise<Loaded | 'missing'> {
  const [g, s, sh] = await Promise.all([
    fetch('/data/dong.geojson'),
    fetch('/data/stats.json'),
    fetch('/data/shelters.geojson'),
  ]);
  const isJson = (r: Response) => r.ok && !(r.headers.get('content-type') ?? '').includes('text/html');
  if (!isJson(s) || !isJson(sh)) return 'missing';
  return { geo: await g.json(), stats: await s.json(), shelters: await sh.json() };
}

export const SHELTER_LABEL: Record<ShelterType, string> = {
  heat: '무더위쉼터',
  climate: '기후동행쉼터',
  library: '도서관쉼터',
};