<?php

namespace App\Form;

use Symfony\Component\Form\AbstractType;
use Symfony\Component\Form\Extension\Core\Type\MoneyType;
use Symfony\Component\OptionsResolver\OptionsResolver;

final class PriceType extends AbstractType
{
    public function configureOptions(OptionsResolver $resolver): void
    {
        $resolver->setDefaults([
            'currency' => 'EUR',
            'show_vat' => false,
        ]);
        $resolver->setDefined('max_price');
        $resolver->setAllowedTypes('show_vat', 'bool');
    }

    public function getParent(): string
    {
        return MoneyType::class;
    }
}
