; Critères et tri des méthodes de repository Doctrine (clés = champs de l'entité) :
;   $repository->findBy(['champ' => …], ['champ' => 'ASC']), findOneBy(…), count(['champ' => …])
; L'entité est déduite de l'objet par features/doctrineReferences.ts.

((member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments) @args) @call
 (#any-of? @method "findBy" "findOneBy" "count"))

((nullsafe_member_call_expression
   object: (_) @object
   name: (name) @method
   arguments: (arguments) @args) @call
 (#any-of? @method "findBy" "findOneBy" "count"))
