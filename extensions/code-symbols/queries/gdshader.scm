(function_definition declarator: (identifier) @name) @definition.function
(struct_definition name: (identifier) @name) @definition.struct
(field_definition declarator: (identifier) @name) @definition.field
(uniform_declaration declarator: (identifier) @name) @definition.field
(const_declaration declarator: (init_declarator declarator: (identifier) @name)) @definition.const
