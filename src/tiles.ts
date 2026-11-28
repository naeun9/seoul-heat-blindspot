const CARTO_KEY = import.meta.env.VITE_CARTO_KEY as string | undefined;

/** CARTO 래스터 타일 주소 (키가 있으면 ?key= 붙임) */
export const cartoTiles = (style: string) =>
  `https://{s}.basemaps.cartocdn.com/${style}/{z}/{x}/{y}{r}.png${CARTO_KEY ? `?key=${CARTO_KEY}` : ''}`;