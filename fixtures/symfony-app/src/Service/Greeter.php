<?php

namespace App\Service;

// Arguments déclarés en YAML (config/services.yaml).
final class Greeter
{
    public function __construct(
        private readonly Mailer $mailer,
        private readonly string $locale,
    ) {
    }

    public function greet(string $to): string
    {
        return $this->mailer->send($to, 'Bonjour ('.$this->locale.')');
    }
}
