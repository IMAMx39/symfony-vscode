<?php

namespace App\Service;

use App\Entity\Category;
use App\Repository\ProductRepository;
use Doctrine\ORM\EntityManagerInterface;

final class Catalog
{
    public function __construct(
        private readonly ProductRepository $products,
        private readonly EntityManagerInterface $em,
    ) {
    }

    public function byCategory(string $name): array
    {
        $category = $this->em->getRepository(Category::class)->findOneBy(['name' => $name]);

        return $this->products->findBy(['category' => $category, 'description' => null]);
    }

    public function count(ProductRepository $repository): int
    {
        $qb = $this->em->createQueryBuilder()
            ->select('COUNT(x.id)')
            ->from(Category::class, 'x');
        $qb->leftJoin('x.products', 'pr')->where('pr.name IS NOT NULL');

        return $repository->count(['category' => null]) + (int) $qb->getQuery()->getSingleScalarResult();
    }
}
