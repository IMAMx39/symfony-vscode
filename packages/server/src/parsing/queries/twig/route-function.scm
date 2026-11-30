; Nom de route passé aux fonctions Twig {{ path('…') }} et {{ url('…') }}.
; Premier argument uniquement (le second contient les paramètres de la route).

((function_call
   (function_identifier) @function
   (arguments . (argument (argument_value [(string) (interpolated_string)] @route))))
 (#any-of? @function "path" "url"))
