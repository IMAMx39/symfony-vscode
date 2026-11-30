<?php

namespace App\Controller;

use Symfony\Component\HttpFoundation\Response;

// Routes déclarées en YAML (config/routes/legacy.yaml) et en XML (config/routes/feeds.xml).
final class LegacyController
{
    public function page(int $page): Response
    {
        return new Response('Legacy '.$page);
    }

    public function rss(): Response
    {
        return new Response('<rss/>', 200, ['Content-Type' => 'application/rss+xml']);
    }
}
