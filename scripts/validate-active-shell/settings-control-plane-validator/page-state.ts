import { assertDeepEqualJson, assertFieldsMatch } from "../assertions.ts";
import { appOwnedSettingsCompatibilityRedirects } from "../app-contract-constants.ts";
import { expectedIaGroupByMatrixPageId, matrixRouteScopes, settingsIaRef } from "./constants.ts";
import { pageById } from "./shared.ts";

export function validateSettingsPageStateMatrix(
  pageStateMatrix,
  compatibilityRedirects = appOwnedSettingsCompatibilityRedirects,
) {
  assertDeepEqualJson(
    pageStateMatrix?.settings_compatibility_redirects,
    compatibilityRedirects,
    "Page-state Settings compatibility redirects",
  );
  for (const [pageId, expected] of Object.entries(matrixRouteScopes)) {
    assertFieldsMatch(pageById(pageStateMatrix, pageId), {
      settings_ia_ref: settingsIaRef,
      route_id: expected.route_id,
      route_scope: expected.route_scope,
      ia_group: expectedIaGroupByMatrixPageId[pageId],
    }, pageId);
  }
  for (const [matrixId, redirectKey, label] of [
    ["update", "update", "Update"],
    ["settings_local_services", "local-services", "Local Services"],
    ["settings_personalization", "personalization", "Personalization"],
  ]) {
    assertDeepEqualJson(
      pageById(pageStateMatrix, matrixId).compatibility_redirect,
      compatibilityRedirects[redirectKey],
      `${label} compatibility redirect page state`,
    );
  }
}
