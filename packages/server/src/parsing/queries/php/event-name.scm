; Nom d'événement :
;   #[AsEventListener('kernel.request')], #[AsEventListener(event: 'kernel.request')]
;   $dispatcher->addListener('…', …), removeListener, hasListeners, getListeners
;   $dispatcher->dispatch($event, '…')
;   getSubscribedEvents() : clés chaîne du tableau retourné

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments . (argument !name [(string) (encapsed_string)] @value)))
 (#eq? @attribute "AsEventListener"))

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments (argument name: (name) @param [(string) (encapsed_string)] @value)))
 (#eq? @attribute "AsEventListener")
 (#eq? @param "event"))

((member_call_expression
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @value)))
 (#any-of? @method "addListener" "removeListener" "hasListeners" "getListeners"))

((member_call_expression
   name: (name) @method
   arguments: (arguments . (argument) . (argument !name [(string) (encapsed_string)] @value)))
 (#eq? @method "dispatch"))

((method_declaration
   name: (name) @method
   body: (compound_statement
     (return_statement
       (array_creation_expression
         (array_element_initializer . [(string) (encapsed_string)] @value "=>")))))
 (#eq? @method "getSubscribedEvents"))
