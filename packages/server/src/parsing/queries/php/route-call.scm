; Nom de route passé à une méthode de génération d'URL :
;   $this->redirectToRoute('…'), $this->generateUrl('…')        (AbstractController)
;   $router->generate('…'), $urlGenerator->generate('…')       (UrlGeneratorInterface)
; Premier argument positionnel, ou argument nommé `route:` / `name:`.
; @object sert à filtrer ->generate() (nom de méthode très générique) dans les diagnostics.

((member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @route)))
 (#any-of? @method "redirectToRoute" "generateUrl" "generate"))

((nullsafe_member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @route)))
 (#any-of? @method "redirectToRoute" "generateUrl" "generate"))

((member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments (argument name: (name) @param [(string) (encapsed_string)] @route)))
 (#any-of? @method "redirectToRoute" "generateUrl")
 (#eq? @param "route"))

((member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments (argument name: (name) @param [(string) (encapsed_string)] @route)))
 (#eq? @method "generate")
 (#eq? @param "name"))

((nullsafe_member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments (argument name: (name) @param [(string) (encapsed_string)] @route)))
 (#any-of? @method "redirectToRoute" "generateUrl")
 (#eq? @param "route"))
