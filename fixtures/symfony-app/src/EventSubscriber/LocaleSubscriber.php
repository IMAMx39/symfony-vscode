<?php

namespace App\EventSubscriber;

use App\Event\ShopEvents;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\KernelEvents;

final class LocaleSubscriber implements EventSubscriberInterface
{
    public static function getSubscribedEvents(): array
    {
        return [
            KernelEvents::REQUEST => [['onRequest', 20]],
            'kernel.response' => 'onResponse',
            ShopEvents::ORDER_PLACED => 'onOrderPlaced',
        ];
    }

    public function onRequest(RequestEvent $event): void
    {
    }

    public function onResponse(ResponseEvent $event): void
    {
    }

    public function onOrderPlaced(): void
    {
    }
}
