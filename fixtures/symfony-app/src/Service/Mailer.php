<?php

namespace App\Service;

final class Mailer
{
    public function __construct(
        private readonly string $sender = 'noreply@example.com',
    ) {
    }

    public function send(string $to, string $subject): string
    {
        return \sprintf('%s → %s : %s', $this->sender, $to, $subject);
    }
}
