<?php

namespace App\Notification;

final class SmsNotifier implements NotifierInterface
{
    public function notify(string $message): string
    {
        return 'sms: '.$message;
    }
}
