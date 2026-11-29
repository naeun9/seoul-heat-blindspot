// 원자료(raw/) → 웹앱 데이터(public/data/stats.json, shelters.geojson)
// 사용: npm run data
//
// raw/ 폴더 구성 (파일명은 아래 접두어로 시작하면 됨, csv·txt·xlsx 모두 가능)
//   raw/sdot/                  S-DoT 환경정보 CSV 여러 개 (주간 파일)
//   raw/sdot_location.*        S-DoT 설치 위치정보 (선택: CSV에 행정동 열이 없을 때 필요)
//   raw/shelter_heat.*         서울시 무더위쉼터
//   raw/shelter_climate.*      기후동행쉼터 (선택)
//   raw/shelter_library.*      서울시 도서관쉼터 (선택)
//   raw/population.*           서울시 주민등록인구(연령별/동별)
//   raw/solo_elderly.*         서울시 독거노인 현황 (선택)
//
// 기간·기준은 아래 CONFIG에서 조정
import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import iconv from 'iconv-lite';
import * as XLSX from 'xlsx';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { point } from '@turf/helpers';
import proj4 from 'proj4';

const CONFIG = {
  year: 2026,
  months: [7, 8], // 분석 기간: 7~8월
  hotThreshold: 33, // 이 온도(℃) 이상인 시간의 비율 계산
  nightHour: 21, // 운영 종료가 이 시각 이후면 야간 운영으로 봄
  walkMeters: 400, // 도보 5분 ≈ 직선 400m
  gridMeters: 100, // 접근권 계산 격자 간격
};

const RAW = path.resolve('raw');
const OUT = path.resolve('public/data');
const log = (...a) => console.log(...a);
const warn = (...a) => console.warn('  ! ', ...a);

// ---------- 공통 유틸 ----------
const norm = (s) =>
  String(s ?? '')
    .replace(/\s+/g, '')
    .replace(/[·.,ㆍ・]/g, '')
    .trim();
const dongKey = (gu, dong) => `${norm(gu)}|${norm(dong)}`;
const num = (v) => {
  if (v === null || v === undefined) return NaN;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : NaN;
};

function decode(buf) {
  const utf = buf.toString('utf8');
  const bad = (utf.match(/�/g) || []).length;
  return bad > 0 ? iconv.decode(buf, 'cp949') : utf.replace(/^﻿/, '');
}

function findFile(prefix) {
  if (!fs.existsSync(RAW)) return null;
  // 'population'이 'population_total'까지 잡지 않게: 접두어 바로 뒤는 '.' 또는 확장자 앞 부분만 허용
  const f = fs
    .readdirSync(RAW)
    .find((n) => n.startsWith(prefix) && /\.(csv|txt|xlsx|xls)$/i.test(n) && !/^[_-][a-z]/i.test(n.slice(prefix.length)));
  return f ? path.join(RAW, f) : null;
}

// 파일 → 2차원 배열(rows)
function readRows(file) {
  if (/\.xlsx?$/i.test(file)) {
    const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  }
  const text = decode(fs.readFileSync(file));
  const delimiter = file.endsWith('.txt') ? '\t' : '';
  return Papa.parse(text, { delimiter, skipEmptyLines: true }).data;
}

// 헤더 행 찾기: 조건 함수가 참인 첫 행
function headerIndex(rows, test, limit = 15) {
  for (let i = 0; i < Math.min(rows.length, limit); i++) {
    if (test(rows[i].map((c) => String(c).trim()))) return i;
  }
  return -1;
}
const col = (header, ...patterns) =>
  header.findIndex((h) => patterns.some((p) => (p instanceof RegExp ? p.test(h) : h.includes(p))));

// ---------- 행정동 경계 ----------
const dongGeo = JSON.parse(fs.readFileSync(path.join(OUT, 'dong.geojson'), 'utf8'));
const dongs = dongGeo.features.map((f) => f.properties);
const byKey = new Map(dongs.map((d) => [dongKey(d.gu, d.dong), d.code]));
// 경계 자료의 '상일제1동' 같은 이름은 통계표의 '상일1동'으로도 찾을 수 있게
for (const d of dongs) {
  const alt = d.dong.replace(/제(\d+(?:·\d+)*가?동)$/, '$1');
  if (alt !== d.dong && !byKey.has(dongKey(d.gu, alt))) byKey.set(dongKey(d.gu, alt), d.code);
}
const guList = [...new Set(dongs.map((d) => d.gu))];

function dongAt(lon, lat) {
  const p = point([lon, lat]);
  for (const f of dongGeo.features) if (booleanPointInPolygon(p, f)) return f.properties.code;
  return null;
}

// 좌표 정규화: 위경도 / EPSG:5186 / EPSG:5181 모두 시도 후 서울 범위 안에 드는 값 사용
proj4.defs('EPSG:5186', '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs');
proj4.defs('EPSG:5181', '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=500000 +ellps=GRS80 +units=m +no_defs');
const inSeoul = ([lon, lat]) => lon > 126.7 && lon < 127.3 && lat > 37.4 && lat < 37.75;
function toLonLat(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const cands = [[a, b], [b, a]];
  if (Math.abs(a) > 1000 || Math.abs(b) > 1000) {
    for (const crs of ['EPSG:5186', 'EPSG:5181'])
      for (const [x, y] of [[a, b], [b, a]]) cands.push(proj4(crs, 'EPSG:4326', [x, y]));
  }
  return cands.find(inSeoul) ?? null;
}

