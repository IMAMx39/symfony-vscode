<?php

namespace App\Twig;

use Twig\Extension\AbstractExtension;
use Twig\TwigFilter;
use Twig\TwigFunction;
use Twig\TwigTest;

final class AppExtension extends AbstractExtension
{
    public function getFilters(): array
    {
        return [
            new TwigFilter('price', [$this, 'formatPrice']),
        ];
    }

    public function getFunctions(): array
    {
        return [
            new TwigFunction('greeting', [$this, 'greeting']),
        ];
    }

    public function getTests(): array
    {
        return [
            new TwigTest('on_sale', [$this, 'isOnSale']),
        ];
    }

    public function formatPrice(int $cents, string $currency = 'EUR'): string
    {
        return \sprintf('%.2f %s', $cents / 100, $currency);
    }

    public function greeting(string $name): string
    {
        return 'Bonjour '.$name;
    }

    public function isOnSale(int $discount): bool
    {
        return $discount > 0;
    }
}
