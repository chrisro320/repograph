(function_declaration name: (identifier) @name) @definition.function
(function_declaration name: (method_index_expression table: (_) @name)) @definition.receiver
(function_declaration name: (method_index_expression method: (_) @name)) @definition.method
(function_declaration name: (dot_index_expression table: (_) @name)) @definition.receiver
(function_declaration name: (dot_index_expression field: (_) @name)) @definition.function
(type_definition name: (identifier) @name) @definition.type
(type_definition name: (generic_type . (identifier) @name)) @definition.type
