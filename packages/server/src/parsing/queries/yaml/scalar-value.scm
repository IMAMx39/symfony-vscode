; Valeurs scalaires YAML (jamais les clés) : références '@service' et '%paramètre%'.
; L'interprétation du contenu (@, @?, @@, %…%, %%) est faite dans features/serviceReferences.ts.

(block_mapping_pair
  value: (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))

(block_sequence_item
  (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))

(flow_sequence
  (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))

(flow_pair
  value: (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))
