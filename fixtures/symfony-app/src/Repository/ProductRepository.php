<?php

namespace App\Repository;

use App\Entity\Product;
use Doctrine\Bundle\DoctrineBundle\Repository\ServiceEntityRepository;
use Doctrine\Persistence\ManagerRegistry;

/**
 * @extends ServiceEntityRepository<Product>
 */
class ProductRepository extends ServiceEntityRepository
{
    public function __construct(ManagerRegistry $registry)
    {
        parent::__construct($registry, Product::class);
    }

    /** @return Product[] */
    public function findCheapest(string $categoryName): array
    {
        return $this->createQueryBuilder('p')
            ->innerJoin('p.category', 'c')
            ->andWhere('c.name = :name')
            ->setParameter('name', $categoryName)
            ->orderBy('p.price.amount', 'ASC')
            ->getQuery()
            ->getResult();
    }

    public function findNamed(string $name): ?Product
    {
        return $this->findOneBy(['name' => $name], ['createdAt' => 'DESC']);
    }
}
