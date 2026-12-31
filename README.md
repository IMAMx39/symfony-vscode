<p align="center">
  <img src="packages/vscode/images/icon.png" width="96" alt="Compass for Symfony icon">
</p>

<h1 align="center">Compass for Symfony</h1>

<p align="center">
  Completion, go to definition, references, CodeLens and diagnostics for Symfony projects in VS Code:
  routes, Twig, services, translations, Doctrine, forms, security, assets and events.
</p>

> **Unofficial.** Compass for Symfony is a community extension. It is not affiliated with or endorsed
> by Symfony SAS. "Symfony" is a trademark of Symfony SAS, used here only to describe the framework
> the extension supports.

Compass brings to VS Code what the Symfony Plugin brings to PhpStorm: it links PHP, Twig and YAML
through the things Symfony wires together by name.
It works alongside a PHP extension such as Intelephense, which keeps handling generic PHP
(types, classes, methods). Compass only deals with what is specific to Symfony.

![Completing a route, its parameter and an entity property in Twig, then jumping to the controller](docs/images/demo.gif)

## Features

### Routes

- Completion of route names in `path()`, `url()`, `redirectToRoute()`, `generateUrl()`…, with path and methods.
- Go to definition (the `#[Route]` attribute, YAML or XML declaration), hover, Find All References.
- Completion of route parameters; diagnostics for unknown routes and missing parameters.
- CodeLens above controller actions: methods, path and number of usages.
- **Who can access this page?** A second CodeLens shows the firewall, the first matching `access_control` rule,
  `#[IsGranted]` on the class and the method, and `denyAccessUnlessGranted()` calls:
  `🔒 ROLE_EDITOR or IS_AUTHENTICATED_FULLY · firewall main`, `🔓 public`, or `🔓 security disabled`.
  Click it to see the rules involved. Hovering a role shows the roles it includes and the roles that grant it.
- **`Symfony: Go to route from URL`**: paste a URL (`https://localhost:8000/blog/42/edit?x=1`, `/contact`,
  `POST /contact`) and jump to the controller action. Routes are matched like Symfony does (requirements,
  optional parameters, HTTP methods, trailing slash redirects), in the router's order when `debug:router` ran.

![CodeLens on controller actions: route, usages and who can access the page](docs/images/codelens.png)

### Twig

- Template names in PHP and Twig (`render()`, `#[Template]`, `include`, `extends`, `embed`,
  `@Bundle/` namespaces): completion, go to definition, diagnostics, and a quick fix to create a missing template.
- Parent blocks in `{% block %}`, and variables passed by controllers, `include … with`, `set`, `for` and macros.
- Object properties after a dot (`product.category.name`): completion, hover and go to definition, from the types
  of the variables (typed controller arguments, `new`, repository `find*()` calls, return types and docblocks such
  as `Collection<int, Product>`, Doctrine associations), through `for`, `set`, `include … with` and `|first`.
- Filters, functions and tests from Twig, bundles and your own extensions (classic or attribute-based),
  with their signatures on completion and hover. Unknown ones are reported when every Twig extension of the
  project is known (compiled container and `vendor/` available).
- Symfony UX Twig components: `<twig:Alert>`, `component('…')`, `{% component %}` and their props, with a hover
  showing the class, template and props.
- CodeLens at the top of a template: number of usages and the controller actions that render it
  (`rendered by HomeController::about · GET /about`).

![Properties of an entity in a Twig template](docs/images/twig-properties.png)
![Twig filters with signatures](docs/images/twig-filters.png)
![Quick fix: create the missing template](docs/images/quick-fix.png)

### Services, parameters and translations

- Service IDs and `%parameters%` in YAML configuration and `#[Autowire]`: completion, definition,
  hover, diagnostics.
- **Injected implementation**: Go to Implementation (Ctrl+F12) and hover on a parameter typed with an
  interface (`NotifierInterface $smsNotifier`) show the service the container actually injects: compiled
  arguments, aliases, named aliases and `#[Target]`.
- Translation keys and domains (`trans()`, `|trans`, `{% trans %}`, `t()`): completion with the
  translated text, definition, hover, diagnostics, and a quick fix to add a missing key.
- **`Symfony: Show translations`**: a translation manager with one table per domain, keys × locales,
  built from your project's catalogues (YAML and XLIFF) plus the keys used in your code but missing from
  every catalogue. Filter by domain, search keys and values, show incomplete keys only, see the usages of
  each key. Double-click a cell to edit it: only the value changes in the catalogue (the YAML scalar or the
  XLIFF `<target>`), a missing key is added, a missing catalogue is created, and the file is saved for you.

![Translation manager: every key in every locale](docs/images/translations.png)

### Doctrine and forms

