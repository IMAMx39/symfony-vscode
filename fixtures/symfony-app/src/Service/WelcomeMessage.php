<?php

namespace App\Service;

use Symfony\Component\Translation\TranslatableMessage;
use Symfony\Contracts\Translation\TranslatorInterface;

use function Symfony\Component\Translation\t;

final class WelcomeMessage
{
    public function __construct(private readonly TranslatorInterface $translator)
    {
    }

    public function title(): string
    {
        return $this->translator->trans('home.title');
    }

    public function subject(string $name): string
    {
        return $this->translator->trans('welcome.subject', ['%name%' => $name], 'emails');
    }

    public function flash(): TranslatableMessage
    {
        return new TranslatableMessage('contact.success', ['%name%' => 'Anne']);
    }

    public function cart(): mixed
    {
        return t('cart.items', ['count' => 2]);
    }
}
