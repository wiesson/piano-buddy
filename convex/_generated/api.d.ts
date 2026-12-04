/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agents from "../agents.js";
import type * as crons from "../crons.js";
import type * as hits from "../hits.js";
import type * as http from "../http.js";
import type * as keys from "../keys.js";
import type * as maintenance from "../maintenance.js";
import type * as newsletter from "../newsletter.js";
import type * as newsletterMail from "../newsletterMail.js";
import type * as pieces from "../pieces.js";
import type * as reports from "../reports.js";
import type * as sync from "../sync.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agents: typeof agents;
  crons: typeof crons;
  hits: typeof hits;
  http: typeof http;
  keys: typeof keys;
  maintenance: typeof maintenance;
  newsletter: typeof newsletter;
  newsletterMail: typeof newsletterMail;
  pieces: typeof pieces;
  reports: typeof reports;
  sync: typeof sync;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