- Entity fields in `findBy()` criteria, QueryBuilder DQL (`->andWhere('p.name = :n')`) and full DQL
  (`createQuery('SELECT p FROM App\Entity\Product p …')`): completion, definition, unknown-field diagnostics.
- Form type options (`->add('name', TextType::class, ['label' => …])`) and field names from `data_class`.

![Doctrine fields in the QueryBuilder](docs/images/doctrine-fields.png)

### Other Symfony contexts

- `%env(…)%` variables from your `.env` files, with their values and env var processors.
- Security roles in `is_granted()`, `#[IsGranted]` and `security.yaml` (role hierarchy, voters).
- `asset()` paths (public/ and AssetMapper) and Stimulus controllers (`stimulus_controller()`, `data-controller`).
- Event names in `#[AsEventListener]`, `getSubscribedEvents()` and service tags, with their listeners.

![Environment variables in YAML](docs/images/env-completion.png)

### Stimulus and Live Components

- **Stimulus** in your templates: `data-action="click->hello#greet"`, `data-hello-target`, and the `data-hello-…-value`,
  `-class` and `-outlet` attributes, read from the controller (JavaScript or TypeScript). Also in `stimulus_action()`,
  `stimulus_target()` and the values of `stimulus_controller()`. Completion, go to definition and hover.
- **Live Components**, in the component's template: `data-model` (writable `#[LiveProp]`, with paths such as
  `product.name`), `data-live-action-param` and `live_action()` (`#[LiveAction]`), and the parameters of `#[LiveArg]`.

### Bundle configuration

- In `config/packages/*.yaml` (including `when@dev` blocks): completion of every bundle option, nested
  options, named entries such as `security.firewalls.<name>` and list items such as `access_control`, and of
  the allowed values (enums, booleans).
- Hover on an option: type, default value, allowed values, deprecation and documentation; Go to Definition
  opens the option in `config/reference.php`.
- Unknown options are reported (`framework.secrett`, with a suggestion), only when the options are known
  exactly for your project.
- Source: `config/reference.php`, generated by Symfony 7.4+ for your installed bundles. On older versions,
  `bin/console config:dump-reference` (trusted folders only), otherwise a built-in table for the main bundles
  of Symfony 7.4 (completion and hover only).

### Everyday comfort

- **Rename (F2)** a route, a translation key, a service ID or a parameter: the project's declaration
  (`#[Route]` name, YAML or XML key, catalogue key) and its static usages in PHP, Twig and YAML are renamed
  together. Refused for declarations outside the project (bundles) and for names already taken; usages that
  cannot be renamed (key with an unknown domain) are reported.
- **Go to Symbol in Workspace (Ctrl+T)**: routes, templates, services, parameters, translation keys,
  Twig components and events.
- **Inlay hints**: the translated text after `|trans` and `->trans()` (default locale), and optionally the path
  after `path()`, `url()`, `generateUrl()` and `redirectToRoute()`.
- Hovers on environment variables (value in each `.env` file), event names (constant, event class, listeners)
  and Twig components.

### Deprecations

- Deprecations raised while compiling the container (`var/cache/dev/*Deprecations.log`) are shown as
  struck-through warnings where they belong in your project: the method or class named in the message,
  your own file, or the configuration key in `config/packages/` for deprecated options.
  Useful before upgrading to the next major version of Symfony.
- **`Symfony: Show deprecations`** lists all of them, including those with no location in your project.

## Requirements

- VS Code 1.91 or later.
- A Symfony 6.4, 7.x or 8.x project (PHP 8.2+). Routes may be declared with attributes, YAML or XML
  (Symfony 8 itself no longer loads XML routes).
- Optional: PHP (locally or in Docker) to run `bin/console`. Without it, Compass relies on static analysis only.

New to Compass? Run **`Welcome: Open Walkthrough…`** and pick “Get started with Compass for Symfony”.

## How it works

Compass runs a language server that builds in-memory indexes of your project:

| Data | Source |
| --- | --- |
| Services, aliases, tags, parameters, event listeners | The compiled container (`var/cache/dev/*DebugContainer.xml`), completed by a static analysis of `config/` |
| Routes | `bin/console debug:router`, plus `#[Route]` attributes, YAML and XML |
| Templates | `templates/`, `twig.paths` and bundle templates |
| Translations | XLIFF, YAML and JSON catalogues of the application, bundles and components |
| Doctrine entities, forms, Twig extensions… | Parsed from your sources and `vendor/` with tree-sitter |

Indexing runs in the background and is updated as files change.
**`Symfony: Refresh index`** runs `cache:warmup` and rebuilds everything.
**`Symfony: Show index status`** prints what was indexed.
**`Symfony: Diagnose configuration`** opens a report of what the extension sees for each project: detected root,
Symfony version, settings, compiled container (found, age, older than your configuration), Docker paths
(`kernel.project_dir` of the container compared with `symfony.dockerWorkdir`), a real `bin/console` run with the
exact command line, and the state of each index, with the problems found and how to fix them first.
Attach it when you report an issue.

