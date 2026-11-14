// Downloads the building footprints used by the tests from the city ArcGIS service.
// Usage: node scripts/fetch-fixtures.mjs [output path]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SERVICE =
  'https://services5.arcgis.com/mgrvZxGU0bSJbVld/arcgis/rest/services/Quadras_Lotes_Edificacoes/FeatureServer/0/query';
const BOUNDS = '-43.272,-22.930,-43.252,-22.915';
const PAGE_SIZE = 2000;
const output = process.argv[2] ?? 'test/real/footprints.json';

const features = [];
for (;;) {
  const params = new URLSearchParams({
    where: '1=1',
    geometry: BOUNDS,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'FID,ALTURA,Tipo,COD_LOTE',
    outSR: '4326',
    returnGeometry: 'true',
    f: 'geojson',
    resultOffset: String(features.length),
    resultRecordCount: String(PAGE_SIZE),
  });
  const response = await fetch(`${SERVICE}?${params}`, { signal: AbortSignal.timeout(90000) });
  if (!response.ok) throw new Error(`ArcGIS answered ${response.status}`);
  const page = (await response.json()).features ?? [];
  features.push(...page);
  console.error(features.length);
  if (page.length < PAGE_SIZE) break;
}

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(features));
console.log(`${features.length} features written to ${output}`);
