# Plan : extension VS Code pour Symfony (équivalent du Symfony Plugin de PhpStorm)

## Contexte

Je veux développer une extension VS Code qui apporte à Symfony ce que le **Symfony Plugin de PhpStorm** (Haehnchen/idea-php-symfony2-plugin) apporte à PhpStorm : complétion, navigation, diagnostics et liens entre PHP, Twig et YAML.

Contraintes d'architecture :
- **Client + serveur LSP**. Le serveur doit être réutilisable plus tard dans une extension Zed, donc **aucune dépendance à l'API VS Code côté serveur**.
- Stack : **TypeScript strict**, Node.js LTS, `vscode-languageclient` / `vscode-languageserver`, `web-tree-sitter` (WASM) pour parser le PHP, le Twig et le YAML.
- Projets Symfony cibles : **Symfony 6.4 / 7.x, PHP 8.2+**. Les routes sont déclarées en attributs `#[Route]` ; il faut aussi prendre en charge le YAML et le XML.
- Les projets peuvent tourner **dans Docker**. La console Symfony doit pouvoir s'exécuter via `docker compose exec <service> php bin/console ...`.
- L'extension doit **cohabiter avec Intelephense**. Elle ne réimplémente pas l'analyse PHP générique : elle ne traite que ce qui est propre à Symfony.

## Structure du dépôt

```
symfony-vscode/
├── package.json                # npm workspaces
├── tsconfig.base.json
├── packages/
│   ├── server/                 # serveur LSP, indépendant de l'éditeur
│   │   ├── src/
│   │   │   ├── server.ts               # point d'entrée LSP
│   │   │   ├── project/                # détection du projet Symfony, config
│   │   │   ├── parsing/                # init tree-sitter, requêtes (.scm)
│   │   │   ├── index/                  # index en mémoire : templates, routes, services, traductions
│   │   │   ├── sources/                # lecteurs : container XML, debug:router JSON, fichiers twig, xliff/yaml
│   │   │   ├── console/                # exécuteur bin/console (local | docker)
│   │   │   └── features/               # completion, definition, references, diagnostics, codelens
│   │   └── test/
│   └── vscode/                 # client VS Code (fin)
│       ├── src/extension.ts
│       └── package.json        # manifest de l'extension, contributes.configuration
└── fixtures/
    └── symfony-app/            # mini projet Symfony utilisé par les tests
```

## Réglages de l'extension

- `symfony.consolePath` (défaut `bin/console`)
- `symfony.executor` : `"local"` | `"docker"`
- `symfony.dockerService` (ex. `php`)
- `symfony.phpPath` (défaut `php`)
- `symfony.containerXmlPath` (auto-détecté dans `var/cache/dev/*DebugContainer.xml` si vide)
- `symfony.dockerWorkdir` (ex. `/var/www/html`) : racine du projet dans le conteneur, pour convertir les chemins conteneur ↔ hôte
- `symfony.diagnostics.templates|routes|translations|services|doctrine` (défaut `true`) : familles de diagnostics
- `symfony.codeLens` (défaut `true`) : routes au-dessus des actions de contrôleur, usages en tête des templates

## Sources de données (par ordre de priorité)

1. **XML du conteneur compilé** (`var/cache/dev/App_KernelDevDebugContainer.xml`) : services, alias, tags, paramètres.
2. **`bin/console debug:router --format=json`** : routes (nom, chemin, méthodes, contrôleur).
3. **Parsing statique** (fallback si le cache est absent) : attributs `#[Route]` dans `src/`, fichiers `config/routes/*.yaml`, `config/services.yaml`.
4. **Fichiers** : `templates/**/*.twig`, ainsi que les chemins Twig et namespaces `@Bundle/` lus dans `config/packages/twig.yaml` ; `translations/*.{xlf,yaml}`.

Le serveur maintient un **index en mémoire**, reconstruit au démarrage puis mis à jour de façon incrémentale par un file watcher. Une commande `Symfony: Refresh index` lance `cache:warmup` puis réindexe.

## Jalons

Chaque jalon doit compiler, passer les tests et être utilisable seul. **Ne pas passer au jalon suivant sans que les critères d'acceptation soient vérifiés.**

### Jalon 0 : squelette
- [x] Monorepo npm workspaces, build `esbuild`, lancement F5 (Extension Development Host).
- [x] Le client démarre le serveur ; le serveur logue « Symfony project detected » si `composer.json` contient `symfony/framework-bundle`.
- [x] `web-tree-sitter` est initialisé avec les grammaires PHP, Twig et YAML (fichiers WASM embarqués dans le package).
- [x] Exécuteur de console `local` et `docker`, avec timeout et gestion d'erreur.
- [x] **Acceptation** : F5 ouvre `fixtures/symfony-app`, la détection apparaît dans l'output channel, `npm test` passe.

### Jalon 1 : templates Twig
- [x] Index de tous les templates, avec leur nom logique (`base.html.twig`, `@Admin/x.html.twig`).
- [x] **Complétion** des noms de templates dans :
  - [x] PHP : `$this->render('…')`, `renderView`, `#[Template('…')]`
  - [x] Twig : `{% extends %}`, `{% include %}`, `{% embed %}`, `{% import %}`, `include()`
- [x] **Aller à la définition** (Ctrl+clic) sur ces chaînes.
- [x] **Diagnostic** si le template n'existe pas.
- [x] **Acceptation** : tests unitaires sur la fixture pour chaque contexte et vérification manuelle dans l'Extension Host.

### Jalon 2 : routes
- [x] Index des routes (debug:router JSON, sinon parsing des attributs `#[Route]` et du YAML).
- [x] Complétion et définition (vers la méthode du contrôleur) dans :
  - [x] PHP : `redirectToRoute`, `generateUrl`, `UrlGeneratorInterface::generate`
  - [x] Twig : `path()`, `url()`
- [x] Hover : chemin, méthodes HTTP, paramètres requis.
- [x] Diagnostic : route inconnue.
- [x] **Acceptation** : tests unitaires sur la fixture pour chaque contexte et vérification manuelle dans l'Extension Host.

