(namespace_definition name: (_) @name) @definition.namespace
(function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method
(function_definition declarator: (function_declarator declarator: (qualified_identifier scope: (_) @name))) @definition.receiver
(function_definition declarator: (function_declarator declarator: (qualified_identifier name: (_) @name))) @definition.method
(alias_declaration name: (_) @name) @definition.type