function prevDay(yyyymmdd) {
  const d = new Date(Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

// ---------- 1. 기온 (S-DoT) ----------
function buildTemperature() {
  const dir = path.join(RAW, 'sdot');
  if (!fs.existsSync(dir)) {
    warn('raw/sdot 폴더가 없어 기온 지표를 건너뜀');
    return {};
  }
  // 센서 위치 (선택)
  const sensorDong = new Map();
  const locFile = findFile('sdot_location');
  if (locFile) {
    const rows = readRows(locFile);
    const hi = headerIndex(rows, (h) => h.some((c) => /시리얼|serial|모델/i.test(c)));
    const h = rows[hi];
    const cSerial = col(h, /시리얼/, /serial/i);
    const cLat = col(h, '위도', /lat/i);
    const cLon = col(h, '경도', /lon|lng/i);
    const cGu = col(h, '자치구');
    const cDong = col(h, '행정동');
    for (const r of rows.slice(hi + 1)) {
      const serial = String(r[cSerial]).trim();
      const ll = cLat >= 0 && cLon >= 0 ? toLonLat(num(r[cLon]), num(r[cLat])) : null;
      const code = ll ? dongAt(...ll) : cDong >= 0 ? byKey.get(dongKey(cGu >= 0 ? r[cGu] : '', r[cDong])) : null;
      if (code) sensorDong.set(serial, code);
    }
    log(`  센서 위치 ${sensorDong.size}개`);
  }

  // 센서별 집계
  const sensors = new Map(); // serial → {code, sum, n, hot, days: Map(date → max)}
  const files = fs.readdirSync(dir).filter((n) => /\.(csv|txt)$/i.test(n)).sort();
  for (const name of files) {
    // 헤더는 CRLF, 본문은 LF인 파일이 있어 줄바꿈을 통일
    const text = decode(fs.readFileSync(path.join(dir, name))).replace(/\r\n?/g, '\n');
    let h = null;
    let c = {};
    let used = 0;
    Papa.parse(text, {
      skipEmptyLines: true,
      newline: '\n',
      step: ({ data: r }) => {
        if (!h) {
          const cells = r.map((x) => String(x).trim());
          if (!cells.some((x) => x.includes('온도'))) return;
          h = cells;
          const temps = h.map((x, i) => [x, i]).filter(([x]) => x.includes('온도') && !x.includes('습도'));
          const pick = (re) => (temps.find(([x]) => re.test(x)) || [])[1];
          c = {
            serial: col(h, /시리얼/, /serial/i),
            time: col(h, '측정시간', '측정일시', /시간|일시/),
            gu: col(h, '자치구'),
            dong: col(h, '행정동'),
            avg: pick(/평균/) ?? pick(/^온도/) ?? temps[0]?.[1],
            max: pick(/최고|최대|max/i),
            min: pick(/최저|최소|min/i),
          };
          if (c.avg === undefined) throw new Error(`${name}: 온도 열을 찾지 못함. 열 목록: ${h.join(', ')}`);
          return;
        }
        const digits = String(r[c.time]).replace(/\D/g, '');
        const y = Number(digits.slice(0, 4));
        const m = Number(digits.slice(4, 6));
        if (y !== CONFIG.year || !CONFIG.months.includes(m)) return;
        const avg = num(r[c.avg]);
        if (!Number.isFinite(avg) || avg === 0 || avg < -40 || avg > 60) return;
        const rawMax = c.max !== undefined ? num(r[c.max]) : NaN;
        const max = Number.isFinite(rawMax) && rawMax !== 0 && rawMax - avg < 8 ? rawMax : avg;
        const serial = c.serial >= 0 ? String(r[c.serial]).trim() : `${r[c.gu]}|${r[c.dong]}`;
        let s = sensors.get(serial);
        if (!s) {
          let code = null;
          if (c.dong >= 0) code = byKey.get(dongKey(r[c.gu], r[c.dong])) ?? null;
          if (!code && sensorDong.has(serial)) code = sensorDong.get(serial);
          s = { code, sum: 0, n: 0, hot: 0, days: new Map(), nights: new Map() };
          sensors.set(serial, s);
        }
        s.sum += avg;
        s.n += 1;
        if (avg >= CONFIG.hotThreshold) s.hot += 1;
        const day = digits.slice(0, 8);
        s.days.set(day, Math.max(s.days.get(day) ?? -Infinity, max));
        // 밤: 18~23시는 그날 밤, 0~8시는 전날 밤으로 묶음
        const hour = Number(digits.slice(8, 10));
        if (Number.isFinite(hour) && (hour >= 18 || hour < 9)) {
          const rawMin = c.min !== undefined ? num(r[c.min]) : NaN;
          const min = Number.isFinite(rawMin) && rawMin !== 0 && avg - rawMin < 8 ? rawMin : avg;
          const key = hour >= 18 ? day : prevDay(day);
          const nt = s.nights.get(key) ?? { min: Infinity, n: 0 };
          nt.min = Math.min(nt.min, min);
          nt.n += 1;
          s.nights.set(key, nt);
        }
        used++;
      },
    });
    log(`  ${name}: ${used.toLocaleString()}행 사용`);
  }

  // 고장 센서 제외: 센서 평균기온이 전체 중앙값에서 3℃ 넘게 벗어나면 뺌
  const means = [...sensors.values()].filter((s) => s.n).map((s) => s.sum / s.n).sort((a, b) => a - b);
  const med = means[Math.floor(means.length / 2)];
  let broken = 0;
  for (const s of sensors.values()) {
    if (s.n && Math.abs(s.sum / s.n - med) > 3) {
      s.n = 0;
      broken++;
    }
  }
  if (broken) warn(`평균기온이 서울 중앙값(${med.toFixed(1)}℃)과 3℃ 넘게 차이 나는 센서 ${broken}개 제외`);

  // 일 최고기온 평균·밤 최저기온 평균도 따로 같은 기준으로 확인 (평균은 정상인데 최고·최저만 튀는 센서)
  const dmaxOf = (s) => {
    const v = [...s.days.values()];
    return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null;
  };
  const nightOf = (s) => {
    const v = [...s.nights.values()].filter((x) => x.n >= 4);
    return v.length ? v.reduce((t, x) => t + x.min, 0) / v.length : null;
  };
  for (const [key, fn, label] of [['dmaxBad', dmaxOf, '일 최고기온 평균'], ['nightBad', nightOf, '밤 최저기온 평균']]) {
    const vals = [...sensors.values()].filter((s) => s.n).map(fn).filter((x) => x != null).sort((a, b) => a - b);
    const m = vals[Math.floor(vals.length / 2)];
    let bad = 0;
    for (const s of sensors.values()) {
      const v = s.n ? fn(s) : null;
      if (v != null && Math.abs(v - m) > 3) {
        s[key] = true;
        bad++;
      }
    }
    if (bad) warn(`${label}이 서울 중앙값(${m.toFixed(1)}℃)과 3℃ 넘게 차이 나는 센서 ${bad}개는 그 값만 제외`);
  }

  // 행정동별 평균
  const acc = new Map();
  let unmatched = 0;
  for (const s of sensors.values()) {
    if (!s.code) unmatched++;
    if (!s.code || !s.n) {
      continue;
    }
    const dmax = [...s.days.values()];
    const a = acc.get(s.code) ?? { avg: [], dmax: [], hot: [], night: [] };
    a.avg.push(s.sum / s.n);
    const nights = [...s.nights.values()].filter((x) => x.n >= 4);
    if (nights.length && !s.nightBad) a.night.push(nights.reduce((t, x) => t + x.min, 0) / nights.length);
    if (!s.dmaxBad) a.dmax.push(dmax.reduce((x, y) => x + y, 0) / dmax.length);
    a.hot.push(s.hot / s.n);
    acc.set(s.code, a);
  }
  if (unmatched) warn(`행정동을 찾지 못한 센서 ${unmatched}개 (raw/sdot_location 파일을 넣으면 줄어듦)`);
  const mean = (xs) => xs.reduce((x, y) => x + y, 0) / xs.length;
  const out = {};
  for (const [code, a] of acc)
    out[code] = { tempAvg: mean(a.avg), tempDmax: a.dmax.length ? mean(a.dmax) : null, hotShare: mean(a.hot), tempNight: a.night.length ? mean(a.night) : null, sensors: a.avg.length, tempImputed: false };

  // 센서 없는 동: 같은 자치구 평균으로 채우고 표시
  for (const gu of guList) {
    const inGu = dongs.filter((d) => d.gu === gu);
    const have = inGu.filter((d) => out[d.code]);
    if (!have.length) continue;
    const g = (k) => {
      const v = have.map((d) => out[d.code][k]).filter((x) => x != null);
      return v.length ? mean(v) : null;
    };
    for (const d of inGu) {
      if (!out[d.code]) {
        out[d.code] = { tempAvg: g('tempAvg'), tempDmax: g('tempDmax'), hotShare: g('hotShare'), tempNight: g('tempNight'), sensors: 0, tempImputed: true };
        continue;
      }
      // 센서는 있지만 최고·최저값이 빠진 동(튀는 센서뿐): 그 값만 구 평균
      for (const k of ['tempDmax', 'tempNight'])
        if (out[d.code][k] == null) {
          out[d.code][k] = g(k);
          out[d.code].tempImputed = true;
        }
    }
  }
  log(`  기온: 센서 ${sensors.size}개, 실측 행정동 ${acc.size}개`);
  return out;
}

// ---------- 2. 쉼터 ----------
const truthy = (v) => {
  const s = String(v ?? '').trim();
  return s !== '' && !/^(n|no|x|아니오|미운영|0|-|없음)$/i.test(s);
};
function hourOf(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  if (d.length < 3) return NaN;
  return Number(d.length === 3 ? d.slice(0, 1) : d.slice(0, 2));
}


// 운영 요일·시간 → 표시용 문자열, 야간(21시 이후까지)·주말 운영 여부
const DAYS = ['월', '화', '수', '목', '금', '토', '일'];
function dayLabel(days) {
  const set = DAYS.filter((d) => days.includes(d));
  if (set.length === 7) return '매일';
  if (set.join() === '월,화,수,목,금') return '평일';
  if (set.join() === '토,일') return '주말';
  return set.join('·');
}
function hm(t) {
  const m = String(t ?? '').match(/(\d{1,2}):?(\d{2})/);
  return m ? Number(m[1]) + Number(m[2]) / 60 : NaN;
}
/** segs: [{days, start, end}] */
function schedule(segs) {
  const ok = segs.filter((g) => g.days && Number.isFinite(hm(g.start)) && Number.isFinite(hm(g.end)));
  if (!ok.length) return null;
  const night = ok.some((g) => {
    const st = hm(g.start), en = hm(g.end);
    return en >= CONFIG.nightHour || en <= 6 || en <= st; // 21시 이후 종료, 자정 넘김, 24시간
  });
  const weekend = ok.some((g) => /[토일]/.test(g.days));
  const fmtT = (t) => String(t).trim().slice(0, 5);
  // 같은 요일에 이어지는 구간은 합침 (평일 09:00~18:00 + 평일 18:00~20:00 → 평일 09:00~20:00)
  const merged = [];
  for (const g of ok.map((g) => ({ label: dayLabel(g.days), start: fmtT(g.start), end: fmtT(g.end) }))) {
    const prev = merged.find((m) => m.label === g.label && m.end === g.start);
    if (prev) prev.end = g.end;
    else merged.push({ ...g });
  }
  const hours = merged.map((g) => `${g.label} ${g.start}~${g.end}`).join(' · ');
  return { hours, night, weekend };
}
/** '평일 09:00~16:00', '10:00~20:00', '24시간' 같은 한 줄 운영시간 */
function scheduleText(t) {
  const v = String(t ?? '').trim();
  if (!v) return null;
  if (/24\s*시간/.test(v)) return { hours: '24시간', night: true, weekend: true };
  const m = v.match(/(\d{1,2}:\d{2})\s*[~\-]\s*(\d{1,2}:\d{2})/);
  if (!m) return { hours: v, night: null, weekend: null };
  const en = hm(m[2]);
  return {
    hours: v,
    night: en >= CONFIG.nightHour || en <= 6,
    weekend: /평일/.test(v) ? false : /주말|토|일|매일/.test(v) ? true : null,
  };
}

function readShelters(prefix, type) {
  const file = findFile(prefix);
  if (!file) {
    warn(`raw/${prefix}.* 파일이 없어 건너뜀`);
    return [];
  }
  const rows = readRows(file);
  const hi = headerIndex(rows, (h) => h.some((c) => /주소/.test(c)));
  if (hi < 0) {
    warn(`${path.basename(file)}: 주소·좌표 열이 없어 건너뜀 (이름 목록만 있는 파일)`);
    return [];
  }
  const h = rows[hi].map((x) => String(x).trim());
  const c = {
    name: col(h, '쉼터명', '시설명', '도서관명', '명칭', '상호', /명$/),
    addr: col(h, '도로명주소', '주소'),
    lat: col(h, '위도', /^y$/i, 'Y좌표', /lat/i),
    lon: col(h, '경도', /^x$/i, 'X좌표', /lon|lng/i),
    weekend: col(h, '주말', '휴일'),
    night: col(h, '야간'),
    close: col(h, '종료', '마감'),
    hours: col(h, '운영시간'),
    gu: col(h, '자치구', '시군구'),
  };
  // 무더위쉼터: 기본·연장·추가 운영 요일/시작/종료 열
  const seg = (k) => ({ use: col(h, `${k}_운영여부`), days: col(h, `${k}_요일`), start: col(h, `${k}_시작시간`), end: col(h, `${k}_종료시간`) });
  const segCols = ['기본운영', '연장운영', '추가운영'].map(seg).filter((g) => g.days >= 0 && g.start >= 0 && g.end >= 0);
  const list = [];
  let noCoord = 0;
  for (const r of rows.slice(hi + 1)) {
    const ll = c.lat >= 0 && c.lon >= 0 ? toLonLat(num(r[c.lon]), num(r[c.lat])) : null;
    if (!ll) {
      noCoord++;
      continue;
    }
    const sch = segCols.length
      ? schedule(
          segCols
            .filter((g) => g.use < 0 || /^y/i.test(String(r[g.use]).trim()))
            .map((g) => ({ days: String(r[g.days] ?? '').trim(), start: r[g.start], end: r[g.end] })),
        )
      : c.hours >= 0
        ? scheduleText(r[c.hours])
        : null;
    list.push({
      type,
      name: c.name >= 0 ? String(r[c.name]).trim() : '',
      addr: c.addr >= 0 ? String(r[c.addr]).trim() : '',
      hours: sch?.hours ?? '',
      lon: ll[0],
      lat: ll[1],
      weekend: sch ? sch.weekend : c.weekend >= 0 ? truthy(r[c.weekend]) : null,
      night: sch ? sch.night : c.night >= 0 ? truthy(r[c.night]) : null,
    });
  }
  if (noCoord) warn(`${path.basename(file)}: 좌표가 없는 ${noCoord}곳 제외`);
  log(`  ${path.basename(file)}: ${list.length}곳`);
  return list;
}


// 서울 통계 내려받기 형식: 머리행 여러 줄이 '동별(1)'로 시작, 병합된 구 이름은 빈칸
function seoulStat(rows) {
  const heads = [];
  rows.forEach((r, i) => {
    if (/^동별\(\d\)$/.test(String(r[0] ?? '').trim())) heads.push(i);
  });
  if (!heads.length) return null;
  const hi = heads.at(-1);
  const h = rows[hi].map((x) => String(x ?? '').trim());
  const lv = h.map((x, i) => (/^동별\(\d\)$/.test(x) ? i : -1)).filter((i) => i >= 0);
  const body = rows.slice(hi + 1);
  const cDong = lv.at(-1);
  const isDong = (v) => /[0-9가-힣]동$|가동$/.test(String(v ?? '').trim()) && !/^(소계|합계|계)$/.test(String(v).trim());
  if (lv.length < 2 || !body.some((r) => isDong(r[cDong]))) return { hi, h, guOnly: true, data: [] };
  const cGu = lv.at(-2);
  // '항목'·'구분' 열이 있으면 계(합계) 행만
  const cItem = h.findIndex((x, i) => i > cDong && /^(항목|구분)$/.test(x));
  let gu = '';
  const data = [];
  for (const r of body) {
    const g = String(r[cGu] ?? '').trim();
    if (g) gu = g;
    const dong = String(r[cDong] ?? '').trim();
    if (!dong || /^(소계|합계|계)$/.test(dong) || /^(소계|합계)$/.test(gu)) continue;
    if (cItem >= 0 && !/^(계|합계|총계)$/.test(String(r[cItem] ?? '').trim())) continue;
    data.push({ gu, dong, r });
  }
  return { hi, h, guOnly: false, data, first: Math.max(cDong, cItem) + 1 };
}

// ---------- 3. 인구 ----------
// 전체 등록인구: 서울시 등록인구(동별) 통계 — 가장 최근 달의 '합계 (명) / 소계' 열
function buildPopulationTotal() {
  const file = findFile('population_total');
  if (!file) {
    warn('raw/population_total.* 파일이 없어 전체 인구를 건너뜀');
    return {};
  }
  const rows = readRows(file);
  const st = seoulStat(rows);
  if (!st || st.guOnly) {
    warn(`${path.basename(file)}: 동 단위 자료가 아니어서 건너뜀`);
    return {};
  }
  const heads = rows.slice(0, st.hi + 1).filter((r) => /^동별\(\d\)$/.test(String(r[0] ?? '').trim()));
  const cols = st.h
    .map((_, i) => i)
    .filter((i) => i >= st.first)
    .filter((i) => {
      const parts = heads.map((r) => String(r[i] ?? '').trim());
      return parts.some((x) => /^합계/.test(x)) && parts.some((x) => /^(소계|계)$/.test(x));
    });
  const periodOf = (i) => heads.map((r) => String(r[i] ?? '').trim()).find((x) => /^\d{4}/.test(x)) ?? '';
  const col = cols.sort((a, b) => periodOf(a).localeCompare(periodOf(b))).at(-1);
  if (col == null) {
    warn(`${path.basename(file)}: '합계 / 소계' 열을 찾지 못해 건너뜀`);
    return {};
  }
  const out = {};
  let missed = 0;
  for (const { gu, dong, r } of st.data) {
    const code = byKey.get(dongKey(gu, dong)) ?? byKey.get(dongKey(gu, dong.replace(/제(\d+(?:·\d+)*가?동)$/, '$1')));
    if (!code) {
      missed++;
      continue;
    }
    out[code] = num(r[col]);
  }
  if (missed) warn(`전체 인구: 경계와 이름이 맞지 않는 동 ${missed}개`);
  log(`  전체 인구(${periodOf(col)}): ${Object.keys(out).length}개 동`);
  return out;
}

function buildPopulation() {
  const file = findFile('population');
  if (!file) {
    warn('raw/population.* 파일이 없어 인구 지표를 건너뜀');
    return {};
  }
  const rows = readRows(file);
  const st = seoulStat(rows);
  if (st) {
    if (st.guOnly) throw new Error(`${file}: 자치구 단위 자료예요. 통계표에서 '동별'을 동(3단계)까지 펼쳐서 다시 받아 주세요.`);
    // 머리행 여러 줄을 열마다 합쳐서 연령을 찾고, 같은 연령 열이 여럿이면(성별·내외국인) 합계 쪽을 고름
    const headRows = rows.slice(0, st.hi + 1).filter((r) => /^동별\(\d\)$/.test(String(r[0] ?? '').trim()));
    const periodOf = (i) => headRows.map((r) => String(r[i] ?? '').trim()).find((x) => /^\d{4}/.test(x)) ?? '';
    const latest = st.h.map((_, i) => (i >= st.first ? periodOf(i) : '')).sort().at(-1);
    const byAge = new Map();
    st.h.forEach((_, i) => {
      if (i < st.first || periodOf(i) !== latest) return;
      const parts = headRows.map((r) => String(r[i] ?? '').trim());
      const age = parts.map((x) => Number((x.match(/^(\d+)\s*(?:~|세)/) || [])[1])).find((n) => Number.isFinite(n));
      if (!(age >= 65)) return;
      const score = parts.filter((x) => /^(계|합계|소계|총계)$/.test(x)).length - parts.filter((x) => /^(남|여|남자|여자|등록외국인|외국인)$/.test(x)).length * 10;
      const cur = byAge.get(age);
      if (!cur || score > cur.score) byAge.set(age, { i, score });
    });
    const ages = [...byAge.values()].map((v) => v.i);
    if (!ages.length) throw new Error(`${file}: 65세 이상 연령 열을 찾지 못함`);
    log(`  인구 기준: ${latest || '-'}`);
    const out = {};
    let missed = 0;
    for (const { gu, dong, r } of st.data) {
      const code = byKey.get(dongKey(gu, dong));
      if (!code) { missed++; continue; }
      out[code] = { pop65: ages.reduce((t, i) => t + (num(r[i]) || 0), 0) };
    }
    if (missed) warn(`인구: 경계와 이름이 맞지 않는 동 ${missed}개`);
    log(`  65세 이상 인구: ${Object.keys(out).length}개 동`);
    return out;
  }
  const isAge = (c) => /\d+\s*~\s*\d+\s*세|\d+\s*세\s*이상/.test(c);
  const hi = headerIndex(rows, (h) => h.some((c) => c === '동' || c.includes('행정동')) && (h.some(isAge) || h.some((c) => c.includes('65'))), 20);
  if (hi < 0) throw new Error(`${file}: '동' 열과 연령 열이 있는 헤더를 찾지 못함`);
  const h = rows[hi].map((x) => String(x).trim());
  const cGu = col(h, '자치구', '시군구');
  const cDong = col(h, '행정동', /^동$/);
  const cType = col(h, '구분', '성별');
  const cPeriod = col(h, '기간', '시점', '기준');
  const direct65 = col(h, /65\s*세\s*이상/);
  const ageCols = h
    .map((x, i) => {
      const m = x.match(/(\d+)\s*(~|세\s*이상)/);
      return m && Number(m[1]) >= 65 ? i : -1;
    })
    .filter((i) => i >= 0);
  let data = rows.slice(hi + 1);
  if (cPeriod >= 0) {
    const latest = data.map((r) => String(r[cPeriod])).filter((v) => /\d/.test(v)).sort().at(-1);
    data = data.filter((r) => String(r[cPeriod]) === latest);
  }
  const out = {};
  let missed = 0;
  for (const r of data) {
    if (cType >= 0 && !/^(계|합계|총계)$/.test(String(r[cType]).trim())) continue;
    const dong = String(r[cDong]).trim();
    if (!dong || /^(합계|소계|계)$/.test(dong)) continue;
    const code = byKey.get(dongKey(r[cGu], dong));
    if (!code) {
      if (!guList.includes(dong)) missed++;
      continue;
    }
    const pop65 = direct65 >= 0 ? num(r[direct65]) : ageCols.reduce((s, i) => s + (num(r[i]) || 0), 0);
    if (Number.isFinite(pop65)) out[code] = { pop65 };
  }
  if (missed) warn(`인구: 경계와 이름이 맞지 않는 동 ${missed}개`);
  log(`  65세 이상 인구: ${Object.keys(out).length}개 동`);
  return out;
}

function buildSolo() {
  const file = findFile('solo_elderly');
  if (!file) {
    warn('raw/solo_elderly.* 파일이 없어 독거노인 지표를 건너뜀');
    return {};
  }
  const rows = readRows(file);
  const st = seoulStat(rows);
  if (st && !st.guOnly) {
    const out = {};
    let missed = 0;
    for (const { gu, dong, r } of st.data) {
      const code = byKey.get(dongKey(gu, dong));
      const v = num(r[st.first]);
      if (!code) { missed++; continue; }
      if (Number.isFinite(v)) out[code] = v;
    }
    if (missed) warn(`독거노인: 경계와 이름이 맞지 않는 동 ${missed}개`);
    log(`  독거노인: ${Object.keys(out).length}개 동`);
    return out;
  }
  const hi = headerIndex(rows, (h) => h.some((c) => c === '동' || c.includes('행정동')), 20);
  if (hi < 0) {
    warn('독거노인: 동 단위 열이 없어 건너뜀 (자치구 단위 자료로 보임)');
    return {};
  }
  const h = rows[hi].map((x) => String(x).trim());
  const cGu = col(h, '자치구', '시군구');
  const cDong = col(h, '행정동', /^동$/);
  const cVal = col(h, '독거', '합계', /^계$/);
  const cType = col(h, '구분', '성별');
  const cPeriod = col(h, '기간', '시점', '기준');
  let data = rows.slice(hi + 1);
  if (cPeriod >= 0) {
    const latest = data.map((r) => String(r[cPeriod])).filter((v) => /\d/.test(v)).sort().at(-1);
    data = data.filter((r) => String(r[cPeriod]) === latest);
  }
  const out = {};
  for (const r of data) {
    if (cType >= 0 && !/^(계|합계|총계|소계)$/.test(String(r[cType]).trim())) continue;
    const code = byKey.get(dongKey(r[cGu], r[cDong]));
    const v = num(r[cVal]);
    if (code && Number.isFinite(v)) out[code] = v;
  }
  log(`  독거노인: ${Object.keys(out).length}개 동`);
  return out;
}

// ---------- 4. 도보 접근권 ----------
// 동 안에 100m 격자점을 깔고, 가장 가까운 쉼터까지 직선거리가 400m를 넘는 점의 비율을 계산
const M_LAT = 111320;
const M_LON = 111320 * Math.cos((37.55 * Math.PI) / 180);
function bboxOf(geom) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => {
    if (typeof c[0] === 'number') {
      b[0] = Math.min(b[0], c[0]);
      b[1] = Math.min(b[1], c[1]);
      b[2] = Math.max(b[2], c[0]);
      b[3] = Math.max(b[3], c[1]);
    } else c.forEach(walk);
  };
  walk(geom.coordinates);
  return b;
}
function buildWalk(shelters) {
  if (!shelters.length) return {};
  const R = CONFIG.walkMeters;
  const cell = (lon, lat) => `${Math.floor((lon * M_LON) / R)}|${Math.floor((lat * M_LAT) / R)}`;
  const buckets = new Map();
  for (const s of shelters) {
    const k = cell(s.lon, s.lat);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(s);
  }
  const covered = (lon, lat) => {
    const cx = Math.floor((lon * M_LON) / R);
    const cy = Math.floor((lat * M_LAT) / R);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const s of buckets.get(`${cx + dx}|${cy + dy}`) ?? []) {
          const ex = (s.lon - lon) * M_LON;
          const ey = (s.lat - lat) * M_LAT;
          if (ex * ex + ey * ey <= R * R) return true;
        }
    return false;
  };
  const stepLon = CONFIG.gridMeters / M_LON;
  const stepLat = CONFIG.gridMeters / M_LAT;
  const out = {};
  for (const f of dongGeo.features) {
    const [x0, y0, x1, y1] = bboxOf(f.geometry);
    let n = 0;
    let far = 0;
    for (let lon = x0 + stepLon / 2; lon < x1; lon += stepLon)
      for (let lat = y0 + stepLat / 2; lat < y1; lat += stepLat) {
        if (!booleanPointInPolygon(point([lon, lat]), f)) continue;
        n++;
        if (!covered(lon, lat)) far++;
      }
    if (n) out[f.properties.code] = far / n;
  }
  log(`  도보 ${CONFIG.walkMeters}m 접근권: ${Object.keys(out).length}개 동`);
  return out;
}