### Jalon 3 : services et paramètres
- [x] Lecture du XML du conteneur.
- [x] Complétion des IDs de services et des `%paramètres%` dans le YAML (`config/services.yaml`, `config/packages/*.yaml`).
- [x] Définition : ID de service vers la classe PHP.
- [x] Complétion de `#[Autowire(service: '…')]` et `#[Autowire('%…%')]`.
- [x] **Acceptation** : tests unitaires sur la fixture pour chaque contexte et vérification manuelle dans l'Extension Host.

### Jalon 4 : traductions
- [x] Index des clés par domaine (XLIFF et YAML).
- [x] Complétion et définition dans `->trans('…')`, `|trans`, `{% trans %}`, `t('…')`.
- [x] Diagnostic (avertissement) : clé absente de la locale par défaut.
- [x] **Acceptation** : tests unitaires sur la fixture pour chaque contexte et vérification manuelle dans l'Extension Host.

### Jalon 5 : Doctrine et formulaires (optionnel)
- [x] Complétion des noms de champs dans `findBy(['…'])` et `createQueryBuilder` à partir des attributs `#[ORM\Column]`.
- [x] Complétion des options des `FormType` les plus courants.
- [x] **Acceptation** : tests unitaires sur la fixture pour chaque contexte et vérification manuelle dans l'Extension Host.

