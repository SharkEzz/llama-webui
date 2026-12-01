// Loaded with CodeMirror when an environment field first renders.
import { CodeEditor, type CodeEditorProps } from '@/components/code/CodeEditor';
import { ENV_CODE } from './envLanguage';

/** The code editor with the environment variables' language. */
export function EnvCodeEditor(props: Omit<CodeEditorProps, 'extensions'>) {
  return <CodeEditor {...props} extensions={ENV_CODE} />;
}