### Workspace Trust

`bin/console` executes your project's PHP code. It only runs in trusted workspaces.
In restricted mode, Compass still works through static analysis.

### Docker

```jsonc
// .vscode/settings.json
{
  "symfony.executor": "docker",
  "symfony.dockerService": "php",          // service name in docker-compose.yml
  "symfony.dockerWorkdir": "/var/www/html" // project root inside the container
}
```

Paths reported by the container are mapped back to your workspace through `symfony.dockerWorkdir`.
If something does not work, run **`Symfony: Diagnose configuration`**: it tests the console in the container
and tells you which setting to change.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `symfony.projectRoot` | `""` | Project root (folder of `composer.json`), relative to the workspace folder. Empty: auto-detection, including sub-folders of a monorepo. |
| `symfony.runConsoleOnStartup` | `true` | Run `bin/console debug:router` at startup (trusted workspaces only). |
| `symfony.consolePath` | `bin/console` | Path to the Symfony console. |
| `symfony.executor` | `local` | `local` or `docker`. |
| `symfony.phpPath` | `php` | PHP binary used by the `local` executor. |
| `symfony.dockerService` | `php` | Docker Compose service used by the `docker` executor. |
| `symfony.dockerWorkdir` | `""` | Project root inside the container. |
| `symfony.containerXmlPath` | `""` | Compiled container XML. Empty: the most recent `var/cache/dev/*DebugContainer.xml`. |
| `symfony.diagnostics.templates` | `true` | Report unknown templates. |
| `symfony.diagnostics.routes` | `true` | Report unknown routes and missing route parameters. |
| `symfony.diagnostics.translations` | `true` | Report translations missing from the default locale. |
| `symfony.diagnostics.services` | `true` | Report unknown services and parameters in `config/` YAML. |
| `symfony.diagnostics.doctrine` | `true` | Report unknown entity fields. |
| `symfony.diagnostics.deprecations` | `true` | Report deprecations from the last container compilation. |
| `symfony.diagnostics.config` | `true` | Report unknown bundle options in `config/packages/`. |
| `symfony.diagnostics.twig` | `true` | Report unknown Twig filters, functions and tests (when every Twig extension is known). |
| `symfony.inlayHints.translations` | `true` | Show the translated text after `\|trans` and `->trans()`. |
| `symfony.inlayHints.routes` | `false` | Show the route path after `path()`, `url()`, `generateUrl()` and `redirectToRoute()`. |
| `symfony.codeLens` | `true` | Show CodeLens on controller actions and templates. |
| `symfony.accessCodeLens` | `true` | Show who can access each controller action (firewall, `access_control`, `#[IsGranted]`). |

## Known limitations

- Only static values are understood: a template, route or key built from variables is ignored.
- Variables are not propagated from child templates or from templates that include the current one.
- Object types are inferred without a full PHP type analysis: values built by helper functions, generics other
  than collections (`@template`) and magic `__get()`/`__call()` members are not followed.
- Diagnostics that need a complete picture (unknown routes or services) are only reported when the
  corresponding index is complete, for example when the compiled container is available.
- Deprecations come from the last container compilation: runtime deprecations (`var/log/dev.log`) are not read,
  and locations are computed when the log changes, not while you edit the file.
- The translation manager shows and edits your project's catalogues only (not those of bundles in `vendor/`);
  JSON catalogues are shown but cannot be edited.
- Bundle options: shortcuts handled by Symfony's own normalization are accepted (singular forms, named rate
  limiters or locks), so a few mistakes in them may go unreported.
- Stimulus and Live Components: members inherited from a parent class or added by a trait are not listed, and
  unknown names are not reported.
- Rename does not move template files, and does not rename keys built from variables or nested YAML keys
  whose parent would change (only the last segment can be renamed).
- Messages are available in English and French only; command titles are always in English.

## Development

The repository is an npm workspace:

- `packages/server`: the language server. It has no dependency on the VS Code API and can be reused by other editors.
- `packages/vscode`: the VS Code client.

```bash
npm install
npm run build        # bundles the server and the client (esbuild)
npm run typecheck
npm test             # vitest, against fixtures/symfony-app (no PHP or Composer needed)
npm run package      # builds compass-symfony.vsix
```

`npm run fixture:setup` installs the fixture's Composer dependencies, warms its cache and regenerates
the frozen test data. It needs PHP 8.2+ and Composer, and is only required to test against a real
`vendor/` or to update the test data.

In VS Code, the **Extension Symfony (fixture)** launch configuration opens the fixture with the extension loaded.

## License

[MIT](LICENSE)
