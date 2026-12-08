(struct_specifier name: (_) @name body: (_)) @definition.struct
(enum_specifier name: (_) @name body: (_)) @definition.enum
(union_specifier name: (_) @name body: (_)) @definition.union
(enumerator name: (_) @name) @definition.const
(field_declaration declarator: (field_identifier) @name) @definition.field
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(preproc_function_def name: (_) @name) @definition.macro
(preproc_def name: (_) @name) @definition.macro
(translation_unit (declaration (type_qualifier) @local.reference declarator: [(identifier) @name (init_declarator declarator: (identifier) @name)] (#eq? @local.reference "const")) @definition.const)
(translation_unit (declaration (storage_class_specifier) @local.reference declarator: [(identifier) @name (init_declarator declarator: (identifier) @name)] (#eq? @local.reference "static")) @definition.static)
