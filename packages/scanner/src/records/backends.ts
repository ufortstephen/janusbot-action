import type { ChangeRecord, Matcher } from "../types.ts";

/*
 * End-of-life backends and runtimes: Django, SQLAlchemy, Rails, Spring Boot, Python and .NET. Each is a migration too
 * big for one safe PR, so each is `scope: "issue"`: an issue that names its plan, and the plan in the dashboard for
 * accounts with the Migration retainer. Each was checked against its source on 2026-11-19 (Spring Boot's dates
 * through endoflife.date, which reads them from Spring's support roadmap).
 */

const DJANGO = "https://www.djangoproject.com/download/#supported-versions";
const SQLALCHEMY = "https://www.sqlalchemy.org/download.html";
const RAILS = "https://rubyonrails.org/maintenance";
const SPRING_BOOT = "https://spring.io/projects/spring-boot#support";
const PYTHON = "https://devguide.python.org/versions/";
const DOTNET = "https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core";

const pypi = (name: string, range: string): Matcher => ({ type: "dependency", package: name, range, ecosystem: "pypi" });
const GRADLE = /(^|\/)build\.gradle(\.kts)?$/;

export const backendMigrations: ChangeRecord[] = [
  {
    id: "django-5-1-end-of-life",
    provider: "django",
    category: "framework",
    target: "Django 5.1 and earlier",
    kind: "deprecated",
    summary:
      "Django 5.1 and every earlier series, 4.2 LTS included, no longer get security updates or bug fixes. 5.2 LTS is " +
      "supported until April 2028.",
    migration:
      "Upgrade to Django 5.2 LTS one feature release at a time, clearing each release's deprecation warnings before " +
      "the next.",
    sourceUrl: DJANGO,
    ecosystem: "pypi",
    appliesTo: { package: "django", range: "<5.2" },
    replacement: "Django 5.2 LTS",
    scope: "issue",
    plan: [
      "Run the test suite with `python -Wa` (or PYTHONWARNINGS=always) on the current version and fix every Django deprecation warning first.",
      "Check that each third-party app you use (Django REST framework, django-filter, Celery integrations and the like) has a release for the target version.",
      "Upgrade one feature release at a time (4.2 → 5.0 → 5.1 → 5.2), reading each release's notes for backwards-incompatible changes, and run the tests at each step.",
      "Check the Python version: Django 5.x needs Python 3.10 or later.",
      "Run `python manage.py makemigrations --check` and `migrate` against a copy of production data before deploying.",
    ],
    matchers: [pypi("django", "<5.2")],
    verified: true,
  },
  {
    id: "sqlalchemy-1-end-of-life",
    provider: "sqlalchemy",
    category: "framework",
    target: "SQLAlchemy 1.4 and earlier",
    kind: "deprecated",
    summary: "SQLAlchemy 1.4 and 1.3 are end of life: no longer maintained and considered legacy. 2.1 is the current release.",
    migration:
      "Move to the 2.0 style on 1.4 first (`future=True`, SQLALCHEMY_WARN_20=1), then upgrade to 2.x.",
    sourceUrl: SQLALCHEMY,
    ecosystem: "pypi",
    appliesTo: { package: "sqlalchemy", range: "<2.0" },
    replacement: "SQLAlchemy 2.x",
    scope: "issue",
    plan: [
      "Upgrade to the latest 1.4 release first, and run the tests with `SQLALCHEMY_WARN_20=1` and warnings turned into errors.",
      "Switch engines and sessions to 2.0 behaviour (`future=True`), and fix each RemovedIn20Warning: `session.query()` to `select()` with `session.execute()`, string SQL wrapped in `text()`, no more autocommit or bound metadata.",
      "Upgrade to SQLAlchemy 2.x and check the libraries that build on it (Flask-SQLAlchemy 3, Alembic, the database drivers).",
      "Optionally move models to the typed `Mapped[]` and `mapped_column()` style.",
      "Run the migrations and the slow queries against a copy of production data before deploying.",
    ],
    matchers: [pypi("sqlalchemy", "<2.0")],
    verified: true,
  },
  {
    id: "rails-7-end-of-life",
    provider: "rails",
    category: "framework",
    target: "Rails 7.2 and earlier",
    kind: "deprecated",
    summary: "Only Rails 8.0 and 8.1 are supported. Earlier series get no bug fixes or security releases.",
    migration: "Upgrade to Rails 8 one minor version at a time, switching on each version's new framework defaults as you go.",
    sourceUrl: RAILS,
    ecosystem: "rubygems",
    appliesTo: { package: "rails", range: "<8.0" },
    replacement: "Rails 8.1",
    scope: "issue",
    plan: [
      "Get the test suite green and free of deprecation warnings on the current version (`config.active_support.deprecation = :raise` in test).",
      "Upgrade one minor version at a time (7.0 → 7.1 → 7.2 → 8.0 → 8.1): bump the gem, run `bin/rails app:update`, and review each changed config file.",
      "Turn on each version's `new_framework_defaults` one setting at a time, then set `config.load_defaults` to the new version.",
      "Check the Ruby version each step needs (Rails 8 needs Ruby 3.2 or later) and the gems that pin Rails.",
      "Deploy each step on its own before starting the next.",
    ],
    matchers: [{ type: "dependency", package: "rails", range: "<8.0", ecosystem: "rubygems" }],
    verified: true,
  },
  {
    id: "spring-boot-3-end-of-life",
    provider: "spring-boot",
    category: "framework",
    target: "Spring Boot 3.5 and earlier",
    kind: "deprecated",
    effectiveDate: "2026-06-30",
    summary:
      "Open-source support ended for Spring Boot 3.5 on June 30, 2026, and earlier for every 2.x and 3.x release. Only " +
      "Spring Boot 4.0 and 4.1 get free fixes.",
    migration:
      "From 2.x, go to 3.5 first (Java 17, javax to jakarta), then to Spring Boot 4.",
    sourceUrl: SPRING_BOOT,
    ecosystem: "maven",
    replacement: "Spring Boot 4.1",
    scope: "issue",
    plan: [
      "On 2.x: upgrade to 2.7 first and fix its deprecation warnings, then move to Java 17 or later.",
      "Move from 2.7 to 3.5: rename javax.* imports to jakarta.* (OpenRewrite's Spring Boot 3 recipe does most of it), move to the SecurityFilterChain style of Spring Security 6, and add spring-boot-properties-migrator to find renamed properties.",
      "Move from 3.5 to 4.x by its migration guide, again with spring-boot-properties-migrator, and remove it once the startup warnings are gone.",
      "Check every library that pins Spring (Spring Cloud, Hibernate, Flyway or Liquibase, the database drivers) has a release for the target version.",
      "Run the integration tests and a staging deploy at each step.",
    ],
    matchers: [
      // Maven: the parent pom, or the BOM imported in dependencyManagement.
      { type: "dependency", package: "org.springframework.boot:spring-boot-starter-parent", range: "<4.0.0", ecosystem: "maven" },
      { type: "dependency", package: "org.springframework.boot:spring-boot-dependencies", range: "<4.0.0", ecosystem: "maven" },
      // Gradle: the plugin, by id or on the buildscript classpath.
      { type: "file", path: GRADLE, regex: /id\s*\(?\s*["']org\.springframework\.boot["']\s*\)?\s*version\s*["'][23]\./ },
      { type: "file", path: GRADLE, regex: /spring-boot-gradle-plugin:[23]\./ },
    ],
    verified: true,
  },
  {
    id: "python-3-9-end-of-life",
    provider: "python",
    category: "framework",
    subject: "python",
    target: "Python 3.9 and earlier",
    kind: "deprecated",
    effectiveDate: "2025-10-31",
    summary:
      "Python 3.9 reached end of life on October 31, 2025, 3.8 on October 7, 2024 and 2.7 on January 1, 2020. They get " +
      "no more security fixes. 3.11 through 3.14 are supported.",
    migration:
      "Move to Python 3.13 or 3.12: raise `requires-python`, `.python-version`, the Docker base image and CI, and run the tests.",
    sourceUrl: PYTHON,
    replacement: "Python 3.13",
    scope: "issue",
    plan: [
      "Pick the target (3.13, or 3.12 if a dependency isn't ready) and check each dependency has wheels for it.",
      "Raise the version everywhere it's pinned: `requires-python` in pyproject.toml, `.python-version`, runtime.txt, Dockerfile base images and the CI matrix.",
      "Run the tests with `-W error::DeprecationWarning` and fix what the removed modules break (distutils, asynchat, asyncore, imp and the other dead batteries).",
      "Run pyupgrade with the new minimum to drop compatibility code, and the type checker against the new version.",
      "Deploy to staging and watch for C-extension and wheel build failures.",
    ],
    matchers: [
      // A pin or a minimum that still allows 3.9 or earlier.
      { type: "file", path: /(^|\/)\.python-version$/, regex: /^\s*(2\.\d|3\.[0-9])(\.\d+)?\s*$/ },
      { type: "file", path: /(^|\/)pyproject\.toml$/, regex: /^\s*requires-python\s*=\s*["'][^"']*?(?:>=?|~=|==|\^)\s*(?:2(?:\.\d+)?|3\.[0-9])(?![\d])/ },
      { type: "file", path: /(^|\/)pyproject\.toml$/, regex: /^\s*python\s*=\s*["'][\^~>=\s]*(?:2(?:\.\d+)?|3\.[0-9])(?![\d])/ },
      { type: "file", path: /(^|\/)runtime\.txt$/, regex: /^\s*python-(2\.\d|3\.[0-9])\./ },
      { type: "file", path: /(^|\/)Dockerfile[^/]*$/, regex: /^\s*FROM\s+(?:\S+\/)?python:(2|3\.[0-9])(?![\d])/i },
    ],
    verified: true,
  },
  {
    id: "dotnet-9-end-of-support",
    provider: "dotnet",
    category: "framework",
    subject: "dotnet",
    target: ".NET 9 and earlier",
    kind: "deprecated",
    effectiveDate: "2026-11-10",
    summary:
      ".NET 8 (LTS) and .NET 9 (STS) reached end of support on November 10, 2026, after .NET 6 and 7 in 2024. .NET 10 " +
      "is the LTS release, supported until November 14, 2028.",
    migration: "Retarget to `net10.0`, update the Microsoft.* and ASP.NET Core packages to 10.x, and the SDK in global.json and CI.",
    sourceUrl: DOTNET,
    replacement: ".NET 10 LTS",
    scope: "issue",
    plan: [
      "Install the .NET 10 SDK and update `global.json`, the Docker images (mcr.microsoft.com/dotnet/*:10.0) and CI.",
      "Change `<TargetFramework>` to `net10.0` in each project, then update the Microsoft.*, ASP.NET Core and Entity Framework Core packages to 10.x.",
      "Read the breaking changes for each version you skip (8 → 9 → 10), and run the .NET Upgrade Assistant for the mechanical parts.",
      "Fix the new analyzer warnings and obsoletion errors, then run the tests.",
      "Deploy to staging and check startup, serialization and the database migrations.",
    ],
    matchers: [
      { type: "file", path: /\.(cs|fs|vb)proj$/, regex: /<TargetFrameworks?>[^<]*\b(net[5-9]\.0|netcoreapp\d\.\d)\b/ },
      { type: "file", path: /(^|\/)Directory\.Build\.props$/, regex: /<TargetFrameworks?>[^<]*\b(net[5-9]\.0|netcoreapp\d\.\d)\b/ },
      { type: "file", path: /(^|\/)Dockerfile[^/]*$/, regex: /^\s*FROM\s+mcr\.microsoft\.com\/dotnet\/[\w-]+:[5-9]\.0\b/i },
    ],
    verified: true,
  },
];
