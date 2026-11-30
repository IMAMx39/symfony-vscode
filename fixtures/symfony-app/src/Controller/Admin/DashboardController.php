<?php

namespace App\Controller\Admin;

use Symfony\Bridge\Twig\Attribute\Template;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\Routing\Attribute\Route;

final class DashboardController extends AbstractController
{
    #[Route('/admin', name: 'admin_dashboard', methods: ['GET'])]
    #[Template('@Admin/dashboard.html.twig')]
    public function __invoke(): array
    {
        return [];
    }
}