// ---------- 실행 ----------
// ---------- 폭염저감시설: 그늘막·쿨링포그(서울시 폭염저감시설 관리 현황), 쿨링로드(보도자료로 만든 목록) ----------
function readFacilities(prefix, kind) {
  const file = findFile(prefix);
  if (!file) {
    warn(`raw/${prefix}.* 파일이 없어 건너뜀`);
    return [];
  }
  const rows = readRows(file);
  const hi = headerIndex(rows, (h) => h.some((c) => /경도/.test(c)) && h.some((c) => /위도/.test(c)), 30);
  if (hi < 0) {
    warn(`${path.basename(file)}: 경도·위도 열을 찾지 못해 건너뜀`);
    return [];
  }
  const h = rows[hi].map((x) => String(x ?? '').trim());
  const c = {
    name: col(h, '설치장소명', '이름', '명칭'),
    sort: col(h, '종류', '구분'),
    lon: col(h, '경도'),
    lat: col(h, '위도'),
    gu: col(h, '시군구'),
    // '읍면동(행정동)'은 머리행 아래 줄에 적혀 있음
    dong: rows.slice(hi, hi + 4).map((r) => r.findIndex((x) => /읍면동|행정동/.test(String(x ?? '')))).find((i) => i >= 0) ?? -1,
  };
  const list = [];
  let byName = 0;
  let bad = 0;
  for (const r of rows.slice(hi + 1)) {
    if (!/^\d+$/.test(String(r[0] ?? '').trim()) && !String(r[c.name] ?? '').trim()) continue;
    const ll = toLonLat(num(r[c.lon]), num(r[c.lat]));
    const at = ll ? dongAt(...ll) : null;
    // 좌표가 틀렸거나(예: 경도 120) 서울 밖이면 적힌 행정동 이름으로 동만 맞춤 (지도엔 안 그림)
    const gu = c.gu >= 0 ? r[c.gu] : '';
    const dn = String(r[c.dong] ?? '').trim();
    // '전농제1동' 같은 공식 표기는 경계 자료의 '전농1동'으로도 찾아봄
    const code =
      at ?? (c.dong >= 0 ? byKey.get(dongKey(gu, dn)) ?? byKey.get(dongKey(gu, dn.replace(/제(\d+(?:·\d+)*가?동)$/, '$1'))) : null) ?? null;
    if (!code) {
      bad++;
      continue;
    }
    if (!at) byName++;
    list.push({
      kind,
      name: c.name >= 0 ? String(r[c.name] ?? '').trim() : '',
      sort: c.sort >= 0 ? String(r[c.sort] ?? '').trim() : '',
      lon: at ? ll[0] : null,
      lat: at ? ll[1] : null,
      code,
    });
  }
  if (byName) warn(`${path.basename(file)}: 좌표가 틀린 ${byName}곳은 행정동 이름으로만 셈 (지도 표시 제외)`);
  if (bad) warn(`${path.basename(file)}: 위치를 알 수 없는 ${bad}행 제외`);
  log(`  ${path.basename(file)}: ${list.length}곳`);
  return list;
}

