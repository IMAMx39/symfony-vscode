<?php

namespace App\Twig\Components;

use Symfony\UX\TwigComponent\Attribute\AsTwigComponent;

#[AsTwigComponent]
final class Alert
{
    public string $type = 'success';
    public string $message;

    public function getIconClass(): string
    {
        return 'icon-'.$this->type;
    }
}
