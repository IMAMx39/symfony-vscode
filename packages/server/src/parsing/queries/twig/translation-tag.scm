; Tag {% trans [with …] [from 'domaine'] [into 'locale'] %}clé{% endtrans %} : le corps (nœud
; content qui suit la directive) est lu par features/translationReferences.ts.

((tag_statement (tag) @tag) @statement
 (#eq? @tag "trans"))
