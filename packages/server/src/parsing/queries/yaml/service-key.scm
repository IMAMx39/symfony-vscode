; Valeur de `alias:`, `decorates:`, `parent:` dans une définition de service : un ID de
; service écrit sans `@`.

((block_mapping_pair
   key: (flow_node) @key
   value: (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))
 (#any-of? @key "alias" "decorates" "parent"))
