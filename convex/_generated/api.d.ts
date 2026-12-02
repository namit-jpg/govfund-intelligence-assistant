/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as crons from "../crons.js";
import type * as db from "../db.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as jobs from "../jobs.js";
import type * as lib_ai from "../lib/ai.js";
import type * as lib_analytics from "../lib/analytics.js";
import type * as lib_fecClient from "../lib/fecClient.js";
import type * as lib_filters from "../lib/filters.js";
import type * as lib_fuzz from "../lib/fuzz.js";
import type * as lib_ingest from "../lib/ingest.js";
import type * as lib_matcher from "../lib/matcher.js";
import type * as lib_normalizer from "../lib/normalizer.js";
import type * as lib_records from "../lib/records.js";
import type * as lib_scan from "../lib/scan.js";
import type * as lib_tables from "../lib/tables.js";
import type * as lib_tecParser from "../lib/tecParser.js";
import type * as lib_tracker from "../lib/tracker.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  crons: typeof crons;
  db: typeof db;
  files: typeof files;
  http: typeof http;
  jobs: typeof jobs;
  "lib/ai": typeof lib_ai;
  "lib/analytics": typeof lib_analytics;
  "lib/fecClient": typeof lib_fecClient;
  "lib/filters": typeof lib_filters;
  "lib/fuzz": typeof lib_fuzz;
  "lib/ingest": typeof lib_ingest;
  "lib/matcher": typeof lib_matcher;
  "lib/normalizer": typeof lib_normalizer;
  "lib/records": typeof lib_records;
  "lib/scan": typeof lib_scan;
  "lib/tables": typeof lib_tables;
  "lib/tecParser": typeof lib_tecParser;
  "lib/tracker": typeof lib_tracker;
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
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
};
