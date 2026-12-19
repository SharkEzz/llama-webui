// The highlighting worker: shiki converts a grammar's regexes the first time it uses it (hundreds of milliseconds
// for the first block of a reply), here, off the page's main thread (#104).
import type { HighlightReply, HighlightRequest } from './highlight';
import { render } from './shiki';

// `globalThis` is the worker's scope: the project has the DOM's types, whose `message` event and one-argument
// `postMessage` are the worker's too.
globalThis.addEventListener('message', (event: MessageEvent<HighlightRequest>) => {
  const { id, code, grammar } = event.data;
  const reply = (html: string | null) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's postMessage takes no origin
    globalThis.postMessage({ id, html } satisfies HighlightReply);
  };
  render(code, grammar).then(reply, () => reply(null));
});
