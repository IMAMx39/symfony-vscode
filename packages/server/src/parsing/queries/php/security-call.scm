; Rôle ou attribut de sécurité :
;   #[IsGranted('ROLE_…')], #[IsGranted(attribute: 'ROLE_…')]
;   $this->isGranted('…'), $this->denyAccessUnlessGranted('…')   (AbstractController, Security)
;   $security->isGrantedForUser($user, '…')

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments . (argument !name [(string) (encapsed_string)] @value)))
 (#eq? @attribute "IsGranted"))

((attribute
   [(name) @attribute (qualified_name (name) @attribute)]
   parameters: (arguments (argument name: (name) @param [(string) (encapsed_string)] @value)))
 (#eq? @attribute "IsGranted")
 (#eq? @param "attribute"))

((member_call_expression
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @value)))
 (#any-of? @method "isGranted" "denyAccessUnlessGranted"))

((nullsafe_member_call_expression
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @value)))
 (#any-of? @method "isGranted" "denyAccessUnlessGranted"))

((member_call_expression
   name: (name) @method
   arguments: (arguments . (argument) . (argument !name [(string) (encapsed_string)] @value)))
 (#eq? @method "isGrantedForUser"))
