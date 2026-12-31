# Changelog

All notable changes to Compass for Symfony are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-31

### Added

- **Stimulus**: completion, go to definition and hover for `data-action`, targets, values, classes and outlets in
  templates, and for the arguments of `stimulus_action()`, `stimulus_target()` and `stimulus_controller()`.
- **Live Components**: completion, go to definition and hover for `data-model`, `data-live-action-param` and
  `live_action()`, from `#[LiveProp]`, `#[LiveAction]` and `#[LiveArg]`.
- **English messages**: diagnostics, hovers, CodeLens, reports, settings and the translation manager are now in
  English by default, and stay in French when VS Code is in French.
- **Getting started page** (`Welcome: Open Walkthrough…`): project detection, Workspace Trust, local PHP or Docker,
  and a final check of the configuration.
- Symfony 8 support, checked against a Symfony 8.1 project.

### Changed

- Smaller download: the JavaScript of the extension is about half its previous size (minified).
- New icon: a simpler compass in the same style as Gitlo, Bip and Creno, easier to read at small sizes.

### Fixed

- PHP startup warnings printed before the console output no longer break the reading of bundle options nor the
  version shown by `Symfony: Diagnose configuration`.

### Security

- Updated `minimatch`, bundled with the extension, to fix published advisories.

## [0.2.0] - 2026-12-07

### Added

- **`Symfony: Diagnose configuration`**: report of what the extension sees for each project (root, versions,
  settings, compiled container and its age, Docker paths, a real `bin/console` run, indexes), with the problems
  found and how to fix them.
- **Deprecations**: deprecations from the last container compilation (`var/cache/dev/*Deprecations.log`) are reported
  in the project's code and configuration (method or class named in the message, project file, deprecated
  configuration option), with Docker paths mapped back to the workspace. New `Symfony: Show deprecations` command
  and `symfony.diagnostics.deprecations` setting.
- **`Symfony: Go to route from URL`**: finds the routes matching a URL or path (requirements, optional parameters,
  HTTP method, trailing slash redirects) and opens the controller action.
- **Who can access this page?**: CodeLens above controller actions with the firewall, the first matching
  `access_control` rule, `#[IsGranted]` and `denyAccessUnlessGranted()`; click to see the rules.
  `symfony.accessCodeLens` setting. Hovering a role shows the roles it includes and the roles that grant it.
- **Injected implementation**: Go to Implementation and hover on a parameter typed with an interface show the
  service the container injects (compiled arguments, aliases, named aliases, `#[Target]`, `#[Autowire]`).
- **Bundle configuration**: completion, hover and definition of bundle options in `config/packages/*.yaml`
  (nested options, named entries, list items, allowed values), and unknown options reported. Options come
  from `config/reference.php` (Symfony 7.4+), otherwise `config:dump-reference`, otherwise a built-in table.
  `symfony.diagnostics.config` setting.
- **`Symfony: Show translations`**: translation manager (keys × locales per domain) for the project's catalogues,
  including keys used in the code but missing from every catalogue, with usages, filters and in-place editing
  (minimal change to the YAML or XLIFF catalogue, missing keys and catalogues created, file saved).
- **Object properties in Twig**: completion after a dot (`product.|`), hover and go to definition of properties
  and getters (`category` for `getCategory()`, `available` for `isAvailable()`), with types inferred from the
  controller (typed arguments, `new`, repository `find*()` calls, return types, docblocks, Doctrine associations)
  and followed through `for`, `set`, `include … with`, `|first`/`|last`, `loop` and component `this`.
- **Rename (F2)** routes, translation keys, service IDs and parameters: declaration and static usages in PHP,
  Twig and YAML, refused outside the project or for a name already taken.
- **Workspace symbols (Ctrl+T)**: routes, templates, services, parameters, translation keys, components, events.
- **Inlay hints**: translated text after `|trans` / `->trans()` (on by default), route path after `path()`,
  `url()`, `generateUrl()` and `redirectToRoute()` (off by default). `symfony.inlayHints.*` settings.
- Hovers on Twig filters, functions and tests (signature, extension), environment variables, events and components.
- **Unknown Twig filters, functions and tests** reported when every Twig extension is known (compiled
  container, Twig core read from `vendor/`). `symfony.diagnostics.twig` setting.
- CodeLens « rendu par `XController::action` » at the top of a template, with the route of the action.

## [0.1.0] - 2026-12-01

First public version.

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
