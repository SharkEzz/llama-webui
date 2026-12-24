import { NodeHttpClient } from '@effect/platform-node';
import { Layer } from 'effect';
import type { HttpClient } from 'effect/http';

/**
 * An HTTP client on `node:http` and `node:https` agents of its own. `Layer.fresh` is what makes them its own: the
 * layers of `NodeHttpClient` share one client inside, which a layer graph builds once, so without it every client of the
 * app would get the options of the first one built (its proxy, its keep-alive, whether it verifies certificates).
 */
export const ownClient = (options: NodeHttpClient.HttpAgentOptions): Layer.Layer<HttpClient.HttpClient> =>
  Layer.fresh(NodeHttpClient.layerNodeHttpOptions(options));
