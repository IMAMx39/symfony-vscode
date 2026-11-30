; Attributs #[Route(...)] (Symfony\Component\Routing\Attribute\Route), sur une classe ou une
; méthode, nom court ou qualifié. Utilisé par le parsing statique des routes.

((attribute [(name) @name (qualified_name (name) @name)]) @route
 (#eq? @name "Route"))
