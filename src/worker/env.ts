import type { ShowRoom } from './show-room';
import type { Workspace } from './workspace';

export interface Env {
  SHOW: DurableObjectNamespace<ShowRoom>;
  WORKSPACE: DurableObjectNamespace<Workspace>;
  ASSETS?: Fetcher;
  /** Signs every link. Set with `wrangler secret put SIGNING_SECRET`. */
  SIGNING_SECRET: string;
  APP_URL: string;
  DODO_PAYMENTS_ENVIRONMENT?: string;
  DODO_PAYMENTS_API_KEY?: string;
  DODO_PAYMENTS_WEBHOOK_KEY?: string;
  DODO_PRODUCT_PASS?: string;
  DODO_PRODUCT_STUDIO?: string;
}
