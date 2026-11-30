<?php

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class Newsletter
{
    public function __construct(
        #[Autowire(service: 'app.mailer')]
        private readonly Mailer $mailer,
        #[Autowire('%app.contact_email%')]
        private readonly string $from,
        #[Autowire(param: 'kernel.project_dir')]
        private readonly string $projectDir,
        #[Autowire('@app.mailer')]
        private readonly Mailer $sameMailer,
    ) {
    }

    public function send(string $to): string
    {
        return $this->mailer->send($to, 'Newsletter de '.$this->from.' ('.$this->projectDir.')');
    }

    public function isSameMailer(): bool
    {
        return $this->mailer === $this->sameMailer;
    }
}
