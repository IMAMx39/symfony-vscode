<?php

namespace App\Notification;

final class EmailNotifier implements NotifierInterface
{
    public function notify(string $message): string
    {
        return 'email: '.$message;
    }
}
