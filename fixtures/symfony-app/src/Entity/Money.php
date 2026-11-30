<?php

namespace App\Entity;

use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Embeddable;

#[Embeddable]
class Money
{
    #[Column(type: 'integer')]
    private int $amount = 0;

    #[Column(length: 3)]
    private string $currency = 'EUR';
}
