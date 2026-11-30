<?php

namespace App\Controller;

use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

// Contrôleur invocable : l'attribut de classe définit la route de __invoke().
#[Route('/contact', name: 'app_contact', methods: ['GET', 'POST'])]
final class ContactController extends AbstractController
{
    public function __invoke(): Response
    {
        return new Response('Contact');
    }
}
