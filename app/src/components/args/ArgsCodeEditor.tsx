// Loaded with CodeMirror when an arguments field first renders.
import type { FlagCatalog } from '@llama-webui/shared';
import { Option } from 'effect';
import { useMemo } from 'react';
import { CodeEditor, type CodeEditorProps } from '@/components/code/CodeEditor';
import { argsLanguage } from './argsLanguage';

interface ArgsCodeEditorProps extends Omit<CodeEditorProps, 'extensions'> {
  catalog: FlagCatalog | null;
  /** Why an argument is refused. */
  issue: (arg: string) => Option.Option<string>;
}

/** The code editor with the arguments' language: colours, flag completion and help, Shift+Alt+F. */
export function ArgsCodeEditor({ catalog, issue, ...props }: ArgsCodeEditorProps) {
  const extensions = useMemo(() => argsLanguage(catalog, (arg) => Option.isSome(issue(arg))), [catalog, issue]);
  return <CodeEditor {...props} extensions={extensions} />;
}
