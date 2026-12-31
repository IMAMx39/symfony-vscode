## Docker Compose

```json
{
  "symfony.executor": "docker",
  "symfony.dockerService": "php",
  "symfony.dockerWorkdir": "/var/www/html"
}
```

- `dockerService` : nom du service PHP dans `compose.yaml`.
- `dockerWorkdir` : dossier du projet **dans le conteneur**. Compass s’en sert pour convertir les chemins entre le conteneur et votre machine.

Les conteneurs doivent être démarrés (`docker compose up -d`), et `var/` doit être partagé avec votre machine.
