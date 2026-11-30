; Filtre trans appliqué directement à une chaîne : {{ 'clé'|trans(paramètres, 'domaine', 'locale') }}
; (`'clé'|upper|trans` ne traduit pas « clé » : la chaîne doit précéder immédiatement le filtre).

((_
   [(string) (interpolated_string)] @key
   .
   (filter (filter_identifier) @filter) @call)
 (#eq? @filter "trans"))
