<?php

namespace App\EventListener;

use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;

final class ExceptionListener
{
    #[AsEventListener(event: 'kernel.exception', priority: 10)]
    public function onException(ExceptionEvent $event): void
    {
    }

    #[AsEventListener('kernel.terminate')]
    public function onTerminate(): void
    {
    }
}
