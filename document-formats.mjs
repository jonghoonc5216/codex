export const DOCUMENT_FORMATS=Object.freeze([
  {extension:'.pdf',parser:'.pdf',mime:'application/pdf'},
  {extension:'.hwp',parser:'.hwp',mime:'application/x-hwp'},
  {extension:'.hwt',parser:'.hwp',mime:'application/x-hwp'},
  {extension:'.hwpx',parser:'.hwpx',mime:'application/hwp+zip'},
  {extension:'.hwtx',parser:'.hwpx',mime:'application/hwp+zip'},
  {extension:'.docx',parser:'.docx',mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
  {extension:'.txt',parser:'.txt',mime:'text/plain'}
]);
export const DOCUMENT_ACCEPT=DOCUMENT_FORMATS.map(format=>format.extension).join(',');
export const DOCUMENT_FORMAT_LABELS=DOCUMENT_FORMATS.map(format=>format.extension.slice(1).toUpperCase());
export const documentFormat=name=>DOCUMENT_FORMATS.find(format=>String(name||'').toLowerCase().endsWith(format.extension));
export const DOCUMENT_FORMAT_HELP='PDF·HWP·HWT·HWPX·HWTX·DOCX·TXT';
