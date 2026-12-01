# Changelog

All notable changes to Compass for Symfony are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

First version, not yet published on the Marketplace or Open VSX.

### Added

- **Language server** independent from VS Code (reusable by other LSP clients), with a thin VS Code client.
  Indexing runs in the background; requests always answer with the current state of the indexes.
- **Project detection**: Symfony 6.4 / 7.x projects at the workspace root or in sub-folders (monorepos),
  `symfony.projectRoot` setting, status bar item and `Symfony: Show index status` command.
- **`bin/console`**: run locally or through `docker compose exec`, only in trusted workspaces.
  `Symfony: Refresh index` runs `cache:warmup` and re-indexes.
  Without the console, everything falls back to static analysis.
- **Twig templates**: completion, go to definition and diagnostics for template names in PHP and Twig
  (`render()`, `#[Template]`, `include`, `extends`, `embed`…), including `@Bundle/` namespaces and `twig.paths`.
- **Routes**: completion, definition, hover and diagnostics for route names
  (`path()`, `url()`, `redirectToRoute()`, `generateUrl()`…).
  Sources are `debug:router`, `#[Route]` attributes, YAML and XML.
  Route parameters are completed and missing ones are reported.
- **Services and parameters**: completion, definition, hover and diagnostics in YAML configuration and `#[Autowire]`.
  The compiled container XML is used when available, with a static analysis of `config/` otherwise.
- **Translations**: completion, definition, hover and diagnostics for keys and domains
  (`trans()`, `|trans`, `{% trans %}`, `t()`…), reading XLIFF, YAML and JSON catalogues.
- **Doctrine**: completion, definition and diagnostics for entity fields in `findBy()` criteria,
  QueryBuilder DQL and full DQL (`createQuery()`).
  Entity names are completed after `FROM` / `JOIN`.
- **Forms**: completion and definition of type options, and of field names in `->add()` from `data_class`.
- **Find All References and CodeLens**: usages of templates, routes, translations and services;
  routes above controller actions; usage counts at the top of templates.
- **Quick fixes**: create a missing template, add a missing translation key.
- **Advanced Twig**:
  - parent blocks;
  - variables passed by controllers, `include … with`, `set`, `for` and macros;
  - filters, functions and tests from Twig, bundles and project extensions, with signatures;
  - Symfony UX Twig components (`<twig:Alert>`, `component()`, props).
- **Other Symfony contexts**:
  - `%env()%` variables from `.env` files;
  - security roles (`is_granted()`, `#[IsGranted]`, `security.yaml`);
  - `asset()` paths (public/ and AssetMapper);
  - Stimulus controllers (`stimulus_controller()`, `data-controller`);
  - event names (`#[AsEventListener]`, `getSubscribedEvents()`).
