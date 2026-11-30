; Attribut #[Template('…')] (Symfony\Bridge\Twig\Attribute\Template), nom court ou qualifié.
; Premier argument positionnel, ou argument nommé `template:`.

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments . (argument !name [(string) (encapsed_string)] @template)))
 (#eq? @attribute "Template"))

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments (argument name: (name) @param [(string) (encapsed_string)] @template)))
 (#eq? @attribute "Template")
 (#eq? @param "template"))
