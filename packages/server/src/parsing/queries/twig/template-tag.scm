; Nom de template dans une balise Twig :
;   {% extends '…' %}  {% include '…' %}  {% embed '…' %}  {% use '…' %}
;   {% form_theme form '…' %}  {% import '…' as m %}  {% from '…' import m %}
; Seuls les enfants directs comptent : les chaînes d'un `with {…}` sont ignorées.

((tag_statement (tag) @tag [(string) (interpolated_string)] @template)
 (#any-of? @tag "extends" "include" "embed" "use" "form_theme"))

; {% extends ['a.html.twig', 'b.html.twig'] %} : le premier template existant est utilisé
((tag_statement (tag) @tag (array [(string) (interpolated_string)] @template))
 (#any-of? @tag "extends" "include" "embed" "form_theme"))

; {% extends condition ? 'a.html.twig' : 'b.html.twig' %}
((tag_statement (tag) @tag (ternary_expression [(string) (interpolated_string)] @template))
 (#any-of? @tag "extends" "include" "embed"))

(import_statement [(string) (interpolated_string)] @template)

(from_statement [(string) (interpolated_string)] @template)
