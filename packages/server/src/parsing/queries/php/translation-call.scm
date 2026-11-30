; Appels de traduction. La clé et le domaine sont lus dans @args (positionnels ou nommés) par
; features/translationReferences.ts :
;   $translator->trans('clé', [paramètres], 'domaine', 'locale')   (TranslatorInterface, id:)
;   new TranslatableMessage('clé', [paramètres], 'domaine')         (message:)
;   t('clé', [paramètres], 'domaine')                               (Symfony\Component\Translation\t)

((member_call_expression
   name: (name) @method
   arguments: (arguments) @args)
 (#eq? @method "trans"))

((nullsafe_member_call_expression
   name: (name) @method
   arguments: (arguments) @args)
 (#eq? @method "trans"))

((object_creation_expression
   [(name) (qualified_name)] @class
   (arguments) @args)
 (#match? @class "(^|[^A-Za-z0-9_])TranslatableMessage$"))

((function_call_expression
   function: [(name) (qualified_name)] @function
   arguments: (arguments) @args)
 (#match? @function "(^|[^A-Za-z0-9_])t$"))
