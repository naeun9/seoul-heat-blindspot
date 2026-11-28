// 서울 행정동 경계 생성
// 원본: https://github.com/vuski/admdongkor (HangJeongDong_verYYYYMMDD.geojson)
// 사용: node scripts/build-boundaries.mjs <원본 geojson 경로>
import fs from 'node:fs';
import path from 'node:path';
import mapshaper from 'mapshaper';

const src = process.argv[2];
if (!src) {
  console.error('원본 geojson 경로를 넣어주세요: node scripts/build-boundaries.mjs HangJeongDong_ver20260701.geojson');
  process.exit(1);
}

const all = JSON.parse(fs.readFileSync(src, 'utf8'));
const seoul = {
  type: 'FeatureCollection',
  features: all.features
    .filter((f) => f.properties.sidonm === '서울특별시')
    .map((f) => ({
      type: 'Feature',
      properties: {
        code: f.properties.adm_cd2,
        gu: f.properties.sggnm,
        dong: f.properties.adm_nm.split(' ').slice(2).join(' '),
      },
      geometry: f.geometry,
    })),
};

const out = await mapshaper.applyCommands(
  '-i seoul.json -simplify 25% keep-shapes -o format=geojson precision=0.00001 dong.geojson',
  { 'seoul.json': JSON.stringify(seoul) },
);

const target = path.resolve('public/data/dong.geojson');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, out['dong.geojson']);
console.log(`행정동 ${seoul.features.length}개 → ${target} (${(fs.statSync(target).size / 1024).toFixed(0)}KB)`);
