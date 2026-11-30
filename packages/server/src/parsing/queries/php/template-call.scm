; Nom de template passé à une méthode de rendu :
;   $this->render('…'), renderView, renderBlock, renderBlockView, stream  (AbstractController)
;   $twig->render('…')                                                    (Twig\Environment)
;   $email->htmlTemplate('…'), textTemplate                               (TemplatedEmail)
; Premier argument positionnel, ou argument nommé `view:`.
; Sans analyse de types : on se fie au nom de la méthode.

((member_call_expression
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @template)))
 (#any-of? @method "render" "renderView" "renderBlock" "renderBlockView" "stream" "htmlTemplate" "textTemplate"))

((nullsafe_member_call_expression
   name: (name) @method
   arguments: (arguments . (argument !name [(string) (encapsed_string)] @template)))
 (#any-of? @method "render" "renderView" "renderBlock" "renderBlockView" "stream" "htmlTemplate" "textTemplate"))

((member_call_expression
   name: (name) @method
   arguments: (arguments (argument name: (name) @param [(string) (encapsed_string)] @template)))
 (#any-of? @method "render" "renderView" "renderBlock" "renderBlockView" "stream")
 (#eq? @param "view"))

((nullsafe_member_call_expression
   name: (name) @method
   arguments: (arguments (argument name: (name) @param [(string) (encapsed_string)] @template)))
 (#any-of? @method "render" "renderView" "renderBlock" "renderBlockView" "stream")
 (#eq? @param "view"))
