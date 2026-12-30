import references from './factor-references.json' with {type:'json'};
import { standards } from './standards.mjs';

const factorImages = Object.entries(references).flatMap(([kind, {pages}]) =>
  pages.map(page => `factor-pages/${kind}-${page}.webp`));
const catalogs = Object.values(standards).map(({data})=>data);
const bundledManuals = Object.values(standards).map(({pdf})=>pdf);
export const pumsemFiles = ['index.html','style.css','app.mjs','worker.js','converter.py','browser_engine.py','catalog.py','catalog_tables.py','national_catalog.py','field_catalog.py','quantity_catalog.py','traffic_catalog.py',
  'standards.mjs','manual-store.mjs','workload-rules.mjs','national-workload.mjs','environment-workload.mjs','quantity-workload.mjs','quantity-factors.mjs',
  'traffic-workload.mjs','disaster-workload.mjs','disaster-pages.json','survey-labor.mjs','indemnity.mjs','fee-preview.mjs','fee-rules.json',
  ...catalogs,...bundledManuals,'workbook-templates.zip','labor-rates.json','company-format.json',
  'factor-references.json', ...factorImages]
  .map(file => '품셈내역/' + file);
