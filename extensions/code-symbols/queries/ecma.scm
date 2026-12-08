(variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)]) @definition.function
(program (lexical_declaration "const" (variable_declarator name: (identifier) @name) @definition.const))
(export_statement declaration: (lexical_declaration "const" (variable_declarator name: (identifier) @name) @definition.const))
(method_definition name: (_) @name) @definition.method