log('기온');
const temp = buildTemperature();
log('쉼터');
const shelters = [
  ...readShelters('shelter_heat', 'heat'),
  ...readShelters('shelter_climate', 'climate'),
  ...readShelters('shelter_library', 'library'),
];
for (const s of shelters) s.code = dongAt(s.lon, s.lat);
log('폭염저감시설');
const facilities = [...readFacilities('shade', 'shade'), ...readFacilities('coolingfog', 'fog'), ...readFacilities('coolingroad', 'road')];
log('도보 접근권');
const walk = buildWalk(shelters);
log('인구');
const pop = buildPopulation();
const popTotal = buildPopulationTotal();
const solo = buildSolo();

const stats = {};
for (const d of dongs) {
  const own = shelters.filter((s) => s.code === d.code);
  stats[d.code] = {
    ...(temp[d.code] ?? {}),
    pop65: pop[d.code]?.pop65 ?? null,
    popTotal: popTotal[d.code] ?? null,
    solo65: solo[d.code] ?? null,
    walkOutside: walk[d.code] ?? null,
    shelters: {
      heat: own.filter((s) => s.type === 'heat').length,
      climate: own.filter((s) => s.type === 'climate').length,
      library: own.filter((s) => s.type === 'library').length,
      total: own.length,
      // 같은 주소(한 건물)에 여러 시설이 지정된 경우가 있어 건물 기준 개수도 셈
      places: new Set(own.map((s) => s.addr.replace(/\s*\(.*\)\s*$/, '').replace(/\s+/g, ' ').trim() || `${s.lat.toFixed(5)},${s.lon.toFixed(5)}`)).size,
      night: own.filter((s) => s.night).length,
      weekend: own.filter((s) => s.weekend).length,
    },
    facilities: {
      shade: facilities.filter((f) => f.code === d.code && f.kind === 'shade').length,
      fog: facilities.filter((f) => f.code === d.code && f.kind === 'fog').length,
      road: facilities.filter((f) => f.code === d.code && f.kind === 'road').length,
    },
  };
}

