import references from './factor-references.json' with {type:'json'};

const factorImages = Object.entries(references).flatMap(([kind, {pages}]) =>
  pages.map(page => `factor-pages/${kind}-${page}.webp`));
export const pumsemFiles = ['index.html','style.css','app.mjs','worker.js','converter.py','browser_engine.py','catalog.py','catalog_tables.py','national_catalog.py','manual-store.mjs','workload-rules.mjs','national-workload.mjs','indemnity.mjs','fee-preview.mjs','fee-rules.json',
  'standard.pdf','landscape-catalog.json','national-standard.pdf','national-catalog.json','workbook-templates.zip','labor-rates.json','company-format.json',
  'factor-references.json', ...factorImages]
  .map(file => '품셈내역/' + file);
