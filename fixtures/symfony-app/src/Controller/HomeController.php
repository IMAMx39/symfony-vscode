<?php

namespace App\Controller;

use Symfony\Bridge\Twig\Attribute\Template;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

final class HomeController extends AbstractController
{
    #[Route('/', name: 'app_home', methods: ['GET'])]
    public function index(): Response
    {
        return $this->render('home/index.html.twig', [
            'title' => 'Accueil',
        ]);
    }

    #[Route('/about', name: 'app_about', methods: ['GET'])]
    #[Template('home/about.html.twig')]
    public function about(): array
    {
        return [];
    }

    #[Route('/hero', name: 'app_hero', methods: ['GET'])]
    public function hero(): Response
    {
        return new Response($this->renderView('home/_hero.html.twig', ['title' => 'Hero']));
    }
}