### Jalon 6 : projets réels
- [x] Paquet installable : `npm run package` produit `compass-symfony.vsix` (nom d'origine : `symfony-vscode.vsix`) ; configuration F5 « Extension Symfony (autre projet) ».
- [x] Détection d'un projet Symfony dans un sous-dossier du workspace (monorepo : `backend/`, `app/`…) ; réglage `symfony.projectRoot` pour forcer la racine.
- [x] Indicateur dans la barre d'état (indexation en cours, nombre de routes, services, traductions, état de la console) et commande « Symfony: Show index status ».
- [x] Réglages pour activer ou désactiver chaque famille de diagnostics (templates, routes, traductions).
- [x] Mesure sur un vrai projet (temps d'indexation et mémoire par index), optimisations si nécessaire.
- [x] **Acceptation** : tests unitaires et de bout en bout, vérification sur au moins un vrai projet local et Docker, sans erreur dans la sortie « Symfony ».

### Jalon 7 : références inverses et CodeLens
- [x] Index des usages dans le PHP, le Twig et le YAML du projet : templates, routes, clés de traduction, services (et paramètres).
- [x] « Find All References » (Shift+F12) depuis un template, un nom de route (attribut `#[Route]`), une clé de catalogue, un ID de service.
- [x] CodeLens : chemin et méthodes de la route au-dessus des actions de contrôleur ; nombre d'usages au-dessus d'un template.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host.

### Jalon 8 : corrections rapides et diagnostics
- [x] Code action « Créer le template » sur le diagnostic de template inconnu.
- [x] Code action « Ajouter la clé » dans le catalogue de la locale par défaut (YAML ou XLIFF).
- [x] Paramètres de route : complétion dans `path('x', {…})` / `generateUrl('x', [...])`, diagnostic si un paramètre requis manque.
- [x] Diagnostic service ou paramètre inconnu en YAML (seulement si le XML du conteneur est présent).
- [x] Doctrine : diagnostic de champ inconnu dans `findBy` et le DQL du QueryBuilder.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, aucun faux positif sur un vrai projet (fait) ; vérification manuelle dans l'Extension Host (fait).

### Jalon 9 : Twig avancé
- [x] Complétion des noms de blocs du template parent dans `{% block %}`.
- [x] Complétion des variables passées par `render()` / `#[Template]` au template.
- [x] Filtres, fonctions et tests Twig du projet et des bundles (extensions taguées `twig.extension`) : complétion et définition.
- [x] Composants Symfony UX : `<twig:Composant>` et `component('…')`.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture (avec et sans `vendor/`), essai sur un vrai projet (fait) ; vérification manuelle dans l'Extension Host (fait).

### Jalon 10 : autres contextes Symfony
- [x] `%env(…)%` : complétion à partir de `.env`, `.env.local` et `.env.<env>`.
- [x] Rôles : `is_granted('ROLE_…')`, `#[IsGranted]`, à partir de `security.yaml` (`role_hierarchy`, `access_control`).
- [x] Assets : `asset('…')` (public/ ou AssetMapper), `stimulus_controller('…')` (assets/controllers/).
- [x] Événements : `#[AsEventListener(event: …)]`, `getSubscribedEvents()`.
- [x] Doctrine : DQL dans `createQuery('SELECT … FROM …')` ; formulaires : noms de champs de `->add('…')` d'après `data_class`.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture (avec et sans `vendor/`), essai sur un vrai projet (fait) ; vérification manuelle dans l'Extension Host (fait).

### Jalon 11 : publication
- [x] README avec captures, CHANGELOG, icône, champ `repository` et licence.
- [x] CI GitHub Actions : `npm run typecheck` et `npm test` sous Linux et Windows.
- [x] Publication sur le Marketplace et l'Open VSX.
- [ ] (plus tard) Extension Zed réutilisant `packages/server`.

### Jalon 12 : dépréciations, URL → route, implémentation injectée
- [x] Dépréciations de la compilation du conteneur (`var/cache/dev/*Deprecations.log`) en diagnostics « Deprecated » : fichier du projet, méthode ou classe citée dans le message, option de configuration citée (clé YAML de `config/packages/`) ; chemins Docker convertis.
- [x] Commande « Symfony: Show deprecations » : toutes les dépréciations, y compris celles sans emplacement dans le projet.
- [x] Commande « Symfony: Go to route from URL » : URL ou chemin → route(s) correspondante(s) (exigences, paramètres facultatifs, méthodes) → action du contrôleur.
- [x] Aller à l'implémentation (Ctrl+F12) et hover sur un type injecté (`NotifierInterface $smsNotifier`) : service que le conteneur injecte vraiment (alias, alias nommés, `#[Target]`).
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host (fait).

### Jalon 13 : qui peut accéder à cette page ?
- [x] Lecture de la configuration de la sécurité : pare-feux (`pattern`, `host`, `methods`, `security: false`, `request_matcher`), `access_control` (`path`, `methods`, `roles`, conditions), `role_hierarchy` (blocs `when@dev` et `config/packages/dev/` compris).
- [x] CodeLens au-dessus de chaque action routée : pare-feu, règle `access_control` (première qui correspond, comme Symfony), `#[IsGranted]` de la classe et de la méthode, `denyAccessUnlessGranted()` dans la méthode ; « public » ou « sécurité désactivée » sinon. Un clic affiche les règles appliquées.
- [x] Survol d'un rôle (`#[IsGranted]`, `is_granted()`, security.yaml) : rôles qu'il inclut et rôles qui l'accordent (`role_hierarchy`).
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host (fait).

### Jalon 14 : gestionnaire de traductions
- [x] Tableau clés × locales par domaine : catalogues du projet (pas ceux des bundles), plus les clés utilisées dans le code mais absentes de tous les catalogues ; nombre d'usages par clé.
- [x] Commande « Symfony: Show translations » : vue (webview) avec filtres (domaine, recherche, « manquantes seulement »), clic vers la déclaration et les usages.
- [x] Édition directe d'une cellule : modification minimale du catalogue (YAML : la valeur seule ; XLIFF : le `<target>`), ajout de la clé si elle manque (comme « Ajouter la clé »), création du catalogue si la locale n'en a pas ; enregistré par le client.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host (fait).

### Jalon 15 : clés de configuration
- [x] Arbre des options de chaque extension : `config/reference.php` (Symfony 7.4+, généré par Symfony) ; sinon `bin/console config:dump-reference <alias>` (dossier approuvé) ; sinon table figée embarquée (générée depuis la fixture).
- [x] Complétion des clés dans `config/packages/**/*.yaml` (racine, blocs `when@`, prototypes comme `firewalls.<nom>`, listes comme `access_control`) et des valeurs autorisées (énumérations, booléens).
- [x] Survol d'une clé : type, valeurs autorisées, défaut, documentation, dépréciation ; définition vers `config/reference.php`.
- [x] Diagnostic « option inconnue » seulement avec une source fiable (reference.php du projet ou console), jamais avec la table figée ; réglage `symfony.diagnostics.config`.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, aucun faux positif sur un vrai projet, vérification manuelle dans l'Extension Host (fait).

### Jalon 16 : propriétés des objets dans Twig
- [x] Type des variables d'un template : transmises par `render()` / `#[Template]` (paramètres typés, `new`, repositories `find*()`, `getRepository(X::class)`, variables affectées, types de retour et docblocks), `include … with`, `{% set %}`, `{% for %}`, `loop`, `this` d'un composant, `app`.
- [x] Complétion après `.` : propriétés publiques, accesseurs `getX`/`isX`/`hasX` (raccourcis comme Twig), autres méthodes publiques ; classes du projet et de `vendor/`, associations Doctrine.
- [x] Survol (déclaration, type, classe) et définition d'un attribut ; survol d'une variable typée.
- [x] Pas de diagnostic « propriété inconnue » (choix : pas encore).
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host (fait).

### Jalon 17 : confort au quotidien
- [x] Renommer (F2) une route, une clé de traduction, un ID de service, un paramètre : déclaration du projet et usages statiques (PHP, Twig, YAML) ; refusé pour une déclaration hors du projet ou un nom déjà pris ; usages non renommables signalés. Pas de déplacement de template (plus tard).
- [x] Symboles du workspace (Ctrl+T) : routes, templates, services, paramètres, clés de traduction, composants, événements.
- [x] Inlay hints : traduction (locale par défaut) après `|trans` / `->trans()` (actif par défaut), chemin après `path()` / `url()` / `generateUrl()` / `redirectToRoute()` (inactif par défaut).
- [x] Survols : filtres, fonctions et tests Twig, variables d'environnement, événements, composants.
- [x] Diagnostic « filtre, fonction ou test Twig inconnu » (index Twig complet seulement) ; réglage `symfony.diagnostics.twig`.
- [x] CodeLens « rendu par `XController::action` » en tête d'un template.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host (fait).

### Jalon 18 : publication 0.2.0
- [x] Commande « Symfony: Diagnose configuration » : rapport (Markdown) par projet : racine et détection, versions (contrainte et version installée de Symfony), `vendor/`, réglages, XML du conteneur (trouvé, âge, plus ancien que la config), chemins Docker (`kernel.project_dir` du conteneur ↔ `symfony.dockerWorkdir` / exécuteur), test réel de la console (commande exacte, durée, erreur et conseil), état des index et des diagnostics qui en dépendent ; problèmes et conseils en tête. Commande serveur réutilisable par un autre client.
- [x] Publication automatisée : workflow GitHub déclenché par un tag `v*` (typecheck, tests, paquet, `vsce publish`, `ovsx publish`), Marketplace par publication de confiance (OIDC), Open VSX par jeton en secret.
- [x] README et CHANGELOG prêts pour la 0.2.0 ; version 0.2.0.
- [x] **Acceptation** : tests unitaires et de bout en bout sur la fixture, vérification manuelle dans l'Extension Host, publication de la 0.2.0 sur le Marketplace (fait ; Open VSX plus tard).

### Jalon 19 : version 0.3.0
- [x] Socle : `minimatch` à jour, JavaScript livré minifié (`keepNames`), Symfony 8 vérifié sur une copie de la fixture en 8.1.
- [x] Stimulus et Live Components dans les templates : complétion, définition et survol (tests unitaires et de bout en bout).
- [x] Messages en anglais, traduits en français (client, manifeste et serveur).
- [x] Page de bienvenue (walkthrough) : console, Docker, Workspace Trust.
- [x] README : GIF et captures des points forts.
- [x] CHANGELOG ; version 0.3.0.
- [x] **Acceptation** : vérification manuelle dans l'Extension Host (fait), publication.

## Décisions techniques

- Grammaires tree-sitter : les `.wasm` sont versionnés dans `packages/server/grammars/` (versions dans `VERSIONS.json`, régénération : `npm run grammars`). PHP et YAML sont extraits des paquets npm ; Twig (`gbprod/tree-sitter-twig`) est recompilé avec `tree-sitter-cli`, car les `.wasm` publiés utilisent un format `dylink` refusé par `web-tree-sitter` 0.27. `web-tree-sitter` est figé en version exacte.
- Fixture : `npm test` ne dépend ni de Composer ni de Docker ; un `DebugContainer.xml` et un `debug:router` JSON figés sont versionnés comme données de test.
- XML du conteneur : lecture en streaming (`sax`), asynchrone.
- Définition vers un contrôleur : résolution `Class::method` → fichier via le mapping PSR-4 de `composer.json`.
- Fichiers de configuration (`twig.yaml`…) : lus avec la bibliothèque `yaml` ; tree-sitter sert aux documents ouverts, quand on a besoin des positions.
- Features : fonctions pures dans `features/`, composées dans `server.ts` (une connexion LSP n'accepte qu'un gestionnaire par requête, ex. `onCompletion`).
- `bin/console` (exécute le code PHP du projet) : lancé automatiquement au démarrage seulement si le dossier est approuvé (Workspace Trust, transmis par `initializationOptions.workspaceTrusted`) et si `symfony.runConsoleOnStartup` est vrai. Sinon : analyse statique seule.
- Routes, Symfony 7.4 : `resource: routing.controllers` (recette par défaut) est lu comme un import d'attributs de `src/` (les contrôleurs à `#[Route]` autoconfigurés par le prototype `App\`). Les fichiers sans « Route » ne sont pas parsés.
- Projets : détectés à la racine de chaque dossier du workspace, sinon dans ses sous-dossiers sur deux niveaux (hors `vendor/`, `node_modules/`, `var/` et dossiers cachés) ; `symfony.projectRoot` force la racine. État des index : notification `symfony/status` et commande `symfony.status` (texte), réutilisables par un autre client que VS Code.
- Usages (références inverses) : PHP et Twig de tout le projet, YAML de `config/` ; ni `vendor/`, `var/`, `public/`, `translations/` (déclarations), `node_modules/` ni dossiers cachés. Mêmes détections que la complétion, valeurs statiques seulement. Le contenu d'un document ouvert (même non enregistré) remplace celui du disque ; relu du disque à la fermeture. Un template est trouvé sous tous ses noms (`admin/x.html.twig`, `@Admin/x.html.twig`) ; une clé de traduction de domaine inconnu (variable) compte pour tous les domaines.
- « Find All References » : symbole sous le curseur (chaîne reconnue), sinon déclaration sur la ligne (route `#[Route]`/YAML/XML, clé de catalogue, service ou paramètre YAML), sinon nom de classe PHP (ses services, alias compris), sinon template Twig courant. CodeLens cliquables via la commande client `symfony.showReferences` (uri, position, emplacements LSP), non déclarée par le serveur : chaque client l'implémente (VS Code : `editor.action.showReferences`).
- Corrections rapides : « Créer le template » dans la première racine du projet de son namespace (squelette `extends 'base.html.twig'` + `block body` pour une page `.html.twig`, vide pour un fragment `_x` ou un autre format) ; « Ajouter la clé » dans chaque catalogue du projet de la locale par défaut (simple avant `+intl-icu`), sous la table YAML la plus profonde qui préfixe la clé, ou après la dernière unité XLIFF ; valeur provisoire `__clé` (convention de `translation:extract`). Domaine sans catalogue du projet : création de `<default_path>/<domaine>.<locale>.yaml`.
- Paramètres de route : seuls les littéraux (hash Twig, tableau PHP) aux clés statiques sont vérifiés ; les paramètres `_x` (`_locale`…) viennent du contexte de la requête et ne sont pas exigés.
- Services inconnus (YAML de `config/`) : avec le XML du conteneur seulement ; un service est connu s'il est dans le XML, la config statique ou `ContainerXXX/removed-ids.php` (privés inlinés, dossier désigné par le PHP voisin du XML). Ignorés : `@?id`, `decorates:`, chemins `@XBundle/…`, `alias:`/`parent:` hors d'une section `services:`, paramètres `.x`.
- Champs Doctrine inconnus : entité connue seulement ; un chemin qui traverse une association (`p.category.name`) ou s'arrête sur un embarqué (`p.price`) n'est pas signalé. Analyse sur un arbre tree-sitter à part (asynchrone).
- Routes : `debug:router` fait foi ; le parsing statique apporte les emplacements et couvre les fichiers modifiés depuis. Diagnostic « route inconnue » seulement si l'index est complet (console, ou configuration entièrement comprise statiquement).
- Services : le XML du conteneur fait foi, mais Symfony en retire les services privés inutilisés ; l'analyse statique de la config (prototypes `App\:`, alias, paramètres) les complète et fournit les déclarations. Le XML figé des tests a ses chemins locaux remplacés par `/app`.
- Traductions : catalogues lus directement (pas de console), dans l'ordre de `FrameworkExtension` (composants validator/form/security-core, bundles, `translator.paths`, `default_path`, récursif). Pour les composants et les bundles, seules la locale par défaut et les fallbacks sont indexées. La locale par défaut vient de `framework.default_locale` (paramètres résolus via l'index des services, `%kernel.project_dir%` = racine locale), sinon de `kernel.default_locale` du conteneur. Diagnostic « traduction absente » seulement si le domaine a au moins un catalogue dans la locale par défaut.
- Doctrine : entités lues par tree-sitter dans les dossiers de mapping `type: attribute` de `doctrine.yaml` (traits et superclasses mappées inclus, champs embarqués dépliés en `price.amount`, comme Doctrine). L'entité visée est déduite sans analyse de types : `$this` d'un repository (`repositoryClass`, `parent::__construct(…, X::class)`, `@extends …<X>`), `getRepository(X::class)`, paramètres et propriétés typés `XRepository`, variables affectées dans la même fonction ; alias DQL de la fonction (`createQueryBuilder`, `from`, `join`).
- Formulaires : options lues dans les sources (`configureOptions()` du type et de ses classes parentes, `getParent()`, extensions taguées `form.type_extension` dans le XML du conteneur) ; oracle des tests : `debug:form` pour les 44 types de la fixture. Sans `vendor/`, table figée générée depuis `debug:form` (`src/sources/forms/builtinFormOptions.json`, régénérée par `npm run fixture:setup`).
- Twig, contexte du curseur : le code en cours de frappe est incomplet (`{{ x|`), tree-sitter n'y produit que des nœuds ERROR. Un scanner lexical (`parsing/twigScan.ts`) parcourt les directives depuis le début du document (chaînes et parenthèses suivies) et classe la position : filtre après `|`, test après `is`/`is not`, début d'opérande (fonctions et variables), nom de bloc ; rien après `.`, sur une clé de hash ou un nom déclaré (`set`, `for`, `macro`, `import … as`). La définition, sur du code complet, utilise l'arbre.
- Twig, blocs : parents = `{% extends %}` (statique) puis récursivement les leurs ; `{% use %}` passe avant le parent ; dans `{% embed 'x' %}`, le parent est x. Les templates parents sont lus (éditeur sinon disque) et parsés à la demande.
- Twig, variables : celles transmises par un littéral (`render('x', [...])`, `renderView`, `renderBlock` (3e argument), `TemplatedEmail::htmlTemplate()->context([...])`, tableaux retournés par une méthode `#[Template]`, `include`/`embed … with {…}`, `include('x', {…})`) sont enregistrées avec l'usage du template dans l'index des usages. S'y ajoutent les variables déclarées avant le curseur (`set`, `for` dans la boucle, `import … as`, `from … import`, arguments d'une macro, qui isole sa portée), les props d'un composant et les globales (`app`, `twig.globals`). Un template ne voit pas les variables de ses enfants ni de ses includers (pas de propagation).
- Twig, filtres/fonctions/tests : cœur de Twig (CoreExtension, EscaperExtension) lu dans `vendor/`, sinon table embarquée (`src/sources/twig/builtinTwig.json`, générée depuis `debug:twig` par `npm run fixture:setup`) ; services tagués `twig.extension` / `twig.attribute_extension` du XML du conteneur (fichier par PSR-4, `vendor/` compris) ; classes de `src/` (`new TwigFilter('x', …)` et `#[AsTwigFilter('x')]`), relues à l'enregistrement. Comme Twig, le dernier nom déclaré gagne. Signature calculée si le callable est une méthode de la même classe. Oracle des tests : `debug:twig` (`test/data/debug-twig.json`) ; `bin/console debug:twig` n'est pas exécuté par l'extension.
- Composants Symfony UX : actifs si `symfony/ux-twig-component` est installé ou requis, ou si `twig_component.yaml` existe. Classes `#[AsTwigComponent]` / `#[AsLiveComponent]` de `src/` (nom et template déduits de `twig_component.defaults` comme `TwigComponentPass`, props = propriétés publiques) ; anonymes = templates de `anonymous_template_directory` (`Button/Primary.html.twig` → `Button:Primary`, `X/index.html.twig` → `X`, props lues dans `{% props %}`). La syntaxe `<twig:X …>` est du contenu pour la grammaire Twig : analysée sur le texte.
- Variables d'environnement : fichiers `.env*` de la racine (sauf `.env.local.php`), tous environnements, dans l'ordre de `Dotenv::loadEnv()`, plus les défauts `env(NOM)` des paramètres. Relus à la demande quand leur date change (pas de file watcher). Détection textuelle sur la ligne : `%env(…)%` (YAML, chaînes PHP), `env('…')`, `$_ENV['…']`, `$_SERVER['…']`, `getenv('…')` ; les processeurs (`resolve:`…) sont proposés après les variables. Pas de diagnostic « variable inconnue » : elle peut venir de l'environnement réel (Docker, serveur).
- Rôles : `role_hierarchy` (clés et valeurs) et `access_control` de `config/packages/[<env>/]security.yaml` (blocs `when@` compris), constantes chaîne des voters de src/ (classes qui étendent `…Voter`), littéraux `'ROLE_…'` de src/, attributs spéciaux (IS_AUTHENTICATED_FULLY, PUBLIC_ACCESS…). Contextes : `is_granted()` / `is_granted_for_user()` (Twig), `#[IsGranted]`, `isGranted()`, `denyAccessUnlessGranted()`, `isGrantedForUser()` (PHP), `roles:` et `role_hierarchy` du YAML de sécurité. Pas de diagnostic (les voters acceptent des attributs arbitraires).
- Assets : public/ (sans `.php` ni fichiers cachés) et dossiers `framework.asset_mapper.paths` (chemins logiques, namespace compris) ; AssetMapper actif s'il est installé, requis dans composer.json ou configuré. Contrôleurs Stimulus : `stimulus.controller_paths` (défaut assets/controllers), noms comme `ControllersMapGenerator`, plus les contrôleurs UX activés dans controllers.json. Relus au plus toutes les 3 s (public/ et assets/ ne sont pas surveillés). Les assets des bundles (vendor/) ne sont pas listés.
- Stimulus et Live Components (`features/stimulus.ts`) : balise HTML analysée sur le texte autour du curseur (directives Twig et guillemets sautés). `sources/assets/stimulusSource.ts` lit le contrôleur JS/TS sans analyseur complet (texte masqué, puis membres de premier niveau de la classe) : `static targets/values/classes/outlets`, méthodes et champs fléchés publics, sans les rappels de Stimulus ; relu à chaque requête. `data-action` propose `contrôleur#méthode` d'un bloc, contrôleurs du document d'abord. Live : seulement dans le template d'un composant `#[AsLiveComponent]` ; `#[LiveProp]` modifiables et leurs chemins, `#[LiveAction]`, `#[LiveArg]`. Membres hérités ou de traits non suivis, pas de diagnostic. La fixture n'importe pas les routes de LiveComponentBundle (fichier PHP, que l'analyse statique des routes ne lit pas).
- Symfony 8 : `config/reference.php` écrit `array<X>` (sans type de clé) pour les tables à noms libres ; les routes XML n'existent plus.
- Événements : appels `addListener` des services tagués `event_dispatcher` du XML du conteneur (dont `debug.event_dispatcher` quand le profiler décore le dispatcher, et les dispatchers des firewalls), alias de `event_dispatcher.event_aliases`, constantes des classes connues (KernelEvents, ConsoleEvents, FormEvents, SecurityEvents, AuthenticationEvents, WorkflowEvents) lues dans vendor/, sinon table embarquée (`src/sources/events/builtinEvents.json`, générée par `npm run fixture:setup`), et classes `*Events` de src/ (classe d'événement lue dans `@Event("…")`). La définition va à la constante.
- DQL complet (`createQuery()`, `setDQL()`) : premier argument reconstitué (chaînes et `X::class` concaténés) ; alias lus dans le DQL (FROM, JOIN, UPDATE, DELETE ; jointures `p.assoc x` résolues par l'index des entités). Complétion des champs et des entités (FQCN, `\` doublés dans une chaîne "…"), définition, diagnostic « champ inconnu » comme pour le QueryBuilder.
- Formulaires, noms de champs : `->add('…')` dans une classe dont `configureOptions()` déclare `data_class` (`setDefaults([...])` ou `setDefault()`) ; propriétés de la classe lue par PSR-4 (toutes visibilités, paramètres promus, traits, classes parentes), sans les champs déjà ajoutés. Pas de `data_class` héritée d'un type parent.
- Fixture : Doctrine ORM 3 et DoctrineBundle 3 (SQLite, aucune base nécessaire), symfony/form, symfony/ux-twig-component (composant `Alert` à classe, anonymes `Button:Primary` et `card`), extensions Twig du projet (`AppExtension` classique, `TextFilters` à attributs), symfony/security-bundle (`role_hierarchy`, `access_control`, voter `PostVoter`), symfony/asset, asset-mapper et stimulus-bundle (contrôleurs `hello`, `admin--user-list`), événements du projet (`ShopEvents`, `LocaleSubscriber`, `ExceptionListener`), `.env.dev` versionné, DTO de formulaire `ContactData`, `ShopController` (sans route) qui rend `shop/show.html.twig` avec des variables typées (getters des entités, `_card.html.twig` inclus avec `with`).
- Fixture : tous les composants `symfony/*` sont fixés en `7.4.*` (sans Flex, Composer installait des composants 8.x en dépendances transitives).

- Dépréciations : journal `<classe>Deprecations.log` écrit par `Kernel::initializeContainer()` à côté du XML du conteneur (tableau PHP sérialisé, lu par `sources/php/unserialize.ts`, longueurs en octets). Emplacement, dans l'ordre : fichier du déclencheur puis premier appelant s'ils sont dans le projet (hors vendor/, var/) ; classe du projet citée entre guillemets (méthode citée, la sienne ou celle de la classe parente, via PSR-4) ; option de configuration citée dans un message qui parle d'option ou de nœud (pas de service) : clé YAML la plus profonde de `config/packages/` (racine et blocs `when@`), niveaux implicites sautés (`entity_managers.default`), à égalité le fichier nommé d'après la clé racine ; sinon sans emplacement (commande `symfony.deprecations`). Chemins du conteneur : `symfony.dockerWorkdir`, sinon racine déduite des chemins `…/vendor/`. Diagnostics « Warning » avec le tag Deprecated ; emplacements calculés quand le journal change (surveillé), pas pendant l'édition. Les dépréciations d'exécution (`var/log/dev.log`) ne sont pas lues. Données de test : `test/data/containerDeprecations.log` (chemins `/app`, re-sérialisé par PHP), à côté du XML figé : `symfony.containerXmlPath` vers ce XML suffit pour les tests de bout en bout.
- URL → route : commande serveur `symfony.matchUrl` (arguments `[url]`) ; le client choisit la route et ouvre l'emplacement. Chemins compilés comme `RouteCompiler` (séparateurs, exigences sans ancres, paramètres facultatifs en fin de chemin, `{!x}`), regex JS avec le drapeau `u`, sinon sans (exigence propre à PCRE) ; ni hôte, ni schéma, ni `condition`. HEAD accepté avec GET ; à une barre oblique finale près = redirection (GET/HEAD). Toutes les routes qui correspondent sont renvoyées, dans l'ordre de l'index : celui de debug:router fait foi (`orderReliable`), l'ordre statique est approximatif.
- Implémentation injectée (`textDocument/implementation` et survol, sur le type ou le nom d'un paramètre de méthode) : arguments du constructeur dans le XML du conteneur (`<argument type="service">`, lus pour chaque service), sinon règles de l'AutowirePass : `#[Autowire(service:)]`, `#[Target]` (nom normalisé comme `Target::parseName`), alias nommé `Type $param`, alias `Type`. Rien si la classe injectée est le type lui-même (Intelephense suffit). Fixture : `App\Notification\NotifierInterface` (alias vers `EmailNotifier`, alias nommé `$smsNotifier` vers `SmsNotifier`), utilisé par `OrderNotifier`.
- Qui peut accéder : `sources/security/securityConfig.ts` lit pare-feux, access_control et role_hierarchy (security.yaml puis `config/packages/dev/`, section `security` puis `when@dev` ; pare-feux fusionnés par nom, access_control : dernière définition, il n'est pas fusionnable). Pour chaque route d'une action, un chemin d'exemple est construit (défaut, valeur qui satisfait l'exigence, sinon `x`) puis confronté, comme Symfony, au premier pare-feu (`pattern` non ancré, `methods`, `host` et `request_matcher` → « sous condition ») et à la première règle access_control (`path` non ancré ; méthodes partielles et `ips`/`host`/`allow_if`… signalées dans le titre). Les rôles d'une règle : l'un suffit ; règle, `#[IsGranted]` (classe, méthode ; `new Expression` → « expression ») et `denyAccessUnlessGranted()` : tous requis. Hors pare-feu ou `security: false` : pas de contrôle (⚠ si un `#[IsGranted]` exige quand même un rôle). Titres en texte (🔒/🔓) pour tout client LSP ; clic → SHOW_REFERENCES_COMMAND avec pare-feu, règle et attributs. Réglage `symfony.accessCodeLens`. Survol d'un rôle : rôles inclus (ordre de RoleHierarchy) et rôles qui l'accordent.
- Gestionnaire de traductions : commandes serveur `symfony.translationTable` (sans argument : un tableau par projet indexé) et `symfony.setTranslation` (`{project, domain, locale, key, value}`), fonctions pures dans `features/translationTable.ts`. Tableau : catalogues du projet (hors vendor/) dans l'ordre de chargement, le dernier qui déclare une clé gagne (comme l'index) ; colonnes = locale par défaut, fallbacks, autres locales des catalogues ; clés utilisées (domaine statique) absentes de tous les catalogues, bundles compris, en lignes « non déclarée » ; un usage de domaine inconnu compte pour tous les domaines. Modification : valeur remplacée dans le catalogue qui la déclare (`yamlValueReplacement` : le scalaire seul, style gardé, guillemets ajoutés si la valeur ne se relit pas telle quelle ou est un mot réservé YAML 1.1 ; `xliffTargetReplacement` : contenu du `<target>`, attributs gardés, ajouté après `<source>` s'il manque), sinon insertion comme « Ajouter la clé » (catalogue simple avant `+intl-icu`), sinon `<domaine>.<locale>.yaml` créé à côté des catalogues du domaine (default_path sinon) ; JSON non modifiable. Le serveur applique par `workspace/applyEdit` (annulable), le client enregistre le fichier ; la vue se rafraîchit sur `symfony/status` (envoyé aussi quand un catalogue ou des usages changent). Webview du client : `packages/vscode/media/translations.{js,css}` (CSP à nonce, variables du thème), valeurs `__clé` signalées « à traduire ».
- Clés de configuration : `sources/config/` (`configTree.ts` : arbre commun ; `referenceShapes.ts` : formes Psalm `@psalm-type XConfig = array{…}` du docblock de `config/reference.php`, extensions reliées par `ConfigType`, commentaires `// doc // Default: x // Deprecated: y`, `...<string, X>` = clés libres ; `dumpReference.ts` : YAML de `config:dump-reference` lu ligne à ligne, la bibliothèque yaml fusionnant les commentaires ; la liste des extensions est sur stderr). Source : reference.php (fiable, relu quand il change), sinon console si dossier approuvé (au démarrage seulement avec runConsoleOnStartup ; fiable), sinon table embarquée `builtinConfigReference.json` (docblock du reference.php de la fixture, `npm run fixture:setup` ; non fiable). Oracle des tests : les deux lecteurs donnent les mêmes chemins de clés pour les six extensions de la fixture (`test/data/dump-reference/`). Contexte du curseur lu sur le texte (indentation, `- ` des listes), diagnostics sur le document YAML complet, dans `config/packages/` seulement. Jamais signalés : extensions inconnues (bundle d'un autre environnement), nœuds variables ou à clés libres, singulier d'un tableau (fixXmlConfig s'applique à tous les formats), clés d'un nœud activable à un seul tableau à clés libres (rate_limiter, lock, semaphore, workflows… : normalisation de FrameworkExtension), et avec la console les clés supplémentaires des éléments de prototype. Fournisseurs placés avant les services : une valeur qui commence par `%` ou `@` leur est laissée.
- Propriétés des objets dans Twig : à l'indexation des usages, chaque variable transmise reçoit une expression symbolique (`sources/php/valueExpressions.ts`, sans entrée-sortie : `new`, `$this`, paramètres typés ou `@param`, dernière affectation de la même fonction avant l'usage avec `@var` prioritaire, `foreach` (dans la boucle et après), propriétés de `$this` lues dans le document, appels de méthodes et statiques, `getRepository(X::class)`, `??`, `?:`, `$x[0]` ; Twig : chaîne d'attributs à une position du template qui inclut). Résolution à la demande (`features/twigTypes.ts`) : membres lus par PSR-4, vendor/ compris (`sources/php/classMembers.ts` : propriétés, paramètres promus, méthodes, traits, parent, interfaces, énumérations ; docblock prioritaire s'il donne une classe ou un type d'éléments ; `@template` ignorés ; `static` = classe du récepteur), cache invalidé par fichier PHP modifié. Méthodes de repository : `find`, `findOneBy*` → entité, `findAll`, `findBy*` → liste, `matching` → Collection (méthodes de base toujours, sinon si le type déclaré n'apprend rien) ; repli sur l'association Doctrine de même nom (cardinalité de `EntityField.type`). Accès comme `getAttribute` de Twig : propriété publique, puis méthode `x`, `getX`, `isX`, `hasX` ; complétion : chaque nom attribué au membre que Twig choisirait, un accesseur masqué reste proposé sous son nom complet. Variables : locales (`set`/`for` dont la valeur est une chaîne, lue dans `localVariables`), sinon réunion des types transmis par tous les usages du template, props et `this` d'un composant, `app` (`AppVariable`). Filtres suivis : `first`/`last` (élément), `default`, `reverse`, `slice`, `sort`, `filter`, `merge`… (même type). Scanner : contexte `member` (chaîne avant le `.`, appels et filtres compris) ; survol et définition réutilisent ce contexte à la fin du mot. Pas de diagnostic.
- Renommer (F2) : `features/rename.ts`, mêmes symboles que « Find All References » (`symbolAt`, usages de l'index ; ceux du document ouvert recalculés). Déclarations du projet seulement (hors vendor/) ; plage exacte du nom recalculée dans le fichier : `name:` de l'attribut `#[Route]` (jusqu'au `]` correspondant), clé YAML, `id="…"` XML, clé de catalogue YAML/JSON, `id`/`resname`/`<source>` XLIFF. Refus (`ResponseError` -32803) : nom invalide ou déjà pris, nom de route généré, préfixe de classe ou d'import (`blog_`) à garder, clé YAML imbriquée dont le parent changerait, ID de service = FQCN, service du seul conteneur, template (pas de déplacement de fichier). Usages de traduction d'un autre domaine ou de domaine inconnu : non renommés, comptés (message au client).
- Symboles du workspace : `features/workspaceSymbols.ts`, déclarations du projet (routes, templates, services, paramètres, clés de traduction de la locale par défaut d'abord, composants, événements localisés) ; filtre par sous-séquence insensible à la casse, 1000 résultats au plus ; `containerName` = type et précision (`route · /chemin`, `service · FQCN`, `traduction · domaine`).
- Inlay hints : `features/inlayHints.ts`, réglages `symfony.inlayHints.translations` (défaut vrai) et `.routes` (défaut faux) ; traduction de la locale par défaut puis des fallbacks, sur une ligne, tronquée à 40 caractères ; rafraîchis avec les CodeLens (`workspace/inlayHint/refresh` si le client le permet).
- Survols ajoutés : filtres/fonctions/tests Twig (signature au format debug:twig, extension), variables d'environnement (valeur par fichier `.env*`), événements (constante, classe, écouteurs), composants (classe ou anonyme, template, props) ; enregistrés avant le survol Twig générique.
- Filtre, fonction ou test Twig inconnu (`features/twigDiagnostics.ts`, réglage `symfony.diagnostics.twig`) : seulement si l'index Twig est complet (`ProjectState.twigComplete`) : cœur lu dans vendor/ (pas la table embarquée), XML du conteneur présent, fichier de chaque extension du conteneur lisible, aucune déclaration à nom dynamique (moins de callables lus que de `new TwigFilter(` / `#[AsTwigFilter` écrits). Les classes parentes d'une extension (autres qu'AbstractExtension) sont lues aussi (callables hérités) ; parent illisible = incomplet ; une extension de src/ à parent re-parsée seule rend l'index incomplet jusqu'au prochain rebuild. Ignorés : macros importées (`from … import a as b`, lu sur le texte : la grammaire met la liste en ERROR), appels sur un alias (`forms.input()`), noms couverts par un motif (`*_path`), directives en erreur de syntaxe (frappe en cours). Avertissement (non erreur), l'index pouvant ignorer un `registerUndefinedFilterCallback`.
- CodeLens « rendu par » : chaque usage PHP d'un template porte `caller` (`App\X::méthode` qui contient l'appel ou l'attribut `#[Template]`, calculé à l'indexation) ; une lentille par méthode (titre `rendu par XController::action · GET /chemin` avec la première route de l'action), une seule « rendu par N méthodes » au-delà de 3 ; clic → les appels.
- Diagnostic de la configuration : commande serveur `symfony.diagnose` (sans argument, réponse Markdown), `features/diagnose.ts` (collecte asynchrone séparée des règles, fonctions pures `diagnosisFindings` / `formatDiagnosis`). Console : `bin/console --version --no-ansi` (20 s au plus), seulement si le dossier est approuvé, commande affichée telle que lancée. Docker : `kernel.project_dir` du XML du conteneur comparé à la racine locale ; s'il diffère, exécuteur local → avertissement (régler docker + dockerWorkdir), dockerWorkdir vide → info, différent → avertissement. XML « plus ancien » que le plus récent de `config/**/*.{yaml,yml,php,xml}` et `composer.lock` (marge 1 s). Version installée = `symfony/framework-bundle` de `vendor/composer/installed.json`. Client VS Code : `symfony.diagnoseConfiguration` ouvre le rapport dans un document Markdown sans titre.
- Publication : `.github/workflows/release.yml`, déclenché par un tag `v*` : tag = version de `packages/vscode/package.json`, puis typecheck, tests, `npm run package`, `vsce publish --oidc --packagePath` (4.1.1 ; publication de confiance du Marketplace, politique « Trusted Publishing » du publisher pour ce dépôt et `release.yml`, permission `id-token: write` : les PAT Azure DevOps globaux ne fonctionnent plus depuis le 1er décembre 2026), `ovsx publish` (1.4.0) seulement si le secret `OVSX_PAT` existe, release GitHub avec le .vsix et la section du CHANGELOG de la version.
- Nom public : « Compass for Symfony » (identifiant `compass-symfony`), extension communautaire non affiliée à Symfony SAS (mention dans le README) ; icône originale (`packages/vscode/images/icon.svg` → `icon.png`, rendue avec Edge headless), sans le logo Symfony. Les réglages et commandes gardent le préfixe `symfony.` ; titres des commandes en anglais. Dépôt : `github.com/IMAMx39/symfony-vscode` (public).
- Langue des messages : texte anglais dans le code, table française à côté ; français si l'éditeur est en français, anglais sinon. Serveur : `t('… {0}', x)` (`src/i18n/index.ts`, table `fr.json`), langue = `InitializeParams.locale` ; toujours une chaîne littérale, lue à l'affichage (jamais dans une constante de module : utiliser une fonction). Client : `vscode.l10n.t`, `l10n/bundle.l10n.fr.json`, transmis à la webview par `data-l10n` ; manifeste : `package.nls.json` / `package.nls.fr.json`. Journaux et erreurs internes : anglais seulement. Les tests tournent en français (`test/setup.ts`) ; `i18n.test.ts` et `packages/vscode/test/l10n.test.ts` vérifient que chaque message est traduit, sans reste, et qu'aucun texte français n'est écrit dans le code.
- Page de bienvenue : `contributes.walkthroughs` (`getStarted`), textes dans `package.nls*.json`, panneaux de droite dans `packages/vscode/walkthrough/<étape>.md` et `<étape>.nls.fr.md` (suffixe lu par VS Code selon sa langue) ; pas de Markdown dans les descriptions (liens seulement) ; l'étape « approuver le dossier » n'apparaît que si le dossier ne l'est pas.
- Documentation : README et CHANGELOG en anglais à la racine (page GitHub), copiés dans `packages/vscode` le temps de `npm run package` (`scripts/package.mjs`) ; vsce réécrit les liens relatifs vers le dépôt (`--baseContentUrl`, `--baseImagesUrl`). Captures et GIF (`docs/images/`) générés en pilotant un VS Code isolé, en anglais, par CDP (profil et extensions temporaires, sur une copie de la fixture au contenu de démonstration anglais).
- CI (`.github/workflows/ci.yml`) : `npm ci`, typecheck et tests sous ubuntu-latest et windows-latest, Node 22, sans PHP ni Composer (tests dépendant de `vendor/` ignorés) ; le `.vsix` est publié en artefact. `.gitattributes` impose LF (positions des tests identiques sous Windows).

## Règles de code

- TypeScript `strict: true`, pas de `any` sans commentaire justificatif.
- Le serveur ne doit **jamais** bloquer : l'indexation est asynchrone et les requêtes LSP répondent avec l'état courant de l'index.
- Les requêtes tree-sitter sont stockées dans des fichiers `.scm`, une par contexte détecté.
- Tests avec `vitest` sur `fixtures/symfony-app` (un vrai mini projet Symfony 7, sans `vendor/` versionné : prévoir un script de setup).
- Chaque feature dans son propre fichier sous `features/`, enregistrée dans `server.ts`.
- Pas de dépendance au fait que le cache soit chaud : le fallback statique doit toujours fonctionner, même dégradé.

## Hors périmètre

- Analyse PHP générique (types, classes, méthodes) : c'est le rôle d'Intelephense.
- Extension Zed (projet séparé, qui réutilisera `packages/server`).

## Méthode de travail attendue

1. Commence par le **jalon 0** uniquement, montre-moi la structure et attends ma validation.
2. Pour chaque jalon : écris d'abord les tests sur la fixture, puis l'implémentation.
3. À la fin de chaque jalon, fais un résumé de ce qui marche, des limites connues et des commandes pour tester.
4. Si un choix est ambigu ou risqué (perf d'indexation, parsing du XML volumineux, Docker), signale-le avant d'implémenter.