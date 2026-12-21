import type { ChangeRecord } from "../types.ts";

const pypiPage = (name: string) => `https://pypi.org/project/${name}/`;

/** PyPI packages that were deprecated or renamed, and major versions that were replaced. */
export const python: ChangeRecord[] = [
  {
    id: "pypi-sklearn-removed",
    provider: "scikit-learn",
    target: "sklearn package on PyPI",
    kind: "removed",
    effectiveDate: "2023-12-01",
    summary:
      "The sklearn package on PyPI is deprecated. Since December 1, 2023, installing it raises an error, so a " +
      "requirements file that lists it no longer installs.",
    migration: "Replace `sklearn` with `scikit-learn` in requirements and pyproject files. Code keeps `import sklearn`.",
    sourceUrl: pypiPage("sklearn"),
    ecosystem: "pypi",
    replacement: "scikit-learn",
    matchers: [{ type: "dependency", package: "sklearn", range: "*", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "pypi-pinecone-client-renamed",
    provider: "pinecone",
    target: "pinecone-client package",
    kind: "renamed",
    summary: "The Pinecone Python SDK was renamed from pinecone-client to pinecone. pinecone-client is deprecated and gets no updates.",
    migration:
      "Uninstall pinecone-client first, then install pinecone; having both installed causes confusing " +
      "interactions. The import name stays `pinecone`; check Pinecone's upgrading guide for API changes between versions.",
    sourceUrl: pypiPage("pinecone-client"),
    ecosystem: "pypi",
    replacement: "pinecone",
    matchers: [{ type: "dependency", package: "pinecone-client", range: "*", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "pypi-duckduckgo-search-renamed",
    provider: "pypi",
    target: "duckduckgo-search package",
    kind: "renamed",
    summary: "duckduckgo_search was renamed to ddgs. Its last release, 8.1.1, was in July 2025.",
    migration: "Install ddgs and change `from duckduckgo_search import DDGS` to `from ddgs import DDGS`.",
    sourceUrl: pypiPage("duckduckgo-search"),
    ecosystem: "pypi",
    replacement: "ddgs",
    matchers: [{ type: "dependency", package: "duckduckgo-search", range: "*", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "pypi-pypdf2-deprecated",
    provider: "pypi",
    target: "PyPDF2 package",
    kind: "deprecated",
    summary: "PyPDF2 3.0.x is the last PyPDF2 release. Development continues in pypdf.",
    migration:
      "Install pypdf and change `import PyPDF2` / `from PyPDF2 import PdfReader` to `from pypdf import PdfReader`. " +
      "Code already on PyPDF2 3.x names (PdfReader, PdfWriter) mostly works unchanged.",
    sourceUrl: pypiPage("PyPDF2"),
    ecosystem: "pypi",
    replacement: "pypdf",
    matchers: [{ type: "dependency", package: "pypdf2", range: "*", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "google-generativeai-python-deprecated",
    provider: "google",
    target: "google-generativeai Python SDK",
    kind: "deprecated",
    effectiveDate: "2025-11-30",
    summary:
      "The legacy Gemini Python SDK, google-generativeai, was deprecated on November 30, 2025 and isn't actively " +
      "maintained. It doesn't support newer features such as the Live API and Veo.",
    migration:
      "Install google-genai: `from google import genai`, `client = genai.Client()`, then " +
      "`client.models.generate_content(model=..., contents=...)` instead of `genai.GenerativeModel(...).generate_content(...)`.",
    sourceUrl: "https://ai.google.dev/gemini-api/docs/libraries",
    ecosystem: "pypi",
    replacement: "google-genai",
    matchers: [{ type: "dependency", package: "google-generativeai", range: "*", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "pypi-openai-v0",
    category: "sdk_major",
    provider: "openai",
    target: "openai Python SDK v0 (openai.ChatCompletion and friends)",
    kind: "deprecated",
    summary:
      "openai-python 1.0 (November 2023) replaced the module-level API (`openai.ChatCompletion.create`, " +
      "`openai.Completion.create`, `openai.api_key = ...`) with a client object. v0 gets no updates and doesn't " +
      "support the Responses API.",
    migration:
      "Upgrade openai to 1.x: `from openai import OpenAI`, `client = OpenAI()`, then " +
      "`client.chat.completions.create(...)` (or `client.responses.create(...)`). Responses are objects, so " +
      "`r['choices'][0]` becomes `r.choices[0]`. `openai migrate` rewrites most call sites.",
    sourceUrl: "https://github.com/openai/openai-python/discussions/742",
    ecosystem: "pypi",
    appliesTo: { package: "openai", range: "<1.0.0" },
    matchers: [{ type: "dependency", package: "openai", range: "<1.0.0", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "pypi-pydantic-v1",
    provider: "pydantic",
    target: "Pydantic V1",
    kind: "deprecated",
    summary:
      "Pydantic 2 (June 2023) replaced V1. V1 gets no new features, and libraries built on Pydantic have moved to " +
      "V2: LangChain 0.3 and later require it.",
    migration:
      "Upgrade pydantic to 2.x. `bump-pydantic` rewrites most of it: `.dict()` → `.model_dump()`, " +
      "`.parse_obj()` → `.model_validate()`, `@validator` → `@field_validator`, `class Config` → " +
      "`model_config = ConfigDict(...)`. Code that can't move yet can import `pydantic.v1` on 2.x.",
    sourceUrl: "https://docs.pydantic.dev/latest/migration/",
    ecosystem: "pypi",
    appliesTo: { package: "pydantic", range: "<2.0.0" },
    matchers: [{ type: "dependency", package: "pydantic", range: "<2.0.0", ecosystem: "pypi" }],
    verified: true,
  },
  {
    id: "pypi-langchain-1",
    provider: "langchain",
    target: "LangChain before 1.0",
    kind: "new_version",
    summary:
      "LangChain 1.0 (October 2025) is the stable release. Agents are built with `create_agent`, and the legacy " +
      "chains, retrievers and agent helpers moved to the langchain-classic package.",
    migration:
      "Upgrade langchain to 1.x. Replace `initialize_agent` / `AgentExecutor` with `create_agent`. Keep legacy " +
      "chains working by installing langchain-classic and importing from `langchain_classic`. Provider classes come " +
      "from their own packages, e.g. `from langchain_openai import ChatOpenAI` instead of `langchain.chat_models`.",
    sourceUrl: "https://docs.langchain.com/oss/python/migrate/langchain-v1",
    ecosystem: "pypi",
    appliesTo: { package: "langchain", range: "<1.0.0" },
    matchers: [{ type: "dependency", package: "langchain", range: "<1.0.0", ecosystem: "pypi" }],
    verified: true,
  },
];
