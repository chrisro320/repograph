(class_declaration declaration_kind: "struct" name: (_) @name) @definition.struct
(class_declaration declaration_kind: "enum" name: (_) @name) @definition.enum
(class_declaration declaration_kind: "extension" name: (_) @name) @definition.receiver
(function_declaration name: (_) @name) @definition.function
(protocol_function_declaration name: (_) @name) @definition.method
(init_declaration "init" @name) @definition.method
(deinit_declaration "deinit" @name) @definition.method
(statements (property_declaration (pattern (simple_identifier) @name)) @definition.local)
(property_declaration (pattern (simple_identifier) @name)) @definition.property
(typealias_declaration name: (_) @name) @definition.type
(enum_entry name: (_) @name) @definition.field
