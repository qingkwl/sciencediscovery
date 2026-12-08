// Copyright (C) 2026-2026 Huawei Technologies Co., Ltd
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from "node:assert/strict";

import { createTest } from "../../../test/support/tagged/compat.mjs";
import { FREE_SEARCH_ORDER, migrateLegacyWebSettings } from "./web.js";

const { test } = createTest(import.meta.url, { tags: ["category:ut", "os:linux", "arch:amd64", "arch:arm64"] });

const stored = {
  deepseekEnabled: false,
  fetchCacheTtlSeconds: 86_400,
  fetchProvider: "jina",
  paidSearchProviders: ["tavily"],
  proxyPolicy: "inherit",
  searchCacheTtlSeconds: 3_600,
};

test("a retired engine flag is dropped on read instead of failing the record", () => {
  // Field shape: keenable shipped in de72646e and was withdrawn; the saved
  // record kept "keenable": true. The strict validator then rejected the whole
  // record, session_store.load() threw, and every API route answered 503.
  const migrated = migrateLegacyWebSettings({
    ...stored,
    freeSearchEngines: { bing: true, "brave-html": true, duckduckgo: true, keenable: true },
  });
  assert.deepEqual(migrated.freeSearchEngines, { bing: true, "brave-html": true, duckduckgo: true });
  const unknown = Object.keys(migrated.freeSearchEngines as Record<string, boolean>)
    .filter((key) => !FREE_SEARCH_ORDER.includes(key as never));
  assert.deepEqual(unknown, [], "no key outside FREE_SEARCH_ORDER survives the migration");
});

test("a name we never shipped still reaches validation so a typo is a 400, not a silent drop", () => {
  // Dropping only RETIRED_FREE_SEARCH_ENGINES keeps write-path grading strict:
  // a client that sends "google" must be told, not quietly ignored.
  const migrated = migrateLegacyWebSettings({
    ...stored,
    freeSearchEngines: { bing: true, google: true },
  });
  assert.deepEqual(migrated.freeSearchEngines, { bing: true, google: true });
});

test("the retired-key sweep also runs on a record that needs the legacy translation", () => {
  // Both migrations on one record: the legacy searchProvider translation must
  // not resurrect a retired engine, and the retired key must not block it.
  const migrated = migrateLegacyWebSettings({
    ...stored,
    searchProvider: "ddgs",
    freeSearchEngines: { keenable: true, bing: false },
  });
  assert.deepEqual(migrated.freeSearchEngines, { bing: false });
  assert.equal("searchProvider" in migrated, false, "the legacy field is consumed");
});
