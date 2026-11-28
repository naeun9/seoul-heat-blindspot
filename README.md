# 서울 폭염 사각지대 지도

서울 행정동별 여름철 기온(S-DoT), 65세 이상 인구, 쉼터 현황을 겹쳐 보여주는 지도 웹앱.
Vite + React + Leaflet, 정적 사이트로 Vercel에 배포.

## 1. 원자료 넣기

프로젝트 루트에 `raw/` 폴더를 만들고 아래처럼 넣는다. 파일명은 접두어만 맞으면 되고 csv·txt·xlsx 모두 된다.

| 경로 | 데이터 | 받는 곳 |
| --- | --- | --- |
| `raw/sdot/*.csv` | S-DoT 환경정보 7~8월 주간 CSV 전부 | 서울 열린데이터광장 OA-15969 |
| `raw/sdot_location.xlsx` | S-DoT 설치 위치정보 (선택) | OA-15969 파일 목록 1번 |
| `raw/shelter_heat.csv` | 서울시 무더위쉼터 | OA-21065 |
| `raw/shelter_climate.xlsx` | 기후동행쉼터 (선택) | OA-22386 |
| `raw/shelter_library.xlsx` | 서울시 도서관쉼터 (선택) | OA-22384 |
| `raw/population.txt` | 주민등록인구(연령별/동별) | DT201004O020004 |
| `raw/solo_elderly.xlsx` | 독거노인 현황 (선택, 동 단위일 때만 사용) | DT201004F030013 |

분석 연도·월, 폭염 기준 온도(33℃), 도보 5분 거리(직선 400m), 접근권 격자(100m)는 `scripts/build-data.mjs` 맨 위 `CONFIG`에서 바꾼다.

## 2. 데이터 만들기

```
npm install
npm run data
```

`public/data/stats.json`, `public/data/shelters.geojson`이 생긴다. 열 이름을 못 찾으면 실제 열 목록과 함께 오류를 낸다.

## 3. 확인·배포

```
npm run dev        # http://localhost:5173
```

GitHub에 올린 뒤 Vercel에서 저장소를 Import하면 Vite로 자동 인식된다 (Build `npm run build`, Output `dist`).
`raw/`는 올라가지 않고 `public/data/`만 올라간다.

## 행정동 경계

`public/data/dong.geojson`은 [vuski/admdongkor](https://github.com/vuski/admdongkor) 2026-07-01 기준 서울 427개 동을 단순화한 파일.
새 버전으로 바꾸려면 `npm run boundaries -- <원본 geojson 경로>`.

## 내 주변 쉼터: 위치 검색

- 키 없이도 **동 이름**으로 검색돼요 (예: 청파동, 용산구).
- 주소·역·건물 이름까지 검색하려면 카카오 JavaScript 키를 넣어요.
  1. developers.kakao.com → 앱 만들기 → [앱] > [플랫폼 키] > **JavaScript 키** 복사
  2. 같은 JavaScript 키 상세에서 **JavaScript SDK 도메인**에 `http://localhost:5173`, Vercel 주소(`https://○○.vercel.app`) 등록
  3. [카카오맵] 메뉴에서 사용 설정 ON
  4. 로컬: `.env` 파일에 `VITE_KAKAO_JS_KEY=복사한키` / Vercel: Settings → Environment Variables에 같은 이름으로 넣고 재배포

## 배경지도 키 (필수)

CARTO 배경지도는 키가 없으면 타일에 "API KEY REQUIRED"가 찍혀요.

1. carto.com/basemaps/apikey 에서 무료 키 신청 (계정 없이 메일로 바로 옴)
2. 로컬 `.env`에 `VITE_CARTO_KEY=받은키` / Vercel 환경변수에 같은 이름으로 넣고 Redeploy

## 폭염저감시설 (선택)

| 파일 | 내용 | 출처 |
| --- | --- | --- |
| `raw/shade.xlsx` | 그늘막 위치 | 서울 열린데이터광장 OA-22309 |
| `raw/coolingfog.xlsx` | 쿨링포그 위치 | 서울 열린데이터광장 OA-22310 |
| `raw/coolingroad.csv` | 쿨링로드 19곳 | 서울시 보도자료로 만든 목록 (좌표는 역 위치 기준 대략값) |