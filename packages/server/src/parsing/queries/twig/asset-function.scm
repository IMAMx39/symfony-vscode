; Premier argument des fonctions d'assets et de Stimulus :
;   {{ asset('images/logo.svg') }}
;   {{ stimulus_controller('hello') }}, stimulus_action('hello', 'greet'), stimulus_target('hello', 'name')
;   {{ stimulus_controller('a')|stimulus_controller('b') }} (forme filtre)

((function_call
   (function_identifier) @function
   (arguments . (argument (argument_value [(string) (interpolated_string)] @value))))
 (#any-of? @function "asset" "stimulus_controller" "stimulus_action" "stimulus_target"))

((filter
   (filter_identifier) @function
   (arguments . (argument (argument_value [(string) (interpolated_string)] @value))))
 (#any-of? @function "stimulus_controller" "stimulus_action" "stimulus_target"))
