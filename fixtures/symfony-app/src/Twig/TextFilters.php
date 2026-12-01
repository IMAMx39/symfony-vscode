<?php

namespace App\Twig;

use Twig\Attribute\AsTwigFilter;
use Twig\Attribute\AsTwigFunction;

final class TextFilters
{
    #[AsTwigFilter('excerpt')]
    public static function excerpt(string $text, int $length = 80): string
    {
        return mb_strimwidth($text, 0, $length, '…');
    }

    #[AsTwigFunction(name: 'reading_time')]
    public static function readingTime(string $text): int
    {
        return (int) ceil(str_word_count($text) / 200);
    }
}
