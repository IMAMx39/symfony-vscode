## Docker Compose

```json
{
  "symfony.executor": "docker",
  "symfony.dockerService": "php",
  "symfony.dockerWorkdir": "/var/www/html"
}
```

- `dockerService`: name of the PHP service in `compose.yaml`.
- `dockerWorkdir`: project folder **in the container**. Compass uses it to convert paths between the container and your machine.

The containers must be running (`docker compose up -d`), and `var/` must be shared with your machine.
