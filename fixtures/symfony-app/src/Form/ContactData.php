<?php

namespace App\Form;

final class ContactData
{
    public string $email = '';
    public string $subject = '';
    private string $message = '';

    public function __construct(public bool $newsletter = false)
    {
    }

    public function getMessage(): string
    {
        return $this->message;
    }

    public function setMessage(string $message): void
    {
        $this->message = $message;
    }
}
