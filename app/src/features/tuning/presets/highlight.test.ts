/// <reference types="vite/types/importMeta.d.ts" />
import { compile } from '@llama-webui/presets';
import type { Diagnostic } from '@llama-webui/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assert, describe, it } from 'vitest';
import { highlightPreset } from './highlight';

const PROGRAMS = import.meta.glob<string>('../../../../../packages/webui-presets/src/testdata/syntax/*.preset', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const SOURCES = [
  ...Object.values(PROGRAMS),
  'ub = 512 § 3\nscore = tg',
  'preset "x\ndescription "a\\q"',
  '﻿preset "x" # <b>&amp;</b>\r\nub = if then',
];

const markup = (source: string, diagnostics: ReadonlyArray<Diagnostic> = []) =>
  renderToStaticMarkup(createElement('pre', null, highlightPreset(source, diagnostics)));
const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&amp;': '&' };
const text = (html: string) =>
  html.replaceAll(/<[^>]+>/g, '').replaceAll(/&(?:lt|gt|quot|#x27|amp);/g, (e) => ENTITIES[e] ?? e);

describe('highlightPreset', () => {
  it('the highlighted source is the source, character for character (#176)', () => {
    assert.isAbove(Object.keys(PROGRAMS).length, 5);
    for (const source of SOURCES) assert.strictEqual(text(markup(source, compile(source).diagnostics)), source);
  });

  it('a diagnostic underlines its span, across a mark when it must (#176)', () => {
    // The checker's span of an unknown function is its call, the number in it a mark of its own
    const source = 'preset "x"\nub = nope(1)';
    const underlined = [
      ...markup(source, compile(source).diagnostics).matchAll(/<span[^>]*underline[^>]*>([^<]*)<\/span>/g),
    ];
    assert.strictEqual(underlined.map((m) => m[1]).join(''), 'nope(1)');
    assert.match(markup(source, compile(source).diagnostics), /<span[^>]*underline[^>]*>nope\(<\/span>/);
    const across: Diagnostic = { message: 'x', severity: 'warning', line: 1, column: 1, length: 10 };
    const html = markup('preset "x"', [across]);
    assert.match(html, /<span[^>]*underline[^>]*>preset<\/span>/);
    assert.match(html, /<span[^>]*underline[^>]*>&quot;x&quot;<\/span>/);
  });

  it('the caret is an empty mark at its offset (#176)', () => {
    const html = renderToStaticMarkup(createElement('pre', null, highlightPreset('ub = 1', [], 4)));
    assert.match(html, /ub<\/span> =<span data-caret="true"><\/span> /);
  });
});
