; #[Autowire(...)] (Symfony\Component\DependencyInjection\Attribute\Autowire) :
;   premier argument positionnel ou `value:` → '%paramètre%' ou '@service'
;   `service:` → ID de service ; `param:` → nom de paramètre (sans %)

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments . (argument !name [(string) (encapsed_string)] @value)))
 (#eq? @attribute "Autowire"))

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments (argument name: (name) @param [(string) (encapsed_string)] @value)))
 (#eq? @attribute "Autowire")
 (#any-of? @param "value" "service" "param"))
