<?php

namespace App\Twig\Components;

use App\Entity\Product;
use Symfony\UX\LiveComponent\Attribute\AsLiveComponent;
use Symfony\UX\LiveComponent\Attribute\LiveAction;
use Symfony\UX\LiveComponent\Attribute\LiveArg;
use Symfony\UX\LiveComponent\Attribute\LiveProp;
use Symfony\UX\LiveComponent\DefaultActionTrait;

#[AsLiveComponent]
final class ProductSearch
{
    use DefaultActionTrait;

    #[LiveProp(writable: true)]
    public string $query = '';

    #[LiveProp(writable: ['name', 'price.amount'])]
    public ?Product $product = null;

    #[LiveProp]
    public int $page = 1;

    #[LiveAction]
    public function save(): void
    {
    }

    #[LiveAction]
    public function select(#[LiveArg] int $productId, #[LiveArg('mode')] string $display = 'full'): void
    {
    }

    public function getResults(): array
    {
        return [];
    }
}