const meta = {
  generatedAt: new Date().toISOString().slice(0, 10),
  period: `${CONFIG.year}년 ${CONFIG.months.join('~')}월`,
  hotThreshold: CONFIG.hotThreshold,
  walkMeters: CONFIG.walkMeters,
  has: {
    temp: Object.keys(temp).length > 0,
    pop65: Object.keys(pop).length > 0,
    popTotal: Object.keys(popTotal).length > 0,
    solo65: Object.keys(solo).length > 0,
    shelters: shelters.length > 0,
    walk: Object.keys(walk).length > 0,
    night: shelters.some((s) => s.night !== null),
    weekend: shelters.some((s) => s.weekend !== null),
    shade: facilities.some((f) => f.kind === 'shade'),
    fog: facilities.some((f) => f.kind === 'fog'),
    road: facilities.some((f) => f.kind === 'road'),
  },
};

fs.writeFileSync(path.join(OUT, 'stats.json'), JSON.stringify({ meta, dongs: stats }));
fs.writeFileSync(
  path.join(OUT, 'shelters.geojson'),
  JSON.stringify({
    type: 'FeatureCollection',
    features: shelters.map(({ lon, lat, ...p }) => ({
      type: 'Feature',
      properties: p,
      geometry: { type: 'Point', coordinates: [Number(lon.toFixed(6)), Number(lat.toFixed(6))] },
    })),
  }),
);
fs.writeFileSync(
  path.join(OUT, 'facilities.geojson'),
  JSON.stringify({
    type: 'FeatureCollection',
    features: facilities.filter((f) => f.lon != null).map(({ lon, lat, ...p }) => ({
      type: 'Feature',
      properties: p,
      geometry: { type: 'Point', coordinates: [Number(lon.toFixed(6)), Number(lat.toFixed(6))] },
    })),
  }),
);
log(`\n완료 → public/data/stats.json, shelters.geojson (쉼터 ${shelters.length}곳), facilities.geojson (폭염저감시설 ${facilities.length}곳)`);