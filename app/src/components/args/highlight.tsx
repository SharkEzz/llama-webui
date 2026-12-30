import { acceptsFlag, type FlagCatalog, reservedFlag } from '@llama-webui/shared';
import type { ReactNode } from 'react';

const isFlag = (t: string) => t.length > 1 && t.startsWith('-') && !/^-\d/.test(t);

/**
 * Arguments: known flags in blue, refused (`refused`, a reserved flag by default) in rose, unknown to `catalog` in
 * underlined amber; quoted values in green.
 */
export function highlightArgs(
  text: string,
  options: { catalog: FlagCatalog | null; refused?: (arg: string) => boolean },
): ReactNode {
  const { catalog, refused = (arg: string) => Boolean(reservedFlag(arg)) } = options;
  return text.split(/(\s+)/).map((tok, i) => {
    if (!tok || /^\s+$/.test(tok)) return tok;
    if (isFlag(tok)) {
      const name = tok.split('=')[0]!;
      const rest = tok.slice(name.length);
      const cls = refused(tok)
        ? 'text-tone-rose underline decoration-wavy decoration-tone-rose/70'
        : catalog && !acceptsFlag(catalog, tok)
          ? 'text-tone-amber underline decoration-dotted decoration-tone-amber/70'
          : 'text-tone-blue';
      return (
        // oxlint-disable-next-line react/no-array-index-key -- positional tokens recomputed on every render
        <span key={i}>
          <span className={cls}>{name}</span>
          {rest && <span className="text-foreground/85">{rest}</span>}
        </span>
      );
    }
    if (/^["']/.test(tok))
      return (
        // oxlint-disable-next-line react/no-array-index-key -- positional tokens recomputed on every render
        <span key={i} className="text-success">
          {tok}
        </span>
      );
    return (
      // oxlint-disable-next-line react/no-array-index-key -- positional tokens recomputed on every render
      <span key={i} className="text-foreground/85">
        {tok}
      </span>
    );
  });
}

/** Variables: KEY in teal, subdued “=”, plain value; malformed line underlined in rose. */
export function highlightEnv(text: string): ReactNode {
  return text.split('\n').map((line, i, all) => {
    const nl = i < all.length - 1 ? '\n' : '';
    const eq = line.indexOf('=');
    const key = eq > 0 ? line.slice(0, eq) : '';
    if (!line.trim()) return line + nl;
    if (eq <= 0 || !/^\s*[A-Za-z_][A-Za-z0-9_]*\s*$/.test(key)) {
      return (
        // oxlint-disable-next-line react/no-array-index-key -- positional tokens recomputed on every render
        <span key={i}>
          <span className="text-tone-rose underline decoration-tone-rose/70 decoration-wavy">{line}</span>
          {nl}
        </span>
      );
    }
    return (
      // oxlint-disable-next-line react/no-array-index-key -- positional tokens recomputed on every render
      <span key={i}>
        <span className="text-tone-teal">{key}</span>
        <span className="text-muted-foreground">=</span>
        <span className="text-foreground/90">{line.slice(eq + 1)}</span>
        {nl}
      </span>
    );
  });
}
