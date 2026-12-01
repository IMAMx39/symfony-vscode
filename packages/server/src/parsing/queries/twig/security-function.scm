; Rôle ou attribut de sécurité : {{ is_granted('ROLE_…') }}, {{ is_granted_for_user(user, 'ROLE_…') }}.

((function_call
   (function_identifier) @function
   (arguments . (argument (argument_value [(string) (interpolated_string)] @value))))
 (#eq? @function "is_granted"))

((function_call
   (function_identifier) @function
   (arguments . (argument) . (argument (argument_value [(string) (interpolated_string)] @value))))
 (#eq? @function "is_granted_for_user"))
