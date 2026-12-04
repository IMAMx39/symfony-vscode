<?php

namespace App\Notification;

use Symfony\Component\DependencyInjection\Attribute\Target;

/** Autowiring par interface : alias par défaut, alias nommé (`$smsNotifier`) et #[Target]. */
final class OrderNotifier
{
    public function __construct(
        private readonly NotifierInterface $notifier,
        private readonly NotifierInterface $smsNotifier,
        #[Target('smsNotifier')]
        private readonly ?NotifierInterface $urgent = null,
    ) {
    }

    public function orderPlaced(int $id): string
    {
        return $this->notifier->notify("Commande $id").$this->smsNotifier->notify("Commande $id").($this->urgent?->notify('!') ?? '');
    }
}
