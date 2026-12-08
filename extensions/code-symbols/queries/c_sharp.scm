(namespace_declaration name: (_) @name) @definition.namespace
(file_scoped_namespace_declaration name: (_) @name) @definition.filenamespace
(class_declaration name: (_) @name) @definition.class
(record_declaration "struct" name: (_) @name) @definition.struct
(record_declaration name: (_) @name) @definition.class
(struct_declaration name: (_) @name) @definition.struct
(interface_declaration name: (_) @name) @definition.interface
(enum_declaration name: (_) @name) @definition.enum
(enum_member_declaration name: (_) @name) @definition.field
(method_declaration name: (_) @name) @definition.method
(constructor_declaration name: (_) @name) @definition.method
(local_function_statement name: (_) @name) @definition.function
(property_declaration name: (_) @name) @definition.field
(field_declaration (modifier) @local.reference (variable_declaration (variable_declarator name: (_) @name)) (#eq? @local.reference "const")) @definition.const
(field_declaration (modifier) @local.reference (variable_declaration (variable_declarator name: (_) @name)) (#eq? @local.reference "static")) @definition.static
(field_declaration (variable_declaration (variable_declarator name: (_) @name))) @definition.field
