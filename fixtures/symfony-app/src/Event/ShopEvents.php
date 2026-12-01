<?php

namespace App\Event;

final class ShopEvents
{
    /**
     * Commande validée.
     *
     * @Event("App\Event\OrderPlacedEvent")
     */
    public const ORDER_PLACED = 'shop.order_placed';
}
