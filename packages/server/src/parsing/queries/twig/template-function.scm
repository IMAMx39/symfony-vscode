; Nom de template passé à une fonction Twig : {{ include('…') }}, {{ source('…') }}
; Premier argument uniquement (le second est le contexte de variables).

((function_call
   (function_identifier) @function
   (arguments . (argument (argument_value [(string) (interpolated_string)] @template))))
 (#any-of? @function "include" "source"))

; {{ include(['a.html.twig', 'b.html.twig']) }}
((function_call
   (function_identifier) @function
   (arguments . (argument (argument_value (array [(string) (interpolated_string)] @template)))))
 (#eq? @function "include"))
