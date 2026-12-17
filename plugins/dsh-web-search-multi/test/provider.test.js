import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULTS,
  MultiSearchProvider,
  apply,
  inject,
  name,
} from "../lib/index.js";

const view = (value) => ({ get: () => value });

const CONFIG_FIELDS = [
  "provider",
  "tavilyApiKey", "tavilyApiKeyEnv", "tavilyBaseURL", "tavilyMaxResults", "tavilySearchDepth", "tavilyIncludeAnswer",
  "grokApiKey", "grokApiKeyEnv", "grokBaseURL", "grokModel",
  "openaiApiKey", "openaiApiKeyEnv", "openaiBaseURL", "openaiModel",
  "geminiApiKey", "geminiApiKeyEnv", "geminiBaseURL", "geminiModel",
];

function makeConfig(overrides = {}) {
  const config = {};
  for (const field of CONFIG_FIELDS) config[field] = view(overrides[field] ?? DEFAULTS[field]);
  return config;
}

const RESPONSES_DATA = {
  output: [
    {
      type: "message",
      content: [{
        type: "output_text",
        text: "the answer",
        annotations: [{
          type: "url_citation",
          url: "https://example.com/a?utm_source=openai",
          title: "A cited",
        }],
      }],
    },
    {
      type: "web_search_call",
      action: {
        sources: [
          { url: "https://example.com/a", title: "A search", description: "A snippet" },
          { url: "https://example.com/b", title: "B", description: "B snippet" },
          { url: "https://example.com/c", title: "C" },
        ],
      },
    },
  ],
};

test("module shape: cordis plugin contract", () => {
  assert.equal(name, "web-search-multi");
  assert.deepEqual(inject, ["web", "llm"]);
});

test("apply registers provider id multi and keeps the llm/stream hook", () => {
  const registered = [];
  const events = [];
  const ctx = {
    on: (event, listener) => {
      events.push({ event, listener });
      return () => {};
    },
    effect: (fn) => {
      fn();
      return () => {};
    },
    inject: () => {},
    web: {
      registerSearchProvider: (provider) => {
        registered.push(provider);
        return () => {};
      },
    },
    get: () => undefined,
  };
  apply(ctx, makeConfig({ provider: "openai", openaiBaseURL: "https://gw.example/v1" }));

  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "multi");
  assert.equal(registered[0].available(), true);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "llm/stream");
});

test("provider.available() follows the active provider baseURL", () => {
  const usable = new MultiSearchProvider(() => ({ provider: "openai", openaiBaseURL: "https://gw.example/v1" }));
  const broken = new MultiSearchProvider(() => ({ provider: "openai", openaiBaseURL: "not a url" }));
  const unknown = new MultiSearchProvider(() => ({ provider: "nope" }));

  assert.equal(usable.available(), true);
  assert.equal(broken.available(), false);
  assert.equal(unknown.available(), false);
});

test("search without any API key fails with WEB_PROVIDER_CREDENTIAL_MISSING", async () => {
  const provider = new MultiSearchProvider(() => ({
    provider: "openai",
    openaiApiKey: undefined,
    openaiApiKeyEnv: "OPENAI_API_KEY",
    openaiBaseURL: "https://gw.example/v1",
    openaiModel: "gpt-test",
  }));

  await assert.rejects(
    () => provider.search({ query: "deepseek" }),
    (error) => {
      assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
      assert.match(error.message, /OPENAI_API_KEY/);
      return true;
    },
  );
});

test("searchResponses puts cited URLs first, dedupes tracking params, and truncates to maxResults", () => {
  const provider = new MultiSearchProvider(() => ({}));

  const full = provider.parseResponsesOutput(RESPONSES_DATA);
  assert.equal(full.content, "the answer");
  assert.deepEqual(full.sources.map((source) => source.url), [
    "https://example.com/a",
    "https://example.com/b",
    "https://example.com/c",
  ]);
  // 引用条目排在前面，标题取引用里的；搜索结果补的 snippet 仍合并进来。
  assert.equal(full.sources[0].title, "A cited");
  assert.equal(full.sources[0].snippet, "A snippet");
  assert.equal(full.sources[1].snippet, "B snippet");
  assert.equal(full.truncated, false);

  const capped = provider.parseResponsesOutput(RESPONSES_DATA, 2);
  assert.equal(capped.sources.length, 2);
  assert.equal(capped.sources[0].url, "https://example.com/a");
  assert.equal(capped.sources[1].url, "https://example.com/b");
  assert.equal(capped.truncated, true);

  const exact = provider.parseResponsesOutput(RESPONSES_DATA, 3);
  assert.equal(exact.sources.length, 3);
  assert.equal(exact.truncated, false, "恰好等于上限不算截断");
});

test("searchResponses sends the Responses request and honors request.maxResults", async () => {
  const provider = new MultiSearchProvider(() => ({
    provider: "openai",
    openaiApiKey: "sk-test",
    openaiApiKeyEnv: "OPENAI_API_KEY",
    openaiBaseURL: "https://gw.example/v1/",
    openaiModel: "gpt-test",
  }));
  const originalFetch = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify(RESPONSES_DATA), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const result = await provider.search(
      { query: "deepseek", maxResults: 1 },
      new AbortController().signal,
    );
    assert.equal(seen.url, "https://gw.example/v1/responses");
    assert.equal(seen.init.headers.Authorization, "Bearer sk-test");
    assert.equal(seen.body.model, "gpt-test");
    assert.equal(seen.body.input, "deepseek");
    assert.deepEqual(seen.body.tools, [{ type: "web_search" }]);
    assert.deepEqual(seen.body.include, ["web_search_call.action.sources"]);
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].url, "https://example.com/a");
    assert.equal(result.truncated, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
