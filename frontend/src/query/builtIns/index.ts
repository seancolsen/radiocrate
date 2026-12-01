// The app's built-in defaults, defined in code rather than seeded as rows
// (specs/2026-12-built-in-defaults): one file per kind.

import { BUILT_IN_CONTEXTUAL_QUERY_IDS } from "./contextualQueries";
import { BUILT_IN_PRESETS } from "./presets";

export * from "./contextualQueries";
export * from "./fields";
export * from "./presets";
export * from "./tables";

/** Every fixed id a built-in goes by, which saved queries, open tabs and the
 * user's rows refer to. Never reused, never changed, and each unique (a test
 * holds them to that). */
export const BUILT_IN_IDS: readonly string[] = [
  ...BUILT_IN_PRESETS.map((p) => p.id),
  ...Object.values(BUILT_IN_CONTEXTUAL_QUERY_IDS),
];
