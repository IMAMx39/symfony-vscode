; Appels du QueryBuilder Doctrine et de son Expr, dont les chaînes contiennent du DQL (`p.champ`),
; et appels qui déclarent des alias : createQueryBuilder('p'), from(X::class, 'x'),
; join('p.assoc', 'a') / innerJoin / leftJoin, update / delete.

((member_call_expression
   name: (name) @method
   arguments: (arguments) @args) @call
 (#any-of? @method
   "createQueryBuilder" "from" "update" "delete" "join" "innerJoin" "leftJoin"
   "select" "addSelect" "where" "andWhere" "orWhere" "orderBy" "addOrderBy" "groupBy" "addGroupBy"
   "having" "andHaving" "orHaving" "set" "indexBy"
   "eq" "neq" "lt" "lte" "gt" "gte" "like" "notLike" "in" "notIn" "isNull" "isNotNull" "between"
   "isMemberOf" "isInstanceOf" "count" "countDistinct" "max" "min" "avg" "sum" "lower" "upper"
   "length" "trim" "abs" "sqrt" "concat" "substring" "asc" "desc"))
