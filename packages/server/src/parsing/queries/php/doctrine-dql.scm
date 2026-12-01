; Chaîne DQL complète : $em->createQuery('SELECT p FROM App\Entity\Product p …'), $query->setDQL('…').
; Les alias sont déclarés dans le DQL lui-même (FROM / JOIN / UPDATE / DELETE FROM) ; la chaîne
; peut être concaténée avec des `X::class` (features/doctrineReferences.ts).

((member_call_expression
   name: (name) @method
   arguments: (arguments . (argument) @dql)) @call
 (#any-of? @method "createQuery" "setDQL"))

((nullsafe_member_call_expression
   name: (name) @method
   arguments: (arguments . (argument) @dql)) @call
 (#any-of? @method "createQuery" "setDQL"))
