; Appels qui reçoivent un type de formulaire et ses options (clés = options du type) :
;   $builder->add('champ', TextType::class, [options])           $builder->create('champ', Type::class, [options])
;   $this->createForm(Type::class, $data, [options])             $factory->create(Type::class, $data, [options])
;   $factory->createNamed('nom', Type::class, $data, [options])  createNamedBuilder, createBuilder
;   $this->createFormBuilder($data, [options])                   (FormType)
; La position du type et des options selon la méthode est gérée par features/formReferences.ts.

((member_call_expression
   name: (name) @method
   arguments: (arguments) @args) @call
 (#any-of? @method "add" "create" "createForm" "createNamed" "createNamedBuilder" "createBuilder" "createFormBuilder"))

((nullsafe_member_call_expression
   name: (name) @method
   arguments: (arguments) @args) @call
 (#any-of? @method "add" "create" "createForm" "createNamed" "createNamedBuilder" "createBuilder" "createFormBuilder"))
