; Nom d'événement d'un tag de service : { name: kernel.event_listener, event: kernel.request }.

((block_mapping_pair
   key: (flow_node (plain_scalar) @key)
   value: (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))
 (#eq? @key "event"))

((flow_pair
   key: (flow_node (plain_scalar) @key)
   value: (flow_node [(plain_scalar) (single_quote_scalar) (double_quote_scalar)] @value))
 (#eq? @key "event"))
