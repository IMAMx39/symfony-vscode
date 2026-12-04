<?php

namespace App\Notification;

interface NotifierInterface
{
    public function notify(string $message): string;
}
