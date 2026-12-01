<?php

namespace App\Event;

use Symfony\Contracts\EventDispatcher\Event;

final class OrderPlacedEvent extends Event
{
    public function __construct(public readonly int $orderId)
    {
    }
}
