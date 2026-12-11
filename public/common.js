/*
 * Shared by every page. Loaded before each page's own script.
 *
 * esc() makes text safe to place inside HTML *text and quoted attributes*.
 * It is NOT safe inside a JavaScript string in an inline handler — the
 * browser decodes &#39; back to a quote before the script runs. Inline
 * handlers carry numeric ids only; test/static.test.mjs enforces that.
 */
'use strict';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Western digits → Arabic-Indic, for display only */
const AR = n => String(n ?? '').replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
