<?php

namespace App\Controller;

use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\RedirectResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\Routing\Generator\UrlGeneratorInterface;

#[Route('/blog', name: 'blog_')]
final class BlogController extends AbstractController
{
    #[Route('/', name: 'index', methods: ['GET'])]
    public function index(): Response
    {
        return new Response('<a href="'.$this->generateUrl('blog_show', ['slug' => 'hello']).'">Hello</a>');
    }

    #[Route('/page/{page<\d+>}', name: 'page', methods: 'GET')]
    public function page(int $page = 1): Response
    {
        return new Response('Page '.$page);
    }

    #[Route('/{slug}', name: 'show', methods: ['GET', 'HEAD'])]
    public function show(string $slug): Response
    {
        return new Response($slug);
    }

    // Sans nom : nom généré par Symfony (« blog_app_blog_edit »).
    #[Route('/{id}/edit', methods: ['GET', 'POST'], requirements: ['id' => '\d+'])]
    public function edit(int $id, UrlGeneratorInterface $urlGenerator): RedirectResponse
    {
        return new RedirectResponse($urlGenerator->generate('blog_show', ['slug' => (string) $id]));
    }

    #[Route('/legacy', name: 'legacy_redirect')]
    public function legacy(): RedirectResponse
    {
        return $this->redirectToRoute('app_home');
    }
}
