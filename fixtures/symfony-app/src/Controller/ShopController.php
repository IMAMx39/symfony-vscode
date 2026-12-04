<?php

namespace App\Controller;

use App\Entity\Category;
use App\Entity\Money;
use App\Entity\Product;
use App\Repository\ProductRepository;
use Doctrine\ORM\EntityManagerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\Response;

/** Propriétés des objets dans Twig (jalon 16) : types des variables transmises au template. */
final class ShopController extends AbstractController
{
    public function __construct(private readonly EntityManagerInterface $em)
    {
    }

    public function show(Product $product, ProductRepository $products): Response
    {
        $related = $products->findBy(['category' => $product->getCategory()]);
        $category = $this->em->getRepository(Category::class)->find(1);

        return $this->render('shop/show.html.twig', [
            'product' => $product,
            'related' => $related,
            'cheapest' => $products->findCheapest(categoryName: 'books'),
            'category' => $category,
            'price' => new Money(),
            'named' => $products->findNamed(name: 'x'),
        ]);
    }
}
